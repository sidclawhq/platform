# Atlas Financial — Interactive Demo

AI customer support agent for a fictional fintech company. Demonstrates SidClaw governance with:
- **Allow:** Knowledge base search, account lookup
- **Approval Required:** Customer email sending, case updates
- **Deny:** PII export, account closure

## Run Locally

```bash
npm run dev  # Starts on port 3003
```

## Simulation scope

This walkthrough uses scripted scenarios and fictional data. Each tab holds its own
decisions in memory. Refreshing clears them. No API, database, model provider or
credentials are needed. Keep production secrets out of demo deployments.

You can confirm your own request here. This only updates the simulation. Live
approval requests require an independent reviewer. Simulated traces cannot serve
as evidence of independent review.
