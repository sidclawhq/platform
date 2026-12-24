import { useState } from 'react';
import { api } from '@/lib/api-client';
import { usePermissions } from '@/lib/permissions';
import { OwnerSelect, type Owner } from './OwnerSelect';
import { cn } from '@/lib/utils';
import type { AgentDetail } from '@/lib/api-client';

const envBadgeStyles: Record<string, string> = {
  dev: 'bg-surface-2 text-text-secondary',
  test: 'bg-accent-blue/10 text-accent-blue',
  prod: 'bg-accent-amber/10 text-accent-amber',
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-text-muted uppercase tracking-wider">{label}</dt>
      <dd className="mt-1 text-sm text-foreground">{children}</dd>
    </div>
  );
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

interface AgentOverviewSectionProps {
  agent: AgentDetail;
  onUpdated: () => void;
}

export function AgentOverviewSection({ agent, onUpdated }: AgentOverviewSectionProps) {
  const { canManageAgents } = usePermissions();
  const [owner, setOwner] = useState<Owner | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const readiness = agent.approval_readiness;

  async function confirmOwner() {
    if (!owner) return;
    setSaving(true);
    setError('');
    try {
      await api.patch(`/api/v1/agents/${agent.id}`, { owner_user_id: owner.id, owner_name: owner.name });
      setOwner(null);
      onUpdated();
    } catch {
      setError('Could not confirm ownership. Refresh the agent and try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-surface-1 border border-border rounded-lg p-5">
      <h2 className="text-xs font-medium uppercase tracking-wider text-text-muted mb-4">
        Overview
      </h2>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-4 lg:grid-cols-3">
        <Field label="Owner">{agent.owner_name}</Field>
        <Field label="Role">{agent.owner_role}</Field>
        <Field label="Team">{agent.team}</Field>
        <Field label="Environment">
          <span
            className={cn(
              'inline-block rounded px-1.5 py-0.5 text-xs font-medium',
              envBadgeStyles[agent.environment] ?? envBadgeStyles.dev,
            )}
          >
            {agent.environment}
          </span>
        </Field>
        <Field label="Created">{formatDate(agent.created_at)}</Field>
        <Field label="Next Review">{formatDate(agent.next_review_date)}</Field>
      </dl>
      <div className="mt-4 space-y-3 border-t border-border pt-3 text-sm text-text-secondary">
        <h3 className="font-medium text-foreground">Independent review</h3>
        <p>{readiness?.solo_workspace
          ? 'You are the only member of this workspace, so you can confirm its actions yourself. They are recorded as your own confirmation, not as an independent review.'
          : !agent.owner_user_id || readiness?.owner_linked === false
          ? 'Approval is blocked. Confirm the owner and verify their identity in Settings → Users. Then evaluate the action again.'
          : !readiness ? 'Reviewer availability is unknown.'
          : readiness.eligible_reviewers === 0 ? 'No independent reviewer available. Verify the registrant and another reviewer or admin in Settings → Users.'
          : `Potential reviewers: ${readiness.eligible_reviewers}. Eligibility depends on the policy author and who initiated each request.`}</p>
        {canManageAgents && (
          <details>
            <summary className="cursor-pointer">Confirm or change owner</summary>
            <div className="mt-3 space-y-2">
              <OwnerSelect registrantUserId={agent.registrant_user_id} value={owner} onChange={setOwner} />
              <p className="text-xs">Verify this person is accountable for the agent. Reevaluate pending actions after an ownership change.</p>
              <button type="button" disabled={!owner || saving} onClick={confirmOwner}
                className="rounded bg-accent-blue px-3 py-2 text-white disabled:opacity-50">
                {saving ? 'Saving…' : 'Confirm owner'}
              </button>
              {error && <p role="alert">{error}</p>}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
