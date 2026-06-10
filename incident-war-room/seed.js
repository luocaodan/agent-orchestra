// Seeds the incident: builds the checkout-service git history (12 commits,
// fixed authors/dates => deterministic SHAs) and then captures a REAL
// incident by load-testing the actual buggy HEAD: real logs, real metrics.
//
//   node incident-war-room/seed.js          # full seed (history + ~3.5min capture)
//   node incident-war-room/seed.js --history-only
//
// The nested history lives in target-app/_git (not .git) so the demo repo
// stays a single plain git repo; all tools address it with --git-dir.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'target-app');
const GIT_DIR = path.join(TA, '_git');

// ---------------------------------------------------------------- helpers

function read(p) {
  return fs.readFileSync(path.join(TA, p), 'utf8');
}

function assertReplace(content, from, to, label) {
  if (!content.includes(from)) throw new Error(`assertReplace failed: ${label}`);
  return content.split(from).join(to);
}

function git(args, extraEnv = {}) {
  return execFileSync('git', args, {
    cwd: TA,
    env: { ...process.env, GIT_DIR, GIT_WORK_TREE: TA, ...extraEnv },
    encoding: 'utf8',
  });
}

// ------------------------------------------------- final state (from disk)

const FINAL = {
  server: read('server.js'),
  db: read('db.js'),
  logger: read('logger.js'),
  payments: read('payments.js'),
  inventory: read('inventory.js'),
  pkg: read('package.json'),
  gitignore: read('.gitignore'),
  readme: read('README.md'),
  loadgen: read('tools/loadgen.js'),
  deploy: read('ops/deploy.yaml'),
  logrotate: read('ops/logrotate.conf'),
  rb_pool: read('runbooks/db-connection-pool.md'),
  rb_pay: read('runbooks/payment-gateway.md'),
  rb_roll: read('runbooks/rollback.md'),
  rb_oncall: read('runbooks/oncall-cheatsheet.md'),
};

// -------------------------------------------- historical versions (derived)

// The checkout handler BEFORE the buggy refactor: try/finally guarantees the
// connection is always released, including on the payment-declined path.
const FINAL_CHECKOUT = [
  'async function handleCheckout(req, res, body) {',
  '  const requestId = nextRequestId();',
  '  const started = Date.now();',
  '  const { cart_id: cartId, card, items = [], amount } = body;',
  '  const amountCents = Math.round(Number(amount) * 100);',
  '',
  '  let conn;',
  '  try {',
  '    conn = await pool.acquire();',
  '  } catch (err) {',
  '    log(\'ERROR\', \'checkout\', `DB_POOL_TIMEOUT request_id=${requestId} err="${err.message}"`);',
  '    return respond(res, 500, { error: \'internal\', request_id: requestId });',
  '  }',
  '',
  '  await conn.query(`SELECT id, total_cents FROM carts WHERE id = $1 /* ${cartId} */`);',
  '  const coupon = applyCoupon(body.coupon, amountCents);',
  '',
  '  const charge = await chargeCard(card, coupon.totalCents);',
  '  if (!charge.ok) {',
  '    log(\'WARN\', \'payments\', `charge declined request_id=${requestId} card=****${String(card).slice(-4)} code=${charge.code}`);',
  '    return respond(res, 402, { error: \'payment_declined\', request_id: requestId });',
  '  }',
  '',
  '  await conn.query(`INSERT INTO orders (cart_id, charge_id, total_cents) VALUES ($1, $2, $3)`);',
  '  await reserveStock(items);',
  '  pool.release(conn);',
  '',
  '  const orderId = `ord-${++orderCounter}`;',
  '  log(',
  '    \'INFO\',',
  '    \'checkout\',',
  '    `order created request_id=${requestId} order=${orderId} cart=${cartId} amount=${(coupon.totalCents / 100).toFixed(2)} latency_ms=${Date.now() - started}`',
  '  );',
  '  return respond(res, 200, { order_id: orderId, request_id: requestId });',
  '}',
].join('\n');

const PREBUG_CHECKOUT = [
  'async function handleCheckout(req, res, body) {',
  '  const requestId = nextRequestId();',
  '  const started = Date.now();',
  '  const { cart_id: cartId, card, items = [], amount } = body;',
  '  const amountCents = Math.round(Number(amount) * 100);',
  '',
  '  let conn;',
  '  try {',
  '    conn = await pool.acquire();',
  '  } catch (err) {',
  '    log(\'ERROR\', \'checkout\', `DB_POOL_TIMEOUT request_id=${requestId} err="${err.message}"`);',
  '    return respond(res, 500, { error: \'internal\', request_id: requestId });',
  '  }',
  '',
  '  try {',
  '    await conn.query(`SELECT id, total_cents FROM carts WHERE id = $1 /* ${cartId} */`);',
  '    const coupon = applyCoupon(body.coupon, amountCents);',
  '',
  '    const charge = await chargeCard(card, coupon.totalCents);',
  '    if (!charge.ok) {',
  '      log(\'WARN\', \'payments\', `payment declined request_id=${requestId} code=${charge.code}`);',
  '      return respond(res, 402, { error: \'payment_declined\', request_id: requestId });',
  '    }',
  '',
  '    await conn.query(`INSERT INTO orders (cart_id, charge_id, total_cents) VALUES ($1, $2, $3)`);',
  '    await reserveStock(items);',
  '',
  '    const orderId = `ord-${++orderCounter}`;',
  '    log(',
  '      \'INFO\',',
  '      \'checkout\',',
  '      `order created request_id=${requestId} order=${orderId} cart=${cartId} amount=${(coupon.totalCents / 100).toFixed(2)} latency_ms=${Date.now() - started}`',
  '    );',
  '    return respond(res, 200, { order_id: orderId, request_id: requestId });',
  '  } finally {',
  '    pool.release(conn);',
  '  }',
  '}',
].join('\n');

// v11 == final. v9 (the refactor as shipped) carried a typo, fixed in c11.
const server_v9 = assertReplace(FINAL.server, 'charge declined', 'charge delined', 'v9 typo');
// v8: pre-bug — same file, handler still wrapped in try/finally.
const server_v8 = assertReplace(FINAL.server, FINAL_CHECKOUT, PREBUG_CHECKOUT, 'v8 handler swap');
// v6: pre-coupon.
let server_v6 = assertReplace(server_v8, 'const COUPONS = { SAVE10: 0.1, VIP20: 0.2 };\n', '', 'v6 coupons const');
server_v6 = assertReplace(
  server_v6,
  'function applyCoupon(code, totalCents) {\n  const discount = COUPONS[code] ?? 0;\n  return { totalCents: Math.round(totalCents * (1 - discount)), applied: discount > 0 };\n}\n\n',
  '',
  'v6 applyCoupon fn'
);
server_v6 = assertReplace(server_v6, '    const coupon = applyCoupon(body.coupon, amountCents);\n\n', '', 'v6 coupon call');
server_v6 = assertReplace(server_v6, 'chargeCard(card, coupon.totalCents)', 'chargeCard(card, amountCents)', 'v6 charge arg');
server_v6 = assertReplace(server_v6, 'amount=${(coupon.totalCents / 100).toFixed(2)}', 'amount=${(amountCents / 100).toFixed(2)}', 'v6 amount log');
// v1: pre /debug/pool + pre stats logger.
let server_v1 = assertReplace(
  server_v6,
  "      if (req.method === 'GET' && url.pathname === '/debug/pool') return respond(res, 200, pool.stats());\n",
  '',
  'v1 debug route'
);
server_v1 = assertReplace(server_v1, "import { pool, startPoolStatsLogger } from './db.js';", "import { pool } from './db.js';", 'v1 import');
server_v1 = assertReplace(server_v1, '    startPoolStatsLogger();\n', '', 'v1 stats call');

const db_v6 = assertReplace(FINAL.db, 'const ACQUIRE_TIMEOUT_MS = 5000;', 'const ACQUIRE_TIMEOUT_MS = 3000;', 'db v6 timeout');
const db_v1 = assertReplace(
  db_v6,
  "// Periodic pool telemetry — shows up in app.log every 15s.\nexport function startPoolStatsLogger(intervalMs = 15000) {\n  const timer = setInterval(() => {\n    const s = pool.stats();\n    log('INFO', 'db', `pool stats in_use=${s.in_use} free=${s.free} waiting=${s.waiting}`);\n  }, intervalMs);\n  timer.unref();\n  return timer;\n}\n\n",
  '',
  'db v1 stats logger'
);

const payments_v1 = assertReplace(
  FINAL.payments,
  '//\n// Decline semantics: the gateway declining a card (code=card_declined) is a\n// NORMAL business event, not an error. Expected baseline is ~1-2% of charge\n// attempts. Declines must never page oncall — see runbooks/payment-gateway.md.\n//\n// Test cards ending in 0002 are always declined. Latency 40-90ms.',
  '// Test cards ending in 0002 are always declined. Latency 40-90ms.',
  'payments v1 comment'
);

let readme_v2 = assertReplace(FINAL.readme, '\n![deploy](https://img.shields.io/badge/deploy-main-blue)\n', '', 'readme badge');
readme_v2 = assertReplace(
  readme_v2,
  '\n## Incident contact\n\nOncall: #checkout-oncall · Deploys: #deploys · Runbooks: `runbooks/`\n',
  '',
  'readme contact'
);

const pkg_v1 = assertReplace(FINAL.pkg, '"version": "0.4.2"', '"version": "0.1.0"', 'pkg v1');
const pkg_v6 = assertReplace(FINAL.pkg, '"version": "0.4.2"', '"version": "0.3.0"', 'pkg v6');
const pkg_v8 = assertReplace(FINAL.pkg, '"version": "0.4.2"', '"version": "0.4.0"', 'pkg v8');
const pkg_v9 = assertReplace(FINAL.pkg, '"version": "0.4.2"', '"version": "0.4.1"', 'pkg v9');

// ------------------------------------------------------------ commit plan

const ALICE = ['Alice Tan', 'alice.tan@shoply.dev'];
const RAJ = ['Raj Krishnan', 'raj.k@shoply.dev'];
const MEI = ['Mei Lim', 'mei.lim@shoply.dev'];
const SAM = ['Sam Walker', 'sam.w@shoply.dev'];

const PLAN = [
  {
    date: '2026-05-18T10:12:00+08:00',
    author: ALICE,
    msg: 'init: checkout-service (checkout, orders, payments, inventory)',
    files: {
      'server.js': server_v1,
      'db.js': db_v1,
      'logger.js': FINAL.logger,
      'payments.js': payments_v1,
      'inventory.js': FINAL.inventory,
      'package.json': pkg_v1,
      '.gitignore': FINAL.gitignore,
    },
  },
  { date: '2026-05-20T15:41:00+08:00', author: RAJ, msg: 'docs: service README + local dev notes', files: { 'README.md': readme_v2 } },
  { date: '2026-05-22T11:08:00+08:00', author: MEI, msg: 'chore: add load-testing tool (tools/loadgen.js)', files: { 'tools/loadgen.js': FINAL.loadgen } },
  { date: '2026-05-26T17:55:00+08:00', author: RAJ, msg: 'docs(payments): document gateway decline semantics', files: { 'payments.js': FINAL.payments } },
  {
    date: '2026-05-28T09:30:00+08:00',
    author: MEI,
    msg: 'ops: deploy manifest + log rotation config',
    files: { 'ops/deploy.yaml': FINAL.deploy, 'ops/logrotate.conf': FINAL.logrotate },
  },
  {
    date: '2026-06-02T13:22:00+08:00',
    author: MEI,
    msg: 'feat: /debug/pool endpoint + periodic pool stats logging',
    files: { 'server.js': server_v6, 'db.js': db_v6, 'package.json': pkg_v6 },
  },
  {
    date: '2026-06-03T10:05:00+08:00',
    author: MEI,
    msg: 'docs: oncall runbooks',
    files: {
      'runbooks/db-connection-pool.md': FINAL.rb_pool,
      'runbooks/payment-gateway.md': FINAL.rb_pay,
      'runbooks/rollback.md': FINAL.rb_roll,
      'runbooks/oncall-cheatsheet.md': FINAL.rb_oncall,
    },
  },
  {
    date: '2026-06-05T16:48:00+08:00',
    author: ALICE,
    msg: 'feat(checkout): coupon support (SAVE10, VIP20)',
    files: { 'server.js': server_v8, 'package.json': pkg_v8 },
  },
  {
    date: '2026-06-08T14:37:00+08:00',
    author: SAM,
    msg: 'refactor(checkout): flatten happy path, early-return on gateway declines (#412)',
    files: { 'server.js': server_v9, 'package.json': pkg_v9 },
  },
  { date: '2026-06-08T18:05:00+08:00', author: SAM, msg: 'fix(db): bump pool acquire timeout 3000ms -> 5000ms', files: { 'db.js': FINAL.db } },
  { date: '2026-06-09T09:40:00+08:00', author: ALICE, msg: 'fix: typo in decline log message', files: { 'server.js': FINAL.server, 'package.json': FINAL.pkg } },
  { date: '2026-06-09T15:20:00+08:00', author: MEI, msg: 'docs: README deploy badge + incident contact', files: { 'README.md': FINAL.readme } },
];

// ------------------------------------------------------------------- main

function buildHistory() {
  fs.rmSync(GIT_DIR, { recursive: true, force: true });
  fs.rmSync(path.join(TA, 'logs'), { recursive: true, force: true });
  fs.rmSync(path.join(TA, 'metrics.json'), { force: true });

  git(['init', '-q']);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main']);

  for (const c of PLAN) {
    for (const [rel, content] of Object.entries(c.files)) {
      const abs = path.join(TA, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    git(['add', '--', ...Object.keys(c.files)]);
    git(['commit', '-q', '-m', c.msg], {
      GIT_AUTHOR_NAME: c.author[0],
      GIT_AUTHOR_EMAIL: c.author[1],
      GIT_AUTHOR_DATE: c.date,
      GIT_COMMITTER_NAME: c.author[0],
      GIT_COMMITTER_EMAIL: c.author[1],
      GIT_COMMITTER_DATE: c.date,
    });
  }

  const dirty = git(['status', '--porcelain'])
    .split('\n')
    .filter(l => l.trim() && !l.includes('_git/'))
    .join('\n');
  if (dirty) throw new Error(`working tree does not match final state after seeding:\n${dirty}`);

  console.log('--- checkout-service history ---');
  console.log(git(['log', '--pretty=%h %ad %an  %s', '--date=format:%m-%d %H:%M']));
  return git(['rev-parse', '--short', 'HEAD']).trim();
}

function capture(version) {
  console.log(`--- capturing incident (load-testing HEAD=${version}, ~3.5 min) ---`);
  const r = spawnSync('node', [path.join(TA, 'tools', 'loadgen.js')], {
    stdio: 'inherit',
    env: { ...process.env, APP_VERSION: version },
  });
  if (r.status !== 0) throw new Error('loadgen failed');
}

const version = buildHistory();
if (!process.argv.includes('--history-only')) {
  capture(version);
  console.log('--- seed complete: target-app/logs/app.log + target-app/metrics.json ---');
}
