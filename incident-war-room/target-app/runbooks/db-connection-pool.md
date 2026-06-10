# Runbook: DB connection pool exhaustion

**Severity when triggered:** SEV-2 (checkout down = revenue impact)

## Symptoms

- `DB_POOL_TIMEOUT` errors in app.log: `timed out acquiring connection after Nms`
- Checkout p99 latency pinned at the pool acquire timeout (currently 5000ms)
- `GET /debug/pool` shows `in_use` == `size` and `waiting` > 0
- Periodic `pool stats` log lines show `in_use` climbing and never recovering

## Diagnosis

1. Check `/debug/pool` — if `in_use` equals pool size and stays there, you have
   either a genuine traffic spike or a **connection leak**.
2. Grep the pool stats telemetry and look at the *shape*:
   `grep "pool stats" logs/app.log | tail -50`
   - Spike-and-recover ⇒ load. **Monotonic climb that never comes back down,
     while request rate is flat ⇒ leak.**
3. A leak means some code path calls `pool.acquire()` without a matching
   `pool.release()`. Audit recent changes to any handler touching the pool —
   pay special attention to **early returns and error paths** added between
   `acquire()` and `release()`.
4. Correlate the climb rate with a specific event type in the logs. The leak
   rate equals the frequency of whichever branch forgets to release.

## Mitigation

- Immediate: restart the service to reset the pool (buys time, does not fix).
- Real fix: find the leaking path and pair every `acquire()` with a `release()`
  in a `finally` block. Do NOT just raise the pool size or acquire timeout —
  that only delays the time-to-exhaustion.

## History

- INC-2023-114: identical signature — a refactor added an early `return` in an
  error branch between acquire and release. Found by diffing handlers changed
  in the deploy window.
