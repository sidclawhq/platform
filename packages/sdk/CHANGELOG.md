# Changelog

## 0.2.3

- **Security:** LangChain tools wrapped with `governTool` or `governTools` skipped governance when called with `call()`, `_call()` or `func()`. Every entry point is now evaluated, once per call.
- `governGoogleADKTool` works with real `@google/adk` tools: it keeps `runAsync()`, which the ADK runtime calls, and governs it.
- `governClaudeAgentTool` works with tools made by `tool()` from `@anthropic-ai/claude-agent-sdk`, which use `handler`.

## 0.1.1

- Add MCP governance proxy CLI (`sidclaw-mcp-proxy`)
- Add OpenClaw skill and integration
- Add framework wrappers: OpenAI Agents SDK, CrewAI
- Fix 429 retry test timeout
- Improve error message when `@modelcontextprotocol/sdk` is not installed

## 0.1.0

Initial release.

- `AgentIdentityClient` — evaluate actions, wait for approval, record outcomes
- `withGovernance()` — higher-order function wrapper
- `GovernanceMCPServer` — MCP governance proxy
- Framework wrappers: LangChain, Vercel AI
- `verifyWebhookSignature()` — webhook payload verification
