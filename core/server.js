// Zero-dependency dashboard server: static files + Server-Sent Events.
//
//   GET /        -> dashboard/index.html
//   GET /events  -> SSE stream; full backlog first, then live events

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DASHBOARD_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dashboard');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export function start(bus, port = 7777) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/events') return sse(bus, req, res);
    serveStatic(url.pathname, res);
  });
  server.listen(port, '127.0.0.1');
  return server;
}

function serveStatic(pathname, res) {
  if (pathname === '/') pathname = '/index.html';
  const fpath = path.normalize(path.join(DASHBOARD_DIR, pathname));
  if (!fpath.startsWith(DASHBOARD_DIR) || !fs.existsSync(fpath) || !fs.statSync(fpath).isFile()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fpath)] ?? 'application/octet-stream' });
  fs.createReadStream(fpath).pipe(res);
}

function sse(bus, req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = ev => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  for (const ev of bus.backlog) send(ev);
  const unsub = bus.subscribe(send);
  const ka = setInterval(() => res.write(': keepalive\n\n'), 15000);
  req.on('close', () => {
    unsub();
    clearInterval(ka);
  });
}
