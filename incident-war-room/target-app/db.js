// Simple bounded connection pool over a simulated Postgres.
// Semantics mirror node-postgres: every acquire() MUST be paired with a
// release(), or the pool drains and acquire() starts timing out.

import { log } from './logger.js';

const POOL_SIZE = 10;
const ACQUIRE_TIMEOUT_MS = 5000;

class Connection {
  constructor(id) {
    this.id = id;
  }

  // Simulated query latency: 8-25ms, occasionally slower.
  async query(sql) {
    const base = 8 + Math.random() * 17;
    const slow = Math.random() < 0.02 ? 60 : 0;
    await sleep(base + slow);
    return { rows: [], sql };
  }
}

export class PoolTimeoutError extends Error {}

class ConnectionPool {
  constructor(size = POOL_SIZE) {
    this.size = size;
    this.free = [];
    this.created = 0;
    this.inUse = new Set();
    this.waiting = [];
  }

  stats() {
    return { size: this.size, in_use: this.inUse.size, free: this.free.length, waiting: this.waiting.length };
  }

  async acquire() {
    if (this.free.length > 0) {
      const conn = this.free.pop();
      this.inUse.add(conn);
      return conn;
    }
    if (this.created < this.size) {
      const conn = new Connection(++this.created);
      this.inUse.add(conn);
      return conn;
    }
    // Pool exhausted: wait for a release, up to ACQUIRE_TIMEOUT_MS.
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: conn => {
          clearTimeout(timer);
          this.inUse.add(conn);
          resolve(conn);
        },
      };
      const timer = setTimeout(() => {
        const i = this.waiting.indexOf(waiter);
        if (i >= 0) this.waiting.splice(i, 1);
        const s = this.stats();
        reject(
          new PoolTimeoutError(
            `timed out acquiring connection after ${ACQUIRE_TIMEOUT_MS}ms (pool size=${s.size} in_use=${s.in_use} waiting=${s.waiting})`
          )
        );
      }, ACQUIRE_TIMEOUT_MS);
      this.waiting.push(waiter);
    });
  }

  release(conn) {
    if (!this.inUse.delete(conn)) return; // double-release guard
    const waiter = this.waiting.shift();
    if (waiter) waiter.resolve(conn);
    else this.free.push(conn);
  }
}

export const pool = new ConnectionPool();

// Periodic pool telemetry — shows up in app.log every 15s.
export function startPoolStatsLogger(intervalMs = 15000) {
  const timer = setInterval(() => {
    const s = pool.stats();
    log('INFO', 'db', `pool stats in_use=${s.in_use} free=${s.free} waiting=${s.waiting}`);
  }, intervalMs);
  timer.unref();
  return timer;
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
