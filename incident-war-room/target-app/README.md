# shoply checkout-service

![deploy](https://img.shields.io/badge/deploy-main-blue)

Handles cart checkout: charges the card via the payment gateway, persists the
order, reserves inventory.

## Endpoints

- `POST /checkout` — `{cart_id, card, items, amount, coupon?}`
- `GET /orders/:id`
- `GET /healthz`, `GET /debug/pool`

## Local dev

```
node server.js              # starts on :8631
node tools/loadgen.js       # synthetic traffic + metrics capture
```

Logs land in `logs/app.log` (see runbooks/ for the oncall guides).

## Incident contact

Oncall: #checkout-oncall · Deploys: #deploys · Runbooks: `runbooks/`
