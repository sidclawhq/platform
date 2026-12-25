/**
 * Every way into a framework's tool must be governed, exactly once. These use
 * LangChain itself and the real shapes of ADK and Claude Agent SDK tools.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DynamicTool, tool } from '@langchain/core/tools';
import type { AgentIdentityClient } from '../../client/agent-identity-client';
import { ActionDeniedError } from '../../errors';
import { governTool } from '../langchain';
import { governGoogleADKTool } from '../google-adk';
import { governClaudeAgentTool } from '../claude-agent-sdk';

let decision: 'allow' | 'deny';
const evaluate = vi.fn(async () => ({ decision, trace_id: 't', reason: 'r', policy_rule_id: null, approval_request_id: null }));
const recordOutcome = vi.fn(async () => {});
const client = { evaluate, recordOutcome } as unknown as AgentIdentityClient;
const body = vi.fn(async (..._args: unknown[]) => 'done');

/** Like @google/adk's FunctionTool: runAsync lives on the class and calls a private execute. */
class FunctionTool {
  readonly name = 'x';
  readonly description = 'd';
  private readonly execute = body;
  async runAsync(req: { args: unknown; toolContext: unknown }) {
    return this.execute(req.args, req.toolContext);
  }
}

type Call = () => Promise<unknown>;
const input = { q: 'a' };
const schema = { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } as const;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const structured = (): any => governTool(tool(body, { name: 'x', description: 'd', schema }) as any, { client });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dynamic = (): any => governTool(new DynamicTool({ name: 'x', description: 'd', func: body as any }) as any, { client });
const adk = () => governGoogleADKTool(client, new FunctionTool());
const claude = () => governClaudeAgentTool(client, { name: 'x', description: 'd', inputSchema: {}, handler: body });

const calls: [string, Call][] = [
  ['LangChain tool invoke', () => structured().invoke(input)],
  ['LangChain tool call', () => structured().call(input)],
  ['LangChain tool _call', () => structured()._call(input)],
  ['LangChain tool func', () => structured().func(input)],
  ['LangChain tool batch', () => structured().batch([input])],
  ['LangChain DynamicTool invoke', () => dynamic().invoke('a')],
  ['LangChain DynamicTool call', () => dynamic().call('a')],
  ['ADK FunctionTool runAsync', () => adk().runAsync({ args: input, toolContext: { id: 1 } })],
  ['ADK plain object execute', () => governGoogleADKTool(client, { name: 'x', execute: body }).execute(input)],
  ['Claude Agent SDK handler', () => claude().handler(input, { id: 1 })],
  ['Claude custom execute', () => governClaudeAgentTool(client, { name: 'x', execute: body }).execute(input)],
];

describe.each(calls)('%s', (_name, call) => {
  beforeEach(() => vi.clearAllMocks());

  it('runs nothing when denied', async () => {
    decision = 'deny';
    await expect(call()).rejects.toThrow(ActionDeniedError);
    expect(body).not.toHaveBeenCalled();
  });

  it('is evaluated and recorded once when allowed', async () => {
    decision = 'allow';
    await call();
    expect(body).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(recordOutcome).toHaveBeenCalledTimes(1);
  });
});

it('passes the framework context through and sends ADK args to the policy', async () => {
  vi.clearAllMocks();
  decision = 'allow';
  await adk().runAsync({ args: input, toolContext: { id: 1 } });
  expect(body).toHaveBeenLastCalledWith(input, { id: 1 });
  expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ context: { google_adk_tool: 'x', params: input } }));
  await claude().handler(input, { id: 2 });
  expect(body).toHaveBeenLastCalledWith(input, { id: 2 });
});

it('refuses a tool it cannot govern', () => {
  expect(() => governGoogleADKTool(client, { name: 'x' })).toThrow(TypeError);
  expect(() => governClaudeAgentTool(client, { name: 'x' })).toThrow(TypeError);
});
