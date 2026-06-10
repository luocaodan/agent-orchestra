# Oncall cheatsheet — checkout-service

- Logs: `logs/app.log` (structured: `<ts> <LEVEL> <component> <message>`)
- Quick health: `curl :8631/healthz`, pool: `curl :8631/debug/pool`
- Error budget: 99.9% monthly on POST /checkout
- Escalation: page payments-platform if gateway-side; page storage if DB-side
- Severity guide: checkout error rate >10% for 5m = SEV-2; >50% = SEV-1
- Always note the deploy timeline first: most checkout SEVs are self-inflicted.
