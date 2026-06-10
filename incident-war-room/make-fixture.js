// Generates fixtures/replay.jsonl for the War Room demo.
//
// The tool_result events are produced by CALLING THE REAL TOOLS over the real
// seeded artifacts (logs, metrics, git history) — nothing is mocked. The agent
// reasoning is an authored narration of the investigation, with every number
// interpolated from the real data. Re-run after re-seeding.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { logTools, codeTools, metricTools, runbookTools } from './tools.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TA = path.join(DIR, 'target-app');

// ------------------------------------------------------------ real values

const T = Object.fromEntries(
  [...logTools, ...codeTools, ...metricTools, ...runbookTools].map(t => [t.name, t.handler])
);
const view = (s, n = 700) => {
  if (typeof s !== 'string') s = JSON.stringify(s, null, 2);
  return s.length > n ? s.slice(0, n) + `\n… [truncated, ${s.length} chars total]` : s;
};

const git = (...a) =>
  execFileSync('git', [`--git-dir=${path.join(TA, '_git')}`, `--work-tree=${TA}`, ...a], { encoding: 'utf8' }).trim();

const HEAD = git('rev-parse', '--short', 'HEAD');
const BUG = git('log', '--pretty=%h', '--grep=flatten happy path').trim();
const BUG_AUTHOR = git('log', '-1', '--pretty=%an', BUG);
const RH = git('log', '--pretty=%h', '--grep=bump pool acquire timeout').trim(); // red herring

const metrics = JSON.parse(fs.readFileSync(path.join(TA, 'metrics.json'), 'utf8'));
const S = metrics.samples;
const healthy = S.find(s => s.err_rate === 0 && s.p99_ms > 0);
const exhausted = S.find(s => s.pool_in_use >= 10);
const melted = S.find(s => s.err_rate >= 0.9);
const last = S.at(-1);
const EXH_TS = exhausted.ts.slice(11, 19);

const logLines = fs.readFileSync(path.join(TA, 'logs', 'app.log'), 'utf8').split('\n').filter(Boolean);
const declines = logLines.filter(l => l.includes('charge declined'));
const errors = logLines.filter(l => l.includes('DB_POOL_TIMEOUT'));
const N_DECL = declines.length;
const N_ERR = errors.length;
const FIRST_DECL_TS = declines[0].slice(11, 19);
const LAST_DECL_TS = declines.at(-1).slice(11, 19);
const FIRST_ERR_TS = errors[0].slice(11, 19);

console.log(`real values: HEAD=${HEAD} BUG=${BUG} (${BUG_AUTHOR}) RH=${RH}`);
console.log(`  declines=${N_DECL} (${FIRST_DECL_TS}..${LAST_DECL_TS}) errors=${N_ERR} firstErr=${FIRST_ERR_TS} exhausted=${EXH_TS}`);

// ------------------------------------------------------------ event script

const events = [];
let t = 0;
const at = (dt, type, fields) => {
  t += dt;
  events.push({ type, t: Number(t.toFixed(1)), ...fields });
};
// parallel lanes: events emitted with explicit timestamps
const lane = (t0, type, fields) => events.push({ type, t: Number(t0.toFixed(1)), ...fields });

const status = (dt, id, status_, detail = '') => at(dt, 'status', { id, status: status_, detail });
const msg = (dt, id, kind, text, meta = {}) => at(dt, 'msg', { id, kind, text, meta });

// ---- opening
at(0, 'run_meta', {
  title: 'Incident War Room',
  subtitle: 'shoply checkout-service · SEV-1 · 2026-06-10',
  mode: 'REPLAY',
  accent: '#ff5f56',
});
at(0.5, 'phase', { name: '📟 Page', detail: 'SEV-1 fired' });
at(0.5, 'log', { text: `PagerDuty 03:02Z — checkout-service POST /checkout error rate 100% (budget 0.1%). Paging the war room.` });
at(1, 'agent', { id: 'commander', name: 'Incident Commander', role: 'leads the investigation', emoji: '🧭', group: 'command' });
at(0.8, 'agent', { id: 'logs', name: 'Log Analyst', role: 'reads the tea leaves in app.log', emoji: '🔍', group: 'specialists' });
at(0.4, 'agent', { id: 'code', name: 'Code Detective', role: 'hunts the diff that did it', emoji: '🕵️', group: 'specialists' });
at(0.4, 'agent', { id: 'metrics', name: 'Metrics Analyst', role: 'curves never lie', emoji: '📈', group: 'specialists' });
at(0.4, 'agent', { id: 'runbook', name: 'Runbook Librarian', role: 'institutional memory', emoji: '📚', group: 'specialists' });
status(1, 'commander', 'thinking', 'triaging the page');
msg(2.5, 'commander', 'thought', `Error rate 100% but the service is up — and p50 is pinned at ~5 seconds, suspiciously close to a timeout constant. This is a resource problem, not a crash. Deployed version is ${HEAD}, shipped 02:47Z, alert fired 03:02Z. Fanning out four parallel investigations: logs, recent code changes, metrics, runbooks.`);
at(1.5, 'phase', { name: '🔬 Parallel investigation', detail: '4 specialists, 4 angles' });
at(0.3, 'edge', { from: 'commander', to: 'logs', label: 'dispatch', kind: 'flow' });
at(0.2, 'edge', { from: 'commander', to: 'code', label: 'dispatch', kind: 'flow' });
at(0.2, 'edge', { from: 'commander', to: 'metrics', label: 'dispatch', kind: 'flow' });
at(0.2, 'edge', { from: 'commander', to: 'runbook', label: 'dispatch', kind: 'flow' });
at(0.1, 'log', { text: 'Commander dispatched 4 specialists in parallel' });
status(0.2, 'commander', 'waiting', 'awaiting findings');

// ---- parallel investigation (interleaved lanes), base time ~10s
const base = t;

// LOGS lane
let tl = base + 0.5;
const L = (dt, ...a) => { tl += dt; return tl; };
lane(L(0), 'status', { id: 'logs', status: 'tool', detail: 'log_stats' });
lane(L(0.1), 'msg', { id: 'logs', kind: 'tool_call', text: 'log_stats()', meta: { tool: 'log_stats' } });
lane(L(2.5), 'msg', { id: 'logs', kind: 'tool_result', text: view(T.log_stats({})), meta: { tool: 'log_stats' } });
lane(L(0.2), 'status', { id: 'logs', status: 'thinking' });
lane(L(4), 'msg', { id: 'logs', kind: 'thought', text: `${logLines.length} lines in the window. The story is in the per-minute table: 03:00 is clean INFO, then ERRORs explode from 03:01 onward — and the top pattern is one single message repeated ${N_ERR}×: "ERROR checkout DB_POOL_TIMEOUT". Let me see the exact error text.` });
lane(L(1), 'status', { id: 'logs', status: 'tool', detail: 'grep_logs' });
lane(L(0.1), 'msg', { id: 'logs', kind: 'tool_call', text: 'grep_logs({"pattern":"DB_POOL_TIMEOUT","limit":8})', meta: { tool: 'grep_logs' } });
lane(L(2.5), 'msg', { id: 'logs', kind: 'tool_result', text: view(T.grep_logs({ pattern: 'DB_POOL_TIMEOUT', limit: 8 })), meta: { tool: 'grep_logs' } });
lane(L(3.5), 'msg', { id: 'logs', kind: 'thought', text: `First DB_POOL_TIMEOUT at ${FIRST_ERR_TS}. The error message is self-incriminating: "timed out acquiring connection after 5000ms (pool size=10 in_use=10 waiting=…)". The pool is full and nobody is giving connections back. The service helpfully logs pool telemetry every 15s — let's see the shape.` });
lane(L(0.8), 'status', { id: 'logs', status: 'tool', detail: 'grep_logs' });
lane(L(0.1), 'msg', { id: 'logs', kind: 'tool_call', text: 'grep_logs({"pattern":"pool stats","limit":14})', meta: { tool: 'grep_logs' } });
lane(L(2.5), 'msg', { id: 'logs', kind: 'tool_result', text: view(T.grep_logs({ pattern: 'pool stats', limit: 14 })), meta: { tool: 'grep_logs' } });
lane(L(4), 'msg', { id: 'logs', kind: 'thought', text: `in_use climbs 3 → 5 → 9 → 10 between 03:00:15 and 03:01:15 and NEVER comes back down — with waiting piling up to ~60. A monotonic climb that survives constant traffic is a leak signature, not a load spike. One more thing: what was happening while it climbed?` });
lane(L(0.8), 'status', { id: 'logs', status: 'tool', detail: 'grep_logs' });
lane(L(0.1), 'msg', { id: 'logs', kind: 'tool_call', text: 'grep_logs({"pattern":"charge declined","limit":12})', meta: { tool: 'grep_logs' } });
lane(L(2.5), 'msg', { id: 'logs', kind: 'tool_result', text: view(T.grep_logs({ pattern: 'charge declined', limit: 12 })), meta: { tool: 'grep_logs' } });
lane(L(4.5), 'msg', { id: 'logs', kind: 'finding', text: `FINDING — Timeline from app.log (${logLines.length} lines):
1. 03:00:00–${FIRST_DECL_TS}: healthy. Orders complete in 100-200ms.
2. ${FIRST_DECL_TS}–${LAST_DECL_TS}: exactly ${N_DECL} "charge declined" WARNs (gateway declines, card=****0002).
3. Pool telemetry climbs monotonically 3→10 over the same window and never recovers; waiting hits ~60.
4. ${FIRST_ERR_TS} onward: ${N_ERR}× "DB_POOL_TIMEOUT … after 5000ms (pool size=10 in_use=10)". All checkout traffic fails.
Ruled out: no crashes, no restarts, no DB-side errors, no gateway timeouts. The pool fills up and stays full — something acquires connections and never releases them.`, meta: { final: true } });
lane(L(0.3), 'status', { id: 'logs', status: 'done' });
lane(L(0.2), 'edge', { from: 'logs', to: 'commander', label: 'finding', kind: 'evidence' });
lane(L(0.1), 'artifact', { id: 'ev-logs', kind: 'evidence', title: '🔍 Log Analyst — finding', body: `Healthy until ~${FIRST_ERR_TS}, then ${N_ERR}× DB_POOL_TIMEOUT (5000ms, pool 10/10). Pool in_use climbed 3→10 during a window containing exactly ${N_DECL} payment-decline WARNs, and never recovered. Leak signature.`, status: 'done', refs: ['app.log'] });
lane(L(0.1), 'log', { text: 'Log Analyst reported: pool exhaustion, leak signature' });

// CODE lane
let tc = base + 1.2;
const C = dt => { tc += dt; return tc; };
lane(C(0), 'status', { id: 'code', status: 'tool', detail: 'git_log' });
lane(C(0.1), 'msg', { id: 'code', kind: 'tool_call', text: 'git_log({"n":15})', meta: { tool: 'git_log' } });
lane(C(2), 'msg', { id: 'code', kind: 'tool_result', text: view(T.git_log({ n: 15 })), meta: { tool: 'git_log' } });
lane(C(0.2), 'status', { id: 'code', status: 'thinking' });
lane(C(4.5), 'msg', { id: 'code', kind: 'thought', text: `Deployed HEAD is ${HEAD}. Four commits shipped in the 48h before the incident. Two touch the request path: ${BUG} "refactor(checkout): flatten happy path, early-return on gateway declines" (${BUG_AUTHOR}) and ${RH} "fix(db): bump pool acquire timeout 3000ms → 5000ms" (also ${BUG_AUTHOR}, same evening). A refactor of the checkout handler + a pool-timeout change right before a pool-exhaustion incident? Reading both.` });
lane(C(0.8), 'status', { id: 'code', status: 'tool', detail: 'git_show' });
lane(C(0.1), 'msg', { id: 'code', kind: 'tool_call', text: `git_show({"sha":"${BUG}"})`, meta: { tool: 'git_show' } });
lane(C(2.5), 'msg', { id: 'code', kind: 'tool_result', text: view(T.git_show({ sha: BUG }), 1100), meta: { tool: 'git_show' } });
lane(C(5), 'msg', { id: 'code', kind: 'thought', text: `Found it. The refactor REMOVED the try/finally that guaranteed pool.release(conn). In the new flat structure, release only happens on the happy path — but the payment-declined branch does an early \`return respond(res, 402, …)\` BETWEEN acquire() and release(). Every declined charge leaks one connection, permanently. Checking the other suspect to be fair.` });
lane(C(0.8), 'status', { id: 'code', status: 'tool', detail: 'git_show' });
lane(C(0.1), 'msg', { id: 'code', kind: 'tool_call', text: `git_show({"sha":"${RH}"})`, meta: { tool: 'git_show' } });
lane(C(2), 'msg', { id: 'code', kind: 'tool_result', text: view(T.git_show({ sha: RH }), 600), meta: { tool: 'git_show' } });
lane(C(3.5), 'msg', { id: 'code', kind: 'thought', text: `${RH} only changes the acquire timeout constant 3000→5000ms. It cannot leak anything — but it's a tell: ${BUG_AUTHOR} was already seeing slow acquires (in staging, after his refactor) and treated the symptom instead of finding the cause. Confirming the bug is live at HEAD.` });
lane(C(0.8), 'status', { id: 'code', status: 'tool', detail: 'read_file' });
lane(C(0.1), 'msg', { id: 'code', kind: 'tool_call', text: 'read_file({"path":"server.js"})', meta: { tool: 'read_file' } });
lane(C(2), 'msg', { id: 'code', kind: 'tool_result', text: view(T.read_file({ path: 'server.js' }), 500), meta: { tool: 'read_file' } });
lane(C(4.5), 'msg', { id: 'code', kind: 'finding', text: `FINDING — Prime suspect: commit ${BUG} (${BUG_AUTHOR}, 06-08 14:37) "refactor(checkout): flatten happy path".
Mechanism: the refactor removed the try/finally around the checkout handler. The declined-payment branch now returns 402 between pool.acquire() and pool.release() → one connection leaked per declined charge. Bug is present at deployed HEAD (${HEAD}).
Runner-up examined and cleared: ${RH} (timeout 3000→5000ms) cannot leak — but it delayed the symptom and suggests slow acquires were already visible to the author.
Predicted signature: pool in_use should step up once per gateway decline, then plateau at 10.`, meta: { final: true } });
lane(C(0.3), 'status', { id: 'code', status: 'done' });
lane(C(0.2), 'edge', { from: 'code', to: 'commander', label: 'finding', kind: 'evidence' });
lane(C(0.1), 'artifact', { id: 'ev-code', kind: 'evidence', title: '🕵️ Code Detective — finding', body: `Commit ${BUG} (${BUG_AUTHOR}) removed try/finally in handleCheckout; declined-payment branch returns without pool.release(). One leaked connection per decline. ${RH} (timeout bump) examined and cleared — though it masked the symptom.`, status: 'done', refs: [BUG, RH] });
lane(C(0.1), 'log', { text: `Code Detective fingered commit ${BUG}` });

// METRICS lane
let tm = base + 2.0;
const M = dt => { tm += dt; return tm; };
lane(M(0), 'status', { id: 'metrics', status: 'tool', detail: 'list_metrics' });
lane(M(0.1), 'msg', { id: 'metrics', kind: 'tool_call', text: 'list_metrics()', meta: { tool: 'list_metrics' } });
lane(M(1.5), 'msg', { id: 'metrics', kind: 'tool_result', text: view(T.list_metrics({})), meta: { tool: 'list_metrics' } });
lane(M(0.8), 'status', { id: 'metrics', status: 'tool', detail: 'query_metric' });
lane(M(0.1), 'msg', { id: 'metrics', kind: 'tool_call', text: 'query_metric({"name":"pool_in_use"})', meta: { tool: 'query_metric' } });
lane(M(2), 'msg', { id: 'metrics', kind: 'tool_result', text: view(T.query_metric({ name: 'pool_in_use' })), meta: { tool: 'query_metric' } });
lane(M(4), 'msg', { id: 'metrics', kind: 'thought', text: `pool_in_use: a monotonic staircase ${S[0].pool_in_use}→10 over ~70s, then a dead-flat plateau at 10 for the rest of the capture. Pools under load breathe — acquire/release cycles make the curve oscillate. A staircase that never steps DOWN means connections check in and never check out. Cross-checking against traffic.` });
lane(M(0.8), 'msg', { id: 'metrics', kind: 'tool_call', text: 'query_metric({"name":"rps"})', meta: { tool: 'query_metric' } });
lane(M(2), 'msg', { id: 'metrics', kind: 'tool_result', text: view(T.query_metric({ name: 'rps' })), meta: { tool: 'query_metric' } });
lane(M(2.5), 'msg', { id: 'metrics', kind: 'thought', text: `Traffic is flat (~${healthy.rps}-${S[2].rps} rps completed) — no spike. Load is ruled out. Now latency and errors.` });
lane(M(0.8), 'msg', { id: 'metrics', kind: 'tool_call', text: 'query_metric({"name":"p99_ms"})', meta: { tool: 'query_metric' } });
lane(M(2), 'msg', { id: 'metrics', kind: 'tool_result', text: view(T.query_metric({ name: 'p99_ms' })), meta: { tool: 'query_metric' } });
lane(M(0.8), 'msg', { id: 'metrics', kind: 'tool_call', text: 'query_metric({"name":"err_rate"})', meta: { tool: 'query_metric' } });
lane(M(2), 'msg', { id: 'metrics', kind: 'tool_result', text: view(T.query_metric({ name: 'err_rate' })), meta: { tool: 'query_metric' } });
lane(M(4.5), 'msg', { id: 'metrics', kind: 'finding', text: `FINDING — Four curves, one story:
1. pool_in_use: staircase ${S[0].pool_in_use}→10 by ${EXH_TS}, then flat plateau at 10/10. Never recovers.
2. rps: flat throughout (~${healthy.rps}/s) — rules out a traffic spike.
3. p99: ${healthy.p99_ms}ms healthy → pinned at ${melted.p99_ms}ms after exhaustion. Pinned-at-a-constant latency = requests dying at a timeout, and 5000ms is exactly the pool acquire timeout.
4. err_rate: 0 → ${Math.round(melted.err_rate * 100)}% within one sampling window of the plateau (${melted.ts.slice(11, 19)}).
Conclusion: classic connection leak. Exhaustion at ${EXH_TS}; everything after is queueing theory.`, meta: { final: true } });
lane(M(0.3), 'status', { id: 'metrics', status: 'done' });
lane(M(0.2), 'edge', { from: 'metrics', to: 'commander', label: 'finding', kind: 'evidence' });
lane(M(0.1), 'artifact', { id: 'ev-metrics', kind: 'evidence', title: '📈 Metrics Analyst — finding', body: `pool_in_use staircases to 10/10 by ${EXH_TS} and plateaus; traffic flat; p99 pinned at exactly the 5000ms acquire timeout; err_rate ${Math.round(melted.err_rate * 100)}%. Leak, not load.`, status: 'done', refs: ['metrics.json'] });
lane(M(0.1), 'log', { text: 'Metrics Analyst: staircase-to-plateau = leak, not load' });

// RUNBOOK lane
let tr = base + 3.0;
const R = dt => { tr += dt; return tr; };
lane(R(0), 'status', { id: 'runbook', status: 'tool', detail: 'search_runbooks' });
lane(R(0.1), 'msg', { id: 'runbook', kind: 'tool_call', text: 'search_runbooks({"query":"pool"})', meta: { tool: 'search_runbooks' } });
lane(R(2), 'msg', { id: 'runbook', kind: 'tool_result', text: view(T.search_runbooks({ query: 'pool' })), meta: { tool: 'search_runbooks' } });
lane(R(0.8), 'status', { id: 'runbook', status: 'tool', detail: 'read_runbook' });
lane(R(0.1), 'msg', { id: 'runbook', kind: 'tool_call', text: 'read_runbook({"name":"db-connection-pool.md"})', meta: { tool: 'read_runbook' } });
lane(R(2.5), 'msg', { id: 'runbook', kind: 'tool_result', text: view(T.read_runbook({ name: 'db-connection-pool.md' })), meta: { tool: 'read_runbook' } });
lane(R(4), 'msg', { id: 'runbook', kind: 'thought', text: `The pool-exhaustion runbook reads like it was written for this exact incident: "monotonic climb that never comes back down, while request rate is flat ⇒ leak… audit recent changes… pay special attention to early returns and error paths added between acquire() and release()". And there's precedent: INC-2023-114 — same signature, caused by a refactor adding an early return in an error branch. Checking the payments runbook too, since declines are in the mix.` });
lane(R(0.8), 'msg', { id: 'runbook', kind: 'tool_call', text: 'read_runbook({"name":"payment-gateway.md"})', meta: { tool: 'read_runbook' } });
lane(R(2), 'msg', { id: 'runbook', kind: 'tool_result', text: view(T.read_runbook({ name: 'payment-gateway.md' })), meta: { tool: 'read_runbook' } });
lane(R(4), 'msg', { id: 'runbook', kind: 'finding', text: `FINDING — The runbooks support the leak hypothesis explicitly:
1. db-connection-pool.md decision tree: flat traffic + monotonic in_use climb ⇒ LEAK; audit "early returns and error paths added between acquire() and release()" in recent changes.
2. Precedent INC-2023-114: identical signature, caused by a refactor's early return in an error branch. Found by diffing handlers changed in the deploy window.
3. payment-gateway.md: card declines (~1-2%) are NORMAL business events — a decline must "not consume resources". So declines being correlated with the leak points at the decline HANDLING code, not the gateway.
4. Warning for the fix: do NOT just raise pool size or timeout — "that only delays time-to-exhaustion." (Note: that is precisely what commit ${RH} did.)
Mitigation per runbook: restart to reset the pool (buys time), then fix the unbalanced acquire/release.`, meta: { final: true } });
lane(R(0.3), 'status', { id: 'runbook', status: 'done' });
lane(R(0.2), 'edge', { from: 'runbook', to: 'commander', label: 'finding', kind: 'evidence' });
lane(R(0.1), 'artifact', { id: 'ev-runbook', kind: 'evidence', title: '📚 Runbook Librarian — finding', body: `Runbook decision tree rules LEAK (flat traffic + monotonic climb). Precedent INC-2023-114: refactor + early return in error branch. Declines are normal events that must not consume resources. Runbook explicitly warns against timeout bumps as a fix.`, status: 'done', refs: ['runbooks/'] });
lane(R(0.1), 'log', { text: 'Runbook Librarian: INC-2023-114 precedent matches' });

// ---- cross-examination (sequential, after slowest lane)
t = Math.max(tl, tc, tm, tr) + 1;
at(0, 'phase', { name: '⚔️ Cross-examination', detail: 'commander stress-tests the findings' });
status(0.3, 'commander', 'thinking', 'synthesizing 4 findings');
msg(4, 'commander', 'thought', `Four findings, one hypothesis: commit ${BUG} leaks a connection per declined charge. Before I declare, the causal chain needs to survive cross-examination. The leak rate should match the decline rate EXACTLY — pool size is 10, so I need to see ~10 declines before the first timeout at ${FIRST_ERR_TS}. And I need the other acquire() paths cleared.`);

at(1, 'edge', { from: 'commander', to: 'logs', label: 'cross-exam', kind: 'question' });
msg(0.2, 'commander', 'tool_call', `ask_agent({"agent":"logs","question":"Exactly how many charge-declined WARNs before exhaustion at ${EXH_TS}, and do declines keep appearing afterwards?"})`, { tool: 'ask_agent' });
msg(0.3, 'logs', 'question', `Commander asks: Exactly how many charge-declined WARNs before exhaustion at ${EXH_TS}, and do declines keep appearing afterwards?`);
lane(t + 0.5, 'status', { id: 'logs', status: 'thinking' });
msg(4.5, 'logs', 'answer', `Exactly ${N_DECL} declined-charge WARNs, ${FIRST_DECL_TS} to ${LAST_DECL_TS} — and the last one lands ONE SECOND before the first DB_POOL_TIMEOUT (${FIRST_ERR_TS}). After that: zero declines, ever. That's the leak self-limiting: once all 10 connections are gone, requests die at acquire() and never even reach the payment gateway. ${N_DECL} declines ↔ pool capacity 10. Declines stop exactly when timeouts start — causality, not coincidence.`);
lane(t + 0.2, 'status', { id: 'logs', status: 'done' });

at(1.5, 'edge', { from: 'commander', to: 'code', label: 'cross-exam', kind: 'question' });
msg(0.2, 'commander', 'tool_call', `ask_agent({"agent":"code","question":"Are there other unbalanced acquire/release paths at HEAD — the orders lookup, health checks, anything?"})`, { tool: 'ask_agent' });
msg(0.3, 'code', 'question', 'Commander asks: Are there other unbalanced acquire/release paths at HEAD — the orders lookup, health checks, anything?');
lane(t + 0.5, 'status', { id: 'code', status: 'thinking' });
msg(4.5, 'code', 'answer', `Audited every pool.acquire() at HEAD: handleGetOrder wraps its work in try/finally → always releases. /healthz and /debug/pool never touch the pool. The ONLY unbalanced path in the codebase is the declined-payment early return in handleCheckout, introduced by ${BUG}. Before that commit, the same branch sat inside a try/finally.`);
lane(t + 0.2, 'status', { id: 'code', status: 'done' });

at(1.5, 'edge', { from: 'commander', to: 'metrics', label: 'cross-exam', kind: 'question' });
msg(0.2, 'commander', 'tool_call', `ask_agent({"agent":"metrics","question":"Does each step in the pool_in_use staircase line up with a decline event in time?"})`, { tool: 'ask_agent' });
msg(0.3, 'metrics', 'question', 'Commander asks: Does each step in the pool_in_use staircase line up with a decline event in time?');
lane(t + 0.5, 'status', { id: 'metrics', status: 'thinking' });
msg(4.5, 'metrics', 'answer', `Yes within sampling resolution (5s). First decline ${FIRST_DECL_TS}; the staircase's first permanent step-up is the next sample. Steps accumulate through ${LAST_DECL_TS}, hitting the 10/10 plateau at ${EXH_TS} — the leaked-connection count and the decline count converge on the same number. Correlation holds in both directions: no steps without declines, no recovery ever.`);
lane(t + 0.2, 'status', { id: 'metrics', status: 'done' });

msg(3.5, 'commander', 'thought', `Chain is closed: ${N_DECL} gateway declines (normal!) × one leaked connection each (${BUG}) = pool exhausted at ${EXH_TS} → every request times out at 5000ms (the timeout ${RH} itself raised) → 100% checkout failure. The runbook even predicted the failure mode and warned against the timeout bump. Declaring.`);
msg(1, 'commander', 'tool_call', `declare_root_cause({"offending_commit":"${BUG}","confidence":0.96,…})`, { tool: 'declare_root_cause' });

// ---- verdict
at(1.5, 'phase', { name: '🧾 Verdict', detail: 'root cause + postmortem' });
at(0.5, 'verdict', {
  title: '🎯 ROOT CAUSE IDENTIFIED',
  body: `**Commit \`${BUG}\` (${BUG_AUTHOR}) — "refactor(checkout): flatten happy path, early-return on gateway declines" — removed the try/finally that released DB connections. Every declined card payment (a normal ~1% event) leaked one connection. ${N_DECL} declines exhausted the pool of 10 by ${EXH_TS}; all checkout traffic then died waiting 5000ms for connections that never came back.**

1. **Logs:** ${N_DECL} decline WARNs (${FIRST_DECL_TS}–${LAST_DECL_TS}) → ${N_ERR}× DB_POOL_TIMEOUT from ${FIRST_ERR_TS}
2. **Metrics:** pool_in_use staircases to 10/10 at ${EXH_TS}, p99 pins at exactly the 5000ms acquire timeout, traffic flat
3. **Code:** the 402 branch returns between acquire() and release(); only unbalanced path at HEAD
4. **Runbooks:** INC-2023-114 precedent; declines must never consume resources; "don't fix it with timeout bumps" (cf. \`${RH}\`)

**Fix:** restore try/finally (or release before the early return); immediate mitigation: rolling restart + revert to \`fad30f2\`.`,
  confidence: 0.96,
});
at(2, 'log', { text: 'Commander is writing the postmortem…' });
at(3, 'artifact', {
  id: 'postmortem',
  kind: 'postmortem',
  title: '📄 Postmortem — INC-2026-0610 (checkout-service SEV-1)',
  body: `## Summary
A checkout-handler refactor (\`${BUG}\`) removed the try/finally that guaranteed DB-connection release. Declined card payments — a normal business event — began leaking one pooled connection each. ${N_DECL} declines exhausted the 10-connection pool by ${EXH_TS}; checkout availability went to zero.

## Impact
- POST /checkout error rate ${Math.round(melted.err_rate * 100)}% from ${melted.ts.slice(11, 19)} until mitigation (${N_ERR} failed requests in the capture window)
- p50/p99 latency pinned at ~5000ms (pool acquire timeout)
- Order lookups degraded (shared pool)

## Timeline (UTC, 2026-06-10)
- 02:47 — version \`${HEAD}\` deployed (contains \`${BUG}\`, merged 06-08)
- 03:00:00 — capture window begins; service healthy (p99 ${healthy.p99_ms}ms)
- ${FIRST_DECL_TS} — first gateway decline; first connection leaked
- ${EXH_TS} — pool 10/10, waiting queue grows
- ${FIRST_ERR_TS} — first DB_POOL_TIMEOUT; error rate reaches ${Math.round(melted.err_rate * 100)}% within ~5s
- 03:02 — SEV-1 paged; war room convened

## Root cause
\`${BUG}\` (${BUG_AUTHOR}) flattened the checkout handler for readability; the payment-declined branch now returns 402 between \`pool.acquire()\` and \`pool.release()\`. The leak is invisible at 0% declines (tests, staging) and fatal at ~1% (production). \`${RH}\` raised the acquire timeout the same evening — masking the symptom in staging and worsening pile-up in production.

## Resolution
Restore release-in-finally around the checkout handler; rolling restart to reset pools.

## Follow-ups
- [ ] Lint rule / code-review checklist: every \`pool.acquire()\` pairs with \`release()\` in \`finally\`
- [ ] Alert on \`pool_in_use\` plateau at capacity (don't wait for error-rate)
- [ ] Load tests must include a realistic decline rate (this was invisible at 0%)
- [ ] Treat timeout bumps as a smell: require a linked root-cause before merging
- [ ] Backfill leak-detection: log a warning when a connection is held > 30s`,
  status: 'done',
  refs: [BUG, RH, HEAD],
});
at(1.5, 'status', { id: 'commander', status: 'done' });
at(0.3, 'done', { summary: `Root cause: ${BUG} · 4 specialists, 3 cross-exams, 1 causal chain · confidence 96%` });

// ------------------------------------------------------------------ write

events.sort((a, b) => a.t - b.t);
const out = path.join(DIR, 'fixtures', 'replay.jsonl');
fs.writeFileSync(out, events.map(e => JSON.stringify(e)).join('\n') + '\n');
console.log(`wrote ${events.length} events -> ${out} (duration ~${Math.round(events.at(-1).t)}s)`);
