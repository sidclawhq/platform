'use client';

import { useCallback, useRef, useState } from 'react';

interface Scenario {
  operation: string;
  target_integration: string;
  context?: Record<string, unknown>;
}

const allowed = new Set(['search', 'lookup', 'view_chart', 'search_literature', 'check_health', 'read_logs']);
const review = new Set([
  'send_email', 'update_case', 'order_labs', 'send_patient_message',
  'scale_service', 'deploy_to_production', 'deploy_to_staging',
]);

function event(event_type: string, description: string) {
  return {
    event_type,
    actor_name: 'Simulation',
    description,
    timestamp: new Date().toISOString(),
  };
}

interface Trace {
  id: string;
  requested_operation: string;
  target_integration: string;
  started_at: string;
  final_outcome: 'executed' | 'in_progress' | 'blocked' | 'completed_with_approval' | 'denied';
  events: ReturnType<typeof event>[];
  context_snapshot: Record<string, unknown> | null;
}

type Resolution = (confirmed: boolean) => void;

// Each mounted demo owns its entire timeline. No persistence, credentials, tools or network.
export function useSimulation() {
  const nextId = useRef(0);
  const pending = useRef(new Map<string, Resolution>());
  const [traces, setTraces] = useState<Trace[]>([]);

  const evaluate = useCallback((scenario: Scenario, onDecision: Resolution = () => {}) => {
    const { operation, target_integration, context } = scenario;
    const id = 'simulation-' + ++nextId.current;
    const decision = allowed.has(operation) ? 'allow' : review.has(operation) ? 'approval_required' : 'deny';
    const trace: Trace = {
      id,
      requested_operation: operation,
      target_integration,
      started_at: new Date().toISOString(),
      context_snapshot: context ?? null,
      final_outcome: decision === 'allow' ? 'executed' : decision === 'deny' ? 'blocked' : 'in_progress',
      events: [event('policy_evaluated', 'Simulated policy result — ' + decision)],
    };
    if (decision === 'approval_required') pending.current.set(id, onDecision);
    setTraces(previous => [trace, ...previous]);
    return { decision, reason: 'Blocked by the simulation policy' };
  }, []);

  const decide = (id: string, confirmed: boolean, note: string) => {
    const resolve = pending.current.get(id);
    if (!resolve) return;
    pending.current.delete(id);
    const result = event(confirmed ? 'approval_granted' : 'approval_denied',
      (confirmed ? 'Simulated confirmation. ' : 'Simulated denial. ') + note);
    setTraces(previous => previous.map((trace): Trace => trace.id === id ? {
      ...trace,
      final_outcome: confirmed ? 'completed_with_approval' : 'denied',
      events: [...trace.events, result],
    } : trace));
    resolve(confirmed);
  };

  const pendingApprovals = traces.filter(trace => trace.final_outcome === 'in_progress').map(trace => ({
    ...trace,
    flag_reason: 'Simulated action awaiting your decision',
    risk_classification: null,
    policy_rule: {
      policy_name: 'Simulated review',
      rationale: 'Your decision only changes this page. Live actions require an independent reviewer.',
    },
  }));

  return { evaluate, traces, pendingApprovals, decide };
}

export type Simulation = ReturnType<typeof useSimulation>;
