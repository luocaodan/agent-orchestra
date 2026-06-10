#!/usr/bin/env node
// Record a demo video of a running dashboard via Chrome DevTools screencast.
// Zero npm deps (Node's built-in WebSocket); needs Chrome + ffmpeg on PATH.
//
//   node scripts/record.mjs http://127.0.0.1:7777 /tmp/demo.mp4 95000
//
// Captures frames for <durationMs>, then assembles an H.264 MP4 honoring the
// real frame timestamps. If the verdict overlay is present near the end, it
// clicks "Continue" and films the final dashboard for a closing shot.

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// --assemble mode: encode a previously captured frame directory
if (process.argv[2] === '--assemble') {
  const [dir, outFile] = process.argv.slice(3);
  assemble(dir, outFile);
  process.exit(0);
}

const [url, out = '/tmp/demo.mp4', durationMs = '95000'] = process.argv.slice(2);
if (!url) {
  console.error('usage: node scripts/record.mjs <url> [out.mp4] [durationMs]  |  --assemble <framesDir> <out.mp4>');
  process.exit(1);
}

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const workdir = fs.mkdtempSync('/tmp/record-');
const chrome = spawn(CHROME, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${workdir}/profile`,
  '--no-first-run',
  '--window-size=1680,1050',
  '--force-device-scale-factor=1',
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

const frames = []; // {file, ts}
let frameNo = 0;
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
    return;
  }
  if (m.method === 'Page.screencastFrame') {
    const file = path.join(workdir, `f${String(frameNo++).padStart(6, '0')}.png`);
    fs.writeFileSync(file, Buffer.from(m.params.data, 'base64'));
    // use arrival wall-clock time: CDP's metadata.timestamp is not reliable
    // across frames and warps the assembled timeline
    frames.push({ file, ts: Date.now() / 1000 });
    send('Page.screencastFrameAck', { sessionId: m.params.sessionId });
  }
};
await new Promise(r => (ws.onopen = r));
await send('Page.enable');
await send('Page.startScreencast', { format: 'png', everyNthFrame: 1, maxWidth: 1680, maxHeight: 1050 });
console.log(`recording ${url} for ${Number(durationMs) / 1000}s …`);

await new Promise(r => setTimeout(r, Number(durationMs)));

// closing shot: dismiss the verdict overlay if it's up, film 6 more seconds
const hasOverlay = await send('Runtime.evaluate', {
  expression: `(() => { const b = document.getElementById('verdict-continue'); if (b && b.offsetParent) { b.click(); return true; } return false; })()`,
  returnByValue: true,
});
if (hasOverlay.result?.value) {
  console.log('dismissed verdict overlay for the closing shot');
  await new Promise(r => setTimeout(r, 6000));
}

await send('Page.stopScreencast');
chrome.kill();
console.log(`captured ${frames.length} frames in ${workdir}`);

// write the concat list with real per-frame durations
let concat = '';
for (let i = 0; i < frames.length; i++) {
  const dur = i + 1 < frames.length ? frames[i + 1].ts - frames[i].ts : 0.5;
  concat += `file '${frames[i].file}'\nduration ${Math.max(dur, 0.01).toFixed(3)}\n`;
}
concat += `file '${frames.at(-1).file}'\n`;
fs.writeFileSync(path.join(workdir, 'frames.txt'), concat);

try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  console.log(`ffmpeg not available — frames kept; encode later with:\n  node scripts/record.mjs --assemble ${workdir} <out.mp4>`);
  process.exit(0);
}
assemble(workdir, out);
process.exit(0);

function assemble(dir, outFile) {
  execFileSync('ffmpeg', [
    '-y', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'frames.txt'),
    '-vf', 'fps=30,scale=1680:-2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20',
    outFile,
  ], { stdio: ['ignore', 'ignore', 'inherit'] });
  console.log(`✅ ${outFile} (${(fs.statSync(outFile).size / 1e6).toFixed(1)} MB)`);
  fs.rmSync(dir, { recursive: true, force: true });
}
