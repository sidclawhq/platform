'use client';

import { useSimulation } from '../../../demo-simulation';
import { DemoHeader } from '@/components/DemoHeader';
import { DemoLayout } from '@/components/DemoLayout';
import { ChatInterface } from '@/components/ChatInterface';
import { GovernancePanel } from '@/components/GovernancePanel';
import { DemoFooter } from '@/components/DemoFooter';

export default function DemoPage() {
  const simulation = useSimulation();
  return (
    <div className="flex h-screen flex-col bg-[#0A0A0B]">
      <DemoHeader />
      <p className="bg-[#172554] px-4 py-2 text-center text-sm text-[#DBEAFE]">
        Simulation only. Decisions stay in this tab and cannot authorize live actions. Refresh to reset.
      </p>
      <DemoLayout>
        <ChatInterface evaluate={simulation.evaluate} />
        <GovernancePanel simulation={simulation} />
      </DemoLayout>
      <DemoFooter />
    </div>
  );
}
