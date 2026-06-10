// Load generator + metrics capture for checkout-service.
//
// Boots the real server in-process, fires real HTTP traffic at it for
// DURATION seconds, and samples real pool/error/latency stats into
// ../metrics.json. Log timestamps are mapped onto a fixed incident window
// (03:00Z onward) so a captured run reads like a production incident, but
// every number is measured, not fabricated.
//
// Traffic mix: ~89% checkouts with valid cards, ~1.2% checkouts with cards
// the gateway declines (normal!), ~10% order lookups. Seeded RNG for a
// reproducible request schedule.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setClock, setQuiet, log } from '../logger.js';
import { pool } from '../db.js';
import { boot } from '../server.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8631;
const BASE = `http://127.0.0.1:${PORT}`;
const DURATION_S = Number(process.env.DURATION_S ?? 200);
const RPS = 12;
const DECLINE_RATE = 0.012;
const LOOKUP_RATE = 0.1;
const INCIDENT_START = Date.parse('2026-06-10T03:00:00.000Z');

// mulberry32 — tiny seeded PRNG, reproducible request schedule
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(1337);

const realStart = Date.now();
setClock(() => new Date(INCIDENT_START + (Date.now() - realStart)));
setQuiet(true);

const results = []; // {t, status, latency, declined}
let inflight = 0;

async function fire() {
  const t = (Date.now() - realStart) / 1000;
  const started = Date.now();
  inflight++;
  try {
    let status;
    if (rng() < LOOKUP_RATE) {
      const res = await fetch(`${BASE}/orders/ord-${1000 + Math.floor(rng() * 900)}`, {
        signal: AbortSignal.timeout(8000),
      });
      status = res.status;
      await res.arrayBuffer();
    } else {
      const declined = rng() < DECLINE_RATE;
      const card = declined ? '4000000000000002' : '4242424242424242';
      const res = await fetch(`${BASE}/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cart_id: `c-${4000 + Math.floor(rng() * 5000)}`,
          card,
          items: [{ sku: `sku-${Math.floor(rng() * 200)}`, qty: 1 + Math.floor(rng() * 3) }],
          amount: (10 + rng() * 140).toFixed(2),
          coupon: rng() < 0.15 ? 'SAVE10' : undefined,
        }),
        signal: AbortSignal.timeout(8000),
      });
      status = res.status;
      await res.arrayBuffer();
    }
    results.push({ t, status, latency: Date.now() - started });
  } catch {
    results.push({ t, status: 0, latency: Date.now() - started }); // client timeout
  } finally {
    inflight--;
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const samples = [];
function sample() {
  const now = (Date.now() - realStart) / 1000;
  const windowed = results.filter(r => r.t > now - 10);
  const lat = windowed.map(r => r.latency).sort((a, b) => a - b);
  const errors = windowed.filter(r => r.status >= 500 || r.status === 0).length;
  const s = pool.stats();
  samples.push({
    t: Math.round(now),
    ts: new Date(INCIDENT_START + now * 1000).toISOString(),
    pool_in_use: s.in_use,
    pool_free: s.free,
    pool_waiting: s.waiting,
    rps: Number((windowed.length / 10).toFixed(1)),
    err_rate: Number((windowed.length ? errors / windowed.length : 0).toFixed(3)),
    p50_ms: percentile(lat, 50),
    p99_ms: percentile(lat, 99),
    inflight,
  });
}

async function main() {
  const server = boot(PORT);
  await new Promise(r => setTimeout(r, 300));

  const tickMs = 1000 / RPS;
  const firing = setInterval(fire, tickMs);
  const sampling = setInterval(sample, 5000);
  const progress = setInterval(() => {
    const s = pool.stats();
    console.log(
      `[loadgen] t=${Math.round((Date.now() - realStart) / 1000)}s sent=${results.length} pool=${s.in_use}/${s.size} waiting=${s.waiting}`
    );
  }, 20000);

  await new Promise(r => setTimeout(r, DURATION_S * 1000));
  clearInterval(firing);
  clearInterval(sampling);
  clearInterval(progress);
  await new Promise(r => setTimeout(r, 2000));
  sample();
  log('INFO', 'loadgen', `capture complete requests=${results.length}`);

  fs.writeFileSync(
    path.join(DIR, '..', 'metrics.json'),
    JSON.stringify({ incident_start: new Date(INCIDENT_START).toISOString(), samples }, null, 2)
  );

  const errors = results.filter(r => r.status >= 500 || r.status === 0).length;
  const declined = results.filter(r => r.status === 402).length;
  console.log(
    `[loadgen] done: ${results.length} requests, ${errors} errors (${((errors / results.length) * 100).toFixed(1)}%), ${declined} declines`
  );
  server.close();
  process.exit(0);
}

main();
