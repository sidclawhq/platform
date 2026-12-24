# MedAssist Health — Interactive Demo

AI clinical assistant. Demonstrates governance for:
- **Allow:** Chart review, literature search
- **Approval Required:** Lab orders, patient communication
- **Deny:** Medication prescribing, treatment plan modification

## Run Locally

```bash
npm run dev  # Starts on port 3005
```

## Simulation scope

This walkthrough uses scripted scenarios and fictional data. Each tab holds its own
decisions in memory. Refreshing clears them. No API, database, model provider or
credentials are needed. Keep production secrets out of demo deployments.

You can confirm your own request here. This only updates the simulation. Live
approval requests require an independent reviewer. Simulated traces cannot serve
as evidence of independent review.
