// Event bus: the single source of truth for everything the orchestrator does.
//
// Every event is a plain object with a `type` field. The bus fans events out
// to subscribers (the SSE server), keeps an in-memory backlog (so a browser
// that connects late still sees the whole run), and records to JSONL so any
// live run can be replayed verbatim.
//
// Event types — the contract shared by engine, demos and dashboard:
//   run_meta {title, subtitle, mode, accent}
//   phase    {name, detail}
//   agent    {id, name, role, emoji, group}          — register an agent node
//   status   {id, status, detail}                    — idle|thinking|tool|waiting|done|error
//   msg      {id, kind, text, meta}                  — thought|tool_call|tool_result|finding|question|answer|draft
//   edge     {from, to, label, kind}                 — flow|question|evidence
//   artifact {id, kind, title, body, status, refs}   — evidence|claim|verdict|article|postmortem
//   verdict  {title, body, confidence}
//   log      {text}                                  — narrator line
//   done     {summary}

import fs from 'node:fs';
import readline from 'node:readline';

export class Bus {
  constructor(recordPath = null) {
    this.subs = new Set();
    this.backlog = [];
    this.t0 = Date.now();
    this.rec = recordPath ? fs.createWriteStream(recordPath) : null;
  }

  emit(type, fields = {}) {
    const ev = { type, t: Math.round((Date.now() - this.t0)) / 1000, ...fields };
    this.backlog.push(ev);
    if (this.rec) this.rec.write(JSON.stringify(ev) + '\n');
    for (const fn of this.subs) fn(ev);
    return ev;
  }

  subscribe(fn) {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  close() {
    if (this.rec) this.rec.end();
  }
}

// Stream a recorded run through the bus, honoring original timing.
// Caps dead air so the demo keeps moving.
export async function replay(bus, fixturePath, speed = 1) {
  const rl = readline.createInterface({ input: fs.createReadStream(fixturePath) });
  const events = [];
  for await (const line of rl) {
    if (line.trim()) events.push(JSON.parse(line));
  }
  let prev = 0;
  for (const ev of events) {
    const t = ev.t ?? prev;
    const delay = Math.min(Math.max(0, (t - prev) / speed), 6 / speed);
    prev = t;
    if (delay > 0) await new Promise(r => setTimeout(r, delay * 1000));
    const { type, t: _t, ...fields } = ev;
    bus.emit(type, fields);
  }
}
