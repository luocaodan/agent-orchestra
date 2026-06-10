// shoply checkout-service
// Routes: POST /checkout, GET /orders/:id, GET /healthz, GET /debug/pool

import http from 'node:http';
import { pool, startPoolStatsLogger } from './db.js';
import { chargeCard } from './payments.js';
import { reserveStock } from './inventory.js';
import { log } from './logger.js';

const COUPONS = { SAVE10: 0.1, VIP20: 0.2 };
let requestCounter = 0;
let orderCounter = 1000;

function nextRequestId() {
  return `req-${String(++requestCounter).padStart(6, '0')}`;
}

function applyCoupon(code, totalCents) {
  const discount = COUPONS[code] ?? 0;
  return { totalCents: Math.round(totalCents * (1 - discount)), applied: discount > 0 };
}

function respond(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(payload);
}

async function handleCheckout(req, res, body) {
  const requestId = nextRequestId();
  const started = Date.now();
  const { cart_id: cartId, card, items = [], amount } = body;
  const amountCents = Math.round(Number(amount) * 100);

  let conn;
  try {
    conn = await pool.acquire();
  } catch (err) {
    log('ERROR', 'checkout', `DB_POOL_TIMEOUT request_id=${requestId} err="${err.message}"`);
    return respond(res, 500, { error: 'internal', request_id: requestId });
  }

  await conn.query(`SELECT id, total_cents FROM carts WHERE id = $1 /* ${cartId} */`);
  const coupon = applyCoupon(body.coupon, amountCents);

  const charge = await chargeCard(card, coupon.totalCents);
  if (!charge.ok) {
    log('WARN', 'payments', `charge declined request_id=${requestId} card=****${String(card).slice(-4)} code=${charge.code}`);
    return respond(res, 402, { error: 'payment_declined', request_id: requestId });
  }

  await conn.query(`INSERT INTO orders (cart_id, charge_id, total_cents) VALUES ($1, $2, $3)`);
  await reserveStock(items);
  pool.release(conn);

  const orderId = `ord-${++orderCounter}`;
  log(
    'INFO',
    'checkout',
    `order created request_id=${requestId} order=${orderId} cart=${cartId} amount=${(coupon.totalCents / 100).toFixed(2)} latency_ms=${Date.now() - started}`
  );
  return respond(res, 200, { order_id: orderId, request_id: requestId });
}

async function handleGetOrder(req, res, orderId) {
  let conn;
  try {
    conn = await pool.acquire();
  } catch (err) {
    log('ERROR', 'orders', `DB_POOL_TIMEOUT err="${err.message}"`);
    return respond(res, 500, { error: 'internal' });
  }
  try {
    await conn.query(`SELECT * FROM orders WHERE id = $1 /* ${orderId} */`);
    return respond(res, 200, { order_id: orderId, status: 'confirmed' });
  } finally {
    pool.release(conn);
  }
}

export function createApp() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'GET' && url.pathname === '/healthz') return respond(res, 200, { ok: true });
      if (req.method === 'GET' && url.pathname === '/debug/pool') return respond(res, 200, pool.stats());
      if (req.method === 'GET' && url.pathname.startsWith('/orders/')) {
        return await handleGetOrder(req, res, url.pathname.split('/')[2]);
      }
      if (req.method === 'POST' && url.pathname === '/checkout') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        return await handleCheckout(req, res, JSON.parse(raw || '{}'));
      }
      return respond(res, 404, { error: 'not_found' });
    } catch (err) {
      log('ERROR', 'http', `unhandled error path=${url.pathname} err="${err.message}"`);
      return respond(res, 500, { error: 'internal' });
    }
  });
}

export function boot(port = 8631) {
  const app = createApp();
  app.listen(port, '127.0.0.1', () => {
    log(
      'INFO',
      'boot',
      `checkout-service started version=${process.env.APP_VERSION ?? 'dev'} pool_size=${pool.stats().size} port=${port}`
    );
    startPoolStatsLogger();
  });
  return app;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  boot(Number(process.env.PORT ?? 8631));
}
