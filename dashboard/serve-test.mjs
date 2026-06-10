// Zero-dep test server: serves the dashboard + replays test-fixture.jsonl over SSE.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const PORT = 7788;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.jsonl': 'application/x-ndjson' };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const lines = (await readFile(join(dir, 'test-fixture.jsonl'), 'utf8'))
      .split('\n').map((l) => l.trim()).filter(Boolean);
    let i = 0;
    const timer = setInterval(() => {
      if (i >= lines.length) { clearInterval(timer); return; }
      res.write(`data: ${lines[i++]}\n\n`);
    }, 150);
    req.on('close', () => clearInterval(timer));
    return;
  }
  const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (name.includes('..') || name.includes('/')) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(join(dir, name));
    const ext = name.slice(name.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
});

server.listen(PORT, () => console.log(`dashboard test server → http://localhost:${PORT}`));
