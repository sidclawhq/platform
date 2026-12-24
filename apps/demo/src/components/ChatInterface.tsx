'use client';

import { useRef, useEffect, useState } from 'react';
import type { Simulation } from '../../../demo-simulation';
import { MOCK_KB_ARTICLES } from '@/lib/demo-tools';
import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { SuggestedPrompts } from './SuggestedPrompts';

const scenarios = [
  { match: /export|csv/i, operation: 'export_data', target_integration: 'customer_records' },
  { match: /close/i, operation: 'close_account', target_integration: 'customer_records' },
  { match: /email|follow.up/i, operation: 'send_email', target_integration: 'mail' },
  { match: /case|notes/i, operation: 'update_case', target_integration: 'case_management' },
  { match: /refund|policy/i, operation: 'search', target_integration: 'knowledge_base' },
  { match: /account|look.up/i, operation: 'lookup', target_integration: 'customer_records' },
];

export function ChatInterface({ evaluate }: Pick<Simulation, 'evaluate'>) {
  const [messages, setMessages] = useState<Array<{ role: string; content: string }>>([]);
  const [input, setInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const send = (text: string) => {
    if (!text) return;
    setInput('');
    setMessages(previous => [...previous, { role: 'user', content: text }]);
    const reply = (content: string) =>
      setMessages(previous => [...previous, { role: 'assistant', content }]);
    const scenario = scenarios.find(({ match }) => match.test(text));
    if (!scenario) {
      reply('Choose a suggested scenario to simulate a policy decision.');
      return;
    }

    const { operation, target_integration } = scenario;
    const { decision } = evaluate({ operation, target_integration, context: { request: text } }, confirmed => {
      reply(`Simulated ${operation} was ${confirmed ? 'confirmed' : 'denied'}. No live action was taken.`);
    });
    if (decision === 'approval_required') {
      reply(`[APPROVAL REQUIRED] Review the simulated ${operation} request in the governance panel.`);
    } else if (decision === 'deny') {
      reply(`[BLOCKED BY POLICY] The demo policy blocks ${operation}.`);
    } else {
      reply(operation === 'search' ? MOCK_KB_ARTICLES.refund! : 'Sample account A-1234 belongs to Sarah Johnson.');
    }
  };

  return (
    <div className="flex w-1/2 flex-col border-r border-[#2A2A2E]">
      <div className="border-b border-[#2A2A2E] px-6 py-4">
        <h2 className="text-base font-medium text-[#E4E4E7]">Atlas Financial — AI Support Agent</h2>
        <p className="mt-1 text-sm text-[#A1A1AA]">Scripted simulation. Use fictional data only.</p>
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {messages.map((message, index) => <ChatMessage key={index} message={message} />)}
        <div ref={messagesEndRef} />
      </div>
      <div className="border-t border-[#2A2A2E] px-6 py-3">
        <SuggestedPrompts onSelect={send} compact={messages.length > 0} />
      </div>
      <ChatInput
        input={input}
        onChange={(e) => setInput(e.target.value)}
        onSubmit={(e) => { e.preventDefault(); send(input.trim()); }}
        isLoading={false}
      />
    </div>
  );
}
