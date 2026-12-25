"""Demo tools for the governed agent.

with_governance checks the matching SidClaw policy before the function runs.
If a person must approve, it waits for the decision and then continues.
The four fields must match a policy in your dashboard; without a match the
call is denied.
"""
from langchain_core.tools import tool
from sidclaw import SidClaw
from sidclaw.middleware import GovernanceConfig, with_governance


def create_governed_tools(client: SidClaw) -> list:
    @tool
    @with_governance(client, GovernanceConfig(
        operation="search_docs",
        target_integration="knowledge_base",
        resource_scope="docs",
        data_classification="internal",
    ))
    def search_docs(query: str) -> str:
        """Search the internal knowledge base for documentation and policies."""
        # Mock implementation
        return f"Found 3 results for '{query}': 1. Refund Policy v2.1, 2. Returns FAQ, 3. Customer Guide"

    @tool
    @with_governance(client, GovernanceConfig(
        operation="send_email",
        target_integration="email_service",
        resource_scope="emails",
        data_classification="confidential",
    ))
    def send_email(message: str) -> str:
        """Send an email to a customer. Requires governance approval."""
        # Mock implementation — in production this would actually send
        return f"Email sent: {message[:100]}"

    @tool
    @with_governance(client, GovernanceConfig(
        operation="export_data",
        target_integration="data_store",
        resource_scope="records",
        data_classification="restricted",
    ))
    def export_data(query: str) -> str:
        """Export customer data records. Blocked by data protection policy."""
        # This should never execute — the policy blocks it
        return f"Exported data for: {query}"

    return [search_docs, send_email, export_data]
