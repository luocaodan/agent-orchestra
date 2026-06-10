#!/usr/bin/env node
// Headless smoke test: replays a fixture through the real dashboard app.js
// against a stub DOM. Catches reference errors, bad event handling, renderer
// crashes — everything except pixels.
//
//   node scripts/smoke.mjs incident-war-room/fixtures/replay.jsonl

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = process.argv[2];
if (!fixture) {
  console.error('usage: node scripts/smoke.mjs <fixture.jsonl>');
  process.exit(1);
}

// ------------------------------------------------------------ DOM stub

let errors = 0;
const benign = () => stubEl();

function stubEl(tag = 'div') {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    childNodes: [],
    attributes: {},
    dataset: {},
    style: new Proxy({ setProperty: () => {}, removeProperty: () => {} }, { get: (t, p) => t[p] ?? '', set: () => true }),
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 50,
    offsetWidth: 100,
    offsetHeight: 50,
    textContent: '',
    innerHTML: '',
    value: '',
    hidden: false,
    parentNode: null,
    appendChild(c) { this.children.push(c); this.childNodes.push(c); if (c && typeof c === 'object') c.parentNode = this; return c; },
    insertBefore(c) { return this.appendChild(c); },
    removeChild(c) { this.children = this.children.filter(x => x !== c); return c; },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    removeAttribute(k) { delete this.attributes[k]; },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => stubEl(),
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    scrollIntoView: () => {},
    focus: () => {},
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 50, top: 0, left: 0, right: 100, bottom: 50 }),
    // SVG geometry
    getTotalLength: () => 100,
    getPointAtLength: l => ({ x: l, y: l }),
    getComputedTextLength: () => 60,
  };
  return new Proxy(el, {
    get(t, p) {
      if (p in t) return t[p];
      if (p === Symbol.iterator) return undefined;
      return benign; // unknown method -> harmless callable
    },
    set(t, p, v) { t[p] = v; return true; },
  });
}

const byId = new Map();
globalThis.document = {
  title: '',
  documentElement: stubEl('html'),
  body: stubEl('body'),
  getElementById: id => { if (!byId.has(id)) byId.set(id, stubEl()); return byId.get(id); },
  createElement: t => stubEl(t),
  createElementNS: (_ns, t) => stubEl(t),
  querySelector: () => stubEl(),
  querySelectorAll: () => [],
  addEventListener: () => {},
};
globalThis.window = {
  addEventListener: () => {},
  location: { href: 'http://127.0.0.1/', search: '' },
  matchMedia: () => ({ matches: false, addEventListener: () => {} }),
};

let rafQ = [];
let now = 0;
globalThis.requestAnimationFrame = cb => { rafQ.push(cb); return rafQ.length; };
globalThis.cancelAnimationFrame = () => {};
globalThis.performance = { now: () => now };

function pumpFrames(n = 2000) {
  for (let i = 0; i < n && rafQ.length; i++) {
    const q = rafQ;
    rafQ = [];
    now += 16;
    for (const cb of q) {
      try { cb(now); } catch (e) { errors++; console.error('rAF error:', e.message); }
    }
  }
}

const sources = [];
globalThis.EventSource = class {
  constructor(url) { this.url = url; sources.push(this); }
  close() {}
};

// ------------------------------------------------------------ run

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
await import(path.join(ROOT, 'dashboard', 'app.js'));
if (!sources.length) {
  console.error('FAIL: app.js never opened an EventSource');
  process.exit(1);
}
const es = sources[0];
es.onopen?.();

const lines = fs.readFileSync(path.resolve(fixture), 'utf8').split('\n').filter(Boolean);
let fed = 0;
const counts = {};
for (const line of lines) {
  const ev = JSON.parse(line); // validates fixture JSON too
  counts[ev.type] = (counts[ev.type] ?? 0) + 1;
  try {
    es.onmessage?.({ data: line });
    fed++;
  } catch (e) {
    errors++;
    console.error(`event #${fed} (${ev.type}) threw: ${e.message}`);
  }
  if (fed % 10 === 0) pumpFrames(200);
}
pumpFrames(5000);

console.log(`fed ${fed}/${lines.length} events:`, JSON.stringify(counts));
if (errors) {
  console.error(`FAIL: ${errors} runtime error(s)`);
  process.exit(1);
}
console.log('PASS: no runtime errors');
