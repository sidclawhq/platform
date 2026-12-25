#!/usr/bin/env python3
"""
{{projectName}} — Governed AI Agent (OpenAI Agents)

This agent has 3 tools, each demonstrating a different governance outcome:
  search_docs  → Allowed instantly (safe read operation)
  send_email   → Requires human approval (check the dashboard!)
  export_data  → Blocked by policy (data protection)

Run: python main.py
Dashboard: https://app.sidclaw.com/dashboard/approvals
"""

import asyncio
import os
from dotenv import load_dotenv
from sidclaw import AsyncSidClaw
from sidclaw.middleware import async_with_governance
from tools import TOOLS, HANDLERS, GOVERNANCE

load_dotenv()

agent_id = os.environ.get("SIDCLAW_AGENT_ID", "")
if not agent_id:
    print("Error: SIDCLAW_AGENT_ID is not set in .env")
    print("  1. Go to https://app.sidclaw.com/dashboard/agents")
    print("  2. Create an agent")
    print("  3. Copy the agent ID into .env as SIDCLAW_AGENT_ID")
    exit(1)

client = AsyncSidClaw(
    api_key=os.environ["SIDCLAW_API_KEY"],
    base_url=os.environ.get("SIDCLAW_API_URL", "https://api.sidclaw.com"),
    agent_id=agent_id,
)

# Wrap each handler with governance: it checks the matching SidClaw policy first
# and, if a person must approve, waits for the decision before it runs.
governed = [
    (tool_def, async_with_governance(client, config)(handler))
    for tool_def, handler, config in zip(TOOLS, HANDLERS, GOVERNANCE)
]


async def main():
    print("{{projectName}} — Governed AI Agent (OpenAI Agents)")
    print("=" * 50)
    print()

    labels = [
        ("1. Searching knowledge base (should be ALLOWED)...", {"query": "refund policy"}),
        ("2. Sending customer email (should REQUIRE APPROVAL)...", {"message": "Send follow-up to customer about their refund request"}),
        ("3. Exporting customer data (should be DENIED)...", {"query": "Export all customer records to CSV"}),
    ]

    for i, ((label, args), (_, handler)) in enumerate(zip(labels, governed)):
        print(label)
        if i == 1:
            print("   Check your dashboard: https://app.sidclaw.com/dashboard/approvals")
            print("   Approve the request, then the tool will execute.")
        try:
            result = await handler(args)
            print(f"   Result: {result}")
        except Exception as e:
            if i == 1:
                print(f"   Pending: {e}")
                print("   -> Go to the dashboard and approve this request!")
            else:
                print(f"   Blocked: {e}")
        print()

    print("=" * 50)
    print("Done! Check the trace viewer: https://app.sidclaw.com/dashboard/audit")


if __name__ == "__main__":
    asyncio.run(main())
