# Runbook: payment gateway errors & declines

## Declines are not incidents

`code=card_declined` is a normal business outcome (~1-2% of charge attempts,
mostly expired/test cards). Declines alone must never page oncall.

If the decline *rate* spikes above 5% sustained, suspect the gateway, not us —
check the gateway status page before touching this service.

## Gateway timeouts

`charge timeout` (>2s) at >0.5%: open a ticket with the gateway provider.
The service does not retry charges (idempotency risk).

## What declines should NOT do

A declined charge is a clean 402 to the client. It must not consume resources,
must not create an order, and must not affect other requests in any way.
