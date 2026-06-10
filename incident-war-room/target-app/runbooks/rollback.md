# Runbook: rolling back a deploy

1. Identify the currently deployed version: first `boot` line in app.log
   includes `version=<short-sha>`.
2. `git log --oneline -15` to see what shipped recently. Deploys go out from
   `main`; the deploy window is in #deploys (and ops/deploy.yaml records the
   pipeline).
3. Roll back: redeploy the previous known-good sha. For checkout-service a
   rollback takes ~4 minutes end-to-end.
4. Rollback first, root-cause second — if a deploy is correlated with a SEV,
   roll it back before finishing the investigation.
