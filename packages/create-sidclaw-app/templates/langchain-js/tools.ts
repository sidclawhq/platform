/**
 * Demo tools for the governed agent.
 *
 * withGovernance checks the matching SidClaw policy before the function runs.
 * If a person must approve, it waits for the decision and then continues.
 * The four fields must match a policy in your dashboard; without a match the
 * call is denied.
 */

import { DynamicTool } from '@langchain/core/tools';
import { withGovernance, type AgentIdentityClient } from '@sidclaw/sdk';

export function createGovernedTools(client: AgentIdentityClient) {
  const searchDocs = withGovernance(client, {
    operation: 'search_docs',
    target_integration: 'knowledge_base',
    resource_scope: 'docs',
    data_classification: 'internal',
  }, async (query: string) => {
    // Mock implementation
    return `Found 3 results for '${query}': 1. Refund Policy v2.1, 2. Returns FAQ, 3. Customer Guide`;
  });

  const sendEmail = withGovernance(client, {
    operation: 'send_email',
    target_integration: 'email_service',
    resource_scope: 'emails',
    data_classification: 'confidential',
  }, async (message: string) => {
    // Mock implementation — in production this would actually send
    return `Email sent: ${message.slice(0, 100)}`;
  });

  const exportData = withGovernance(client, {
    operation: 'export_data',
    target_integration: 'data_store',
    resource_scope: 'records',
    data_classification: 'restricted',
  }, async (query: string) => {
    // This should never execute — the policy blocks it
    return `Exported data for: ${query}`;
  });

  return [
    new DynamicTool({
      name: 'search_docs',
      description: 'Search the internal knowledge base for documentation and policies.',
      func: (query: string) => searchDocs(query),
    }),
    new DynamicTool({
      name: 'send_email',
      description: 'Send an email to a customer. Requires governance approval.',
      func: (message: string) => sendEmail(message),
    }),
    new DynamicTool({
      name: 'export_data',
      description: 'Export customer data records. Blocked by data protection policy.',
      func: (query: string) => exportData(query),
    }),
  ] as const;
}
