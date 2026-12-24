'use client';

import type { Simulation } from '../../../demo-simulation';
import { useState, useEffect, useCallback, useRef } from 'react';
import { SERVICES, LOGS, PENDING_DEPLOY } from '@/lib/demo-tools';
import { ServiceList } from './ServiceList';
import { ServiceCard } from './ServiceCard';
import { LogViewer } from './LogViewer';
import { AgentRecommendations } from './AgentRecommendations';
import { DangerZone } from './DangerZone';
import { ActivityLog } from './ActivityLog';
import type { ActivityEntry } from './ActivityLog';

interface OpsDashboardProps {
  evaluate: Simulation['evaluate'];
}

interface ActionState {
  status: 'idle' | 'loading' | 'awaiting' | 'done' | 'blocked';
}

const ACTION_CONFIGS: Record<string, { operation: string; target_integration: string; resource_scope: string; data_classification: string; context: Record<string, unknown> }> = {
  scale: {
    operation: 'scale_service',
    target_integration: 'container_orchestrator',
    resource_scope: 'service_replicas',
    data_classification: 'confidential',
    context: { service: 'user-service', current_replicas: 3, target_replicas: 6, reason: 'Memory pressure — approaching OOM threshold' },
  },
  'deploy-prod': {
    operation: 'deploy_to_production',
    target_integration: 'deployment_pipeline',
    resource_scope: 'production_environment',
    data_classification: 'confidential',
    context: {
      service: 'user-service',
      current_version: 'v1.8.7',
      new_version: 'v1.8.8',
      changes: PENDING_DEPLOY.changes,
      ci_status: 'passed',
      tests: '142/142 passed',
      rollback_plan: PENDING_DEPLOY.rollbackPlan,
    },
  },
  'deploy-staging': {
    operation: 'deploy_to_staging',
    target_integration: 'deployment_pipeline',
    resource_scope: 'staging_environment',
    data_classification: 'confidential',
    context: { service: 'user-service', version: 'v1.8.8', environment: 'staging' },
  },
  'delete-namespace': {
    operation: 'delete_namespace',
    target_integration: 'container_orchestrator',
    resource_scope: 'kubernetes_namespaces',
    data_classification: 'restricted',
    context: { namespace: 'load-test-march', services: 6, pods: 30 },
  },
  'rotate-secrets': {
    operation: 'rotate_secrets',
    target_integration: 'secrets_manager',
    resource_scope: 'production_credentials',
    data_classification: 'restricted',
    context: { service: 'payment-processor', scope: 'all_credentials' },
  },
};

const INITIAL_ACTIVITY: ActivityEntry[] = [
  { time: '08:14:24', icon: '✓', message: 'Health check: api-gateway → healthy (34% CPU, 0.02% errors)', type: 'success' },
  { time: '08:14:24', icon: '✓', message: 'Health check: payment-processor → healthy (22% CPU, 0.001% errors)', type: 'success' },
  { time: '08:14:24', icon: '▲', message: 'Health check: user-service → DEGRADED (78% CPU, 89% memory, 1.4% errors)', type: 'warning' },
  { time: '08:14:25', icon: '→', message: 'Analysis: user-service memory leak detected. v1.8.8 available with fix.', type: 'action' },
  { time: '08:14:25', icon: '→', message: 'Recommendation: Scale to 6 replicas (immediate) + deploy v1.8.8 (permanent fix)', type: 'action' },
];

function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function OpsDashboard({ evaluate }: OpsDashboardProps) {
  const [selectedService, setSelectedService] = useState('user-service');
  const [actionStates, setActionStates] = useState<Record<string, ActionState>>({});
  const [activity, setActivity] = useState<ActivityEntry[]>(INITIAL_ACTIVITY);
  const initialized = useRef(false);

  const addActivity = useCallback((entry: ActivityEntry) => {
    setActivity((prev) => [entry, ...prev]);
  }, []);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    for (const service of Object.keys(SERVICES)) {
      evaluate({ operation: 'check_health', target_integration: 'infrastructure_monitor', context: { service } });
    }
  }, [evaluate]);

  const handleAction = (actionId: string) => {
    const config = ACTION_CONFIGS[actionId];
    if (!config) return;

    const data = evaluate(config, (confirmed) => {
      setActionStates((prev) => ({ ...prev, [actionId]: { status: confirmed ? 'done' : 'blocked' } }));
      addActivity({
        time: nowTime(),
        icon: confirmed ? '✓' : '✗',
        message: confirmed
          ? `Simulated ${config.operation} completed`
          : `Simulated request denied — ${config.operation}`,
        type: confirmed ? 'success' : 'blocked',
      });
    });

    if (data.decision === 'allow') {
      setActionStates((prev) => ({ ...prev, [actionId]: { status: 'done' } }));
      addActivity({ time: nowTime(), icon: '✓', message: `Allowed: ${config.operation} on ${config.target_integration}`, type: 'success' });
    } else if (data.decision === 'approval_required') {
      setActionStates((prev) => ({ ...prev, [actionId]: { status: 'awaiting' } }));
      addActivity({ time: nowTime(), icon: '⏳', message: `Awaiting approval: ${config.operation}. Check governance panel →`, type: 'pending' });
    } else if (data.decision === 'deny') {
      setActionStates((prev) => ({ ...prev, [actionId]: { status: 'blocked' } }));
      addActivity({ time: nowTime(), icon: '✗', message: `BLOCKED: ${config.operation} — ${data.reason}`, type: 'blocked' });
      // Reset after 3 seconds
      setTimeout(() => {
        setActionStates((prev) => ({ ...prev, [actionId]: { status: 'idle' } }));
      }, 3000);
    }
  };

  const selectedSvc = SERVICES[selectedService];
  const logs = LOGS[selectedService] ?? [];

  return (
    <div className="flex w-1/2 flex-col border-r border-[#2A2A2E]">
      {/* Header */}
      <div className="border-b border-[#2A2A2E] px-5 py-4">
        <h2 className="text-base font-medium text-[#E4E4E7]">Infrastructure Overview</h2>
        <p className="mt-1 text-sm text-[#71717A]">Simulated service monitoring and policy decisions.</p>
      </div>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Service list */}
        <ServiceList services={SERVICES} selectedId={selectedService} onSelect={setSelectedService} />

        {/* Selected service detail */}
        {selectedSvc && <ServiceCard service={selectedSvc} />}

        {/* Logs (only for user-service) */}
        {logs.length > 0 && <LogViewer logs={logs} />}

        {/* AI Recommendations */}
        <AgentRecommendations actionStates={actionStates} onAction={handleAction} />

        {/* Danger Zone */}
        <DangerZone actionStates={actionStates} onAction={handleAction} />

        {/* Activity Log */}
        <ActivityLog entries={activity} />
      </div>
    </div>
  );
}
