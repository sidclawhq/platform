'use client';

import type { Simulation } from '../../../demo-simulation';
import { GovernanceEvent } from './GovernanceEvent';
import { ApprovalCard } from './ApprovalCard';

export function GovernancePanel({ simulation }: { simulation: Simulation }) {
  const { traces, pendingApprovals, decide } = simulation;

  return (
    <div className="flex w-1/2 flex-col">
      {/* Header */}
      <div className="border-b border-[#2A2A2E] px-6 py-4">
        <h2 className="text-base font-medium text-[#E4E4E7]">Governance Activity</h2>
        <p className="mt-1 text-sm text-[#71717A]">
          Simulated decisions &bull; {traces.length} trace{traces.length !== 1 ? 's' : ''} &bull; {pendingApprovals.length} pending
        </p>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {traces.length === 0 && pendingApprovals.length === 0 && (
          <div className="mt-8 text-center text-base text-[#71717A]">
            <p>Governance events will appear here as the clinical AI takes actions.</p>
            <p className="mt-2">Click a recommendation on the left to see governance in action.</p>
          </div>
        )}

        {/* Pending approvals first (most important) */}
        {pendingApprovals.map((approval) => (
          <ApprovalCard
            key={approval.id}
            approval={approval}
            onApprove={(note) => decide(approval.id, true, note)}
            onDeny={(note) => decide(approval.id, false, note)}
          />
        ))}

        {/* Recent traces */}
        {traces.map((trace) => (
          <GovernanceEvent key={trace.id} trace={trace} />
        ))}
      </div>

      {/* Footer links */}
      <div className="border-t border-[#2A2A2E] px-6 py-3 flex items-center justify-between">
        <span className="text-sm text-[#71717A]">MedAssist Health — Demo Environment</span>
        <div className="flex gap-4">
          <a href="https://app.sidclaw.com/dashboard" target="_blank" rel="noopener noreferrer" className="text-sm text-[#3B82F6] hover:underline">
            Open Full Dashboard →
          </a>
          <a href="https://docs.sidclaw.com" target="_blank" rel="noopener noreferrer" className="text-sm text-[#3B82F6] hover:underline">
            Documentation →
          </a>
        </div>
      </div>
    </div>
  );
}
