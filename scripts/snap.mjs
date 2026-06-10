#!/usr/bin/env node
// Screenshot a running dashboard via Chrome DevTools Protocol (zero deps —
// uses Node's built-in WebSocket client and a local Chrome).
//
//   node scripts/snap.mjs http://127.0.0.1:7777 /tmp/dash.png 8000

import { spawn } from 'node:child_process';
import fs from 'node:fs';

const [url, out = '/tmp/dash.png', waitMs = '8000'] = process.argv.slice(2);
if (!url) {
  console.error('usage: node scripts/snap.mjs <url> [out.png] [waitMs]');
  process.exit(1);
}

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const chrome = spawn(CHROME, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=/tmp/snap-profile-${process.pid}`,
  '--no-first-run',
  '--window-size=1680,1050',
  'about:blank',
]);

const devtoolsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  chrome.stderr.on('data', d => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) resolve(m[1]);
  });
  setTimeout(() => reject(new Error('chrome did not start')), 15000);
});
const port = new URL(devtoolsUrl.replace('ws', 'http')).port;

// open a tab at the target url
const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise(r => {
    const mid = ++id;
    pending.set(mid, r);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
  }
};
await new Promise(r => (ws.onopen = r));

await new Promise(r => setTimeout(r, Number(waitMs))); // let SSE events render

const preEval = process.argv[5];
if (preEval) {
  await send('Runtime.evaluate', { expression: preEval });
  await new Promise(r => setTimeout(r, 1200));
}

const summary = await send('Runtime.evaluate', {
  expression: `JSON.stringify({
    title: document.title,
    bodyChars: document.body.innerHTML.length,
    agents: document.querySelectorAll('[data-agent], .agent-node, .node, .chip').length,
    text: document.body.innerText.slice(0, 600),
  })`,
  returnByValue: true,
});
console.log('PAGE:', summary.result.value);

const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log(`screenshot -> ${out} (${fs.statSync(out).size} bytes)`);

chrome.kill();
process.exit(0);
