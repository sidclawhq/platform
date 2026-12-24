import * as core from '@actions/core';
import * as github from '@actions/github';

interface EvaluateResponse {
  decision: 'allow' | 'approval_required' | 'deny';
  trace_id: string;
  approval_request_id: string | null;
  reason: string;
  policy_rule_id: string | null;
}

interface ApprovalStatusResponse {
  id: string;
  status: 'pending' | 'ready_to_claim' | 'approved' | 'denied' | 'expired';
  trace_id: string;
  decided_at: string | null;
  approver_name: string | null;
  decision_note: string | null;
}

async function apiRequest(
  method: string,
  url: string,
  apiKey: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  const response = await fetch(url, {
    method,
    redirect: 'error',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return response;
}

async function createApprovalCheckRun(
  decision: EvaluateResponse,
  context: { operation: string; targetIntegration: string },
): Promise<void> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return;

  const octokit = github.getOctokit(token);

  await octokit.rest.checks.create({
    owner: github.context.repo.owner,
    repo: github.context.repo.repo,
    name: 'SidClaw Governance',
    head_sha: github.context.sha,
    status: 'completed',
    conclusion: 'neutral',
    external_id: decision.approval_request_id!,
    output: {
      title: 'Approval Required',
      summary: 'An AI agent action requires human approval before proceeding.',
      text: [
        `**Action:** \`${context.operation}\` → \`${context.targetIntegration}\``,
        `**Risk:** Requires human review`,
        '',
        `**Reason:** ${decision.reason}`,
        '',
        `Review this action in the [SidClaw Dashboard](https://app.sidclaw.com/dashboard/approvals).`,
        '',
        `Trace ID: \`${decision.trace_id}\``,
      ].join('\n'),
    },
  });
}

async function waitForApproval(
  apiUrl: string,
  apiKey: string,
  approvalRequestId: string,
  agentId: string,
  traceId: string,
  timeoutMs: number,
): Promise<ApprovalStatusResponse> {
  const start = Date.now();
  const pollInterval = 3000;
  const path = `${apiUrl}/api/v1/approvals/${encodeURIComponent(approvalRequestId)}`;

  while (Date.now() - start < timeoutMs) {
    const response = await apiRequest(
      'GET',
      `${path}/status`,
      apiKey,
    );

    if (!response.ok) {
      throw new Error(`Failed to check approval status: ${response.status}`);
    }

    const status = (await response.json()) as ApprovalStatusResponse;

    if (status.status === 'denied') return status;
    if (status.status === 'ready_to_claim') {
      if (status.id !== approvalRequestId || status.trace_id !== traceId || Date.now() - start >= timeoutMs) {
        throw new Error('No current approval for this evaluation');
      }
      const claim = await apiRequest('POST', `${path}/claim`, apiKey, {
        agent_id: agentId,
        trace_id: traceId,
      });
      if (claim.status !== 200) throw new Error('Execution claim unavailable');
      const receipt = await claim.json() as ApprovalStatusResponse & { claimed: boolean };
      if (receipt.id !== approvalRequestId || receipt.trace_id !== traceId ||
          receipt.claimed !== true || receipt.status !== 'approved' || Date.now() - start >= timeoutMs) {
        throw new Error('Execution claim not confirmed');
      }
      return receipt;
    }

    if (status.status === 'expired') {
      throw new Error('Approval request expired');
    }

    if (status.status !== 'pending') throw new Error('Unexpected approval status');
    await new Promise(resolve => setTimeout(resolve, pollInterval));
  }

  throw new Error(`Approval timed out after ${timeoutMs / 1000}s`);
}

async function run(): Promise<void> {
  try {
    const apiKey = core.getInput('api-key', { required: true });
    const agentId = core.getInput('agent-id', { required: true });
    const operation = core.getInput('operation', { required: true });
    const targetIntegration = core.getInput('target-integration', { required: true });
    const resourceScope = core.getInput('resource-scope') || '*';
    const dataClassification = core.getInput('data-classification') || 'internal';
    const apiUrl = core.getInput('api-url') || 'https://api.sidclaw.com';
    const shouldWaitForApproval = core.getInput('wait-for-approval') !== 'false';
    const timeout = parseInt(core.getInput('timeout') || '300') * 1000;

    core.info(`Evaluating: ${operation} → ${targetIntegration}`);

    const response = await apiRequest('POST', `${apiUrl}/api/v1/evaluate`, apiKey, {
      agent_id: agentId,
      operation,
      target_integration: targetIntegration,
      resource_scope: resourceScope,
      data_classification: dataClassification,
      context: {
        github_repository: `${github.context.repo.owner}/${github.context.repo.repo}`,
        github_actor: github.context.actor,
        github_sha: github.context.sha,
        github_ref: github.context.ref,
        github_workflow: github.context.workflow,
        github_run_id: github.context.runId,
      },
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`SidClaw API error (${response.status}): ${error}`);
    }

    const decision = (await response.json()) as EvaluateResponse;

    core.setOutput('decision', decision.decision);
    core.setOutput('trace-id', decision.trace_id);

    if (decision.decision === 'allow') {
      core.info(`Allowed: ${decision.reason}`);
      return;
    }

    if (decision.decision === 'deny') {
      core.setFailed(`Blocked by policy: ${decision.reason}`);
      return;
    }

    if (decision.decision !== 'approval_required' || !decision.approval_request_id || !decision.trace_id) {
      throw new Error('Missing or invalid governance decision');
    }
    core.setOutput('approval-id', decision.approval_request_id);
    core.info(`Approval required: ${decision.reason}`);
    core.info(`  Approval ID: ${decision.approval_request_id}`);
    core.info(`  Dashboard: https://app.sidclaw.com/dashboard/approvals`);

    // Create a GitHub Check Run for information only
    try {
      await createApprovalCheckRun(decision, { operation, targetIntegration });
      core.info('  Check run created for information only');
    } catch (err) {
      core.warning(`Could not create check run: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (shouldWaitForApproval) {
      core.info(`  Waiting for approval (timeout: ${timeout / 1000}s)...`);
      const result = await waitForApproval(apiUrl, apiKey, decision.approval_request_id, agentId, decision.trace_id, timeout);

      if (result.status === 'approved') {
        core.info('Independent approval claimed.');
      } else {
        core.setFailed(`Denied by ${result.approver_name}: ${result.decision_note ?? ''}`);
      }
    } else {
      core.setFailed('Approval required. Enable wait-for-approval to claim execution.');
    }
  } catch (error) {
    core.setFailed(error instanceof Error ? error.message : 'SidClaw governance failed');
  }
}

run();
