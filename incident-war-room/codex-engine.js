// Codex-powered live engine: the war room orchestrated over OpenAI Codex.
//
// Each specialist is a `codex exec --json` run inside Codex's read-only
// sandbox, working directly in target-app/ — the agents grep the real log and
// run real git commands with Codex's own shell tooling. Cross-examination
// resumes the specialist's Codex thread (`codex exec resume <thread_id>`).
// The commander's verdict comes back as structured output (--output-schema).
//
// Requires: `npm i -g @openai/codex` + `codex login`. Zero npm deps here —
// we orchestrate the CLI directly and map its JSONL events onto the bus.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const TA = path.join(DIR, 'target-app');
const VIEW_CAP = 700;

const truncate = (s, n = VIEW_CAP) =>
  s.length > n ? s.slice(0, n) + `\n… [truncated, ${s.length} chars total]` : s;

// ---------------------------------------------------------------- codex exec

function runCodex({ bus, id, prompt, resumeThread, outputSchema, model }) {
  return new Promise((resolve, reject) => {
    const args = ['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '-C', TA];
    if (model) args.push('-m', model);
    let schemaFile;
    if (outputSchema) {
      schemaFile = path.join(os.tmpdir(), `codex-schema-${process.pid}-${id}-${Date.now()}.json`);
      fs.writeFileSync(schemaFile, JSON.stringify(outputSchema));
      args.push('--output-schema', schemaFile);
    }
    if (resumeThread) args.push('resume', resumeThread); // options must precede the subcommand
    args.push('-'); // prompt via stdin

    const child = spawn('codex', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.write(prompt);
    child.stdin.end();

    const state = { threadId: resumeThread ?? null, lastMessage: '', commands: 0 };
    let buf = '';
    child.stdout.on('data', chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) handleEvent(bus, id, state, line);
      }
    });
    let stderr = '';
    child.stderr.on('data', d => (stderr += d));
    child.on('error', reject);
    child.on('close', code => {
      if (schemaFile) fs.rmSync(schemaFile, { force: true });
      if (code !== 0 && !state.lastMessage) {
        return reject(new Error(`codex exec exited ${code}: ${stderr.slice(0, 300)}`));
      }
      resolve(state);
    });
  });
}

// Map codex --json events onto bus events. Tolerant by design: the schema has
// evolved across CLI versions, so we duck-type and fall back gracefully.
function handleEvent(bus, id, state, line) {
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  const type = ev.type ?? '';
  const item = ev.item ?? ev;
  const itemType = item.item_type ?? item.type ?? '';

  if (type === 'thread.started') {
    state.threadId = ev.thread_id;
    return;
  }
  if (type === 'turn.started') {
    bus.emit('status', { id, status: 'thinking', detail: 'codex turn' });
    return;
  }
  if (type === 'error' || type === 'turn.failed') {
    const msg = ev.message ?? ev.error?.message ?? 'unknown error';
    bus.emit('msg', { id, kind: 'tool_result', text: `⚠ ${truncate(String(msg), 200)}`, meta: { tool: 'codex' } });
    return;
  }

  // item.* events
  if (!type.startsWith('item.')) return;
  const text = item.text ?? item.message ?? item.summary ?? '';

  if (itemType.includes('command')) {
    const cmd = item.command ?? item.cmd ?? '';
    if (type === 'item.started') {
      bus.emit('status', { id, status: 'tool', detail: String(cmd).slice(0, 24) });
      bus.emit('msg', { id, kind: 'tool_call', text: `$ ${truncate(String(cmd), 220)}`, meta: { tool: 'shell' } });
    } else if (type === 'item.completed') {
      state.commands++;
      const out = item.aggregated_output ?? item.output ?? '';
      bus.emit('msg', { id, kind: 'tool_result', text: truncate(String(out)) || '(no output)', meta: { tool: 'shell' } });
      bus.emit('status', { id, status: 'thinking' });
    }
    return;
  }
  if (itemType.includes('reasoning')) {
    if (type === 'item.completed' && text) {
      bus.emit('msg', { id, kind: 'thought', text: truncate(String(text), 500) });
    }
    return;
  }
  if (itemType.includes('agent_message') || itemType.includes('assistant')) {
    if (type === 'item.completed' && text) {
      state.lastMessage = String(text);
      bus.emit('msg', { id, kind: 'thought', text: truncate(String(text), 600) });
    }
    return;
  }
  // anything else (todo_list, file_change, web_search, mcp …): show, don't crash
  if (type === 'item.completed' && text) {
    bus.emit('msg', { id, kind: 'tool_result', text: truncate(String(text), 300), meta: { tool: itemType || 'codex' } });
  }
}

// ------------------------------------------------------------------- the run

const SPECIALISTS = [
  {
    id: 'logs',
    name: 'Log Analyst',
    role: 'reads the tea leaves in app.log',
    emoji: '🔍',
    task: `You are the Log Analyst in a SEV-1 war room. Investigate logs/app.log with shell commands (grep/awk/sort — the file is ~2300 lines). Find: when errors started, the exact error text, per-minute level counts, anything that climbs or correlates (check the periodic "pool stats" lines and the "charge declined" WARNs). End with "FINDING:" then 4-8 sentences with exact numbers, timestamps and verbatim log lines, plus what you can rule out.`,
  },
  {
    id: 'code',
    name: 'Code Detective',
    role: 'hunts the diff that did it',
    emoji: '🕵️',
    task: `You are the Code Detective in a SEV-1 war room. The service git history lives in the _git directory: use \`git --git-dir _git log/show\`. The service was just deployed from HEAD. Find recent commits that could cause 100% checkout errors with ~5s latency under load; inspect the suspicious diffs and the current code. End with "FINDING:" naming commits by sha+author, quoting the suspicious code, explaining the mechanism, ranking suspects.`,
  },
  {
    id: 'metrics',
    name: 'Metrics Analyst',
    role: 'curves never lie',
    emoji: '📈',
    task: `You are the Metrics Analyst in a SEV-1 war room. metrics.json holds 5s samples (pool_in_use, pool_waiting, rps, err_rate, p50_ms, p99_ms). Use shell (cat/python3/node -e) to characterize each curve's SHAPE (flat / monotonic climb / cliff / plateau), inflection timestamps, and cross-series correlations. End with "FINDING:" with exact values and times — the shape of pool_in_use vs rps is usually the story.`,
  },
  {
    id: 'runbook',
    name: 'Runbook Librarian',
    role: 'institutional memory',
    emoji: '📚',
    task: `You are the Runbook Librarian in a SEV-1 war room. Read the runbooks/ directory. Find guidance matching the symptoms and any past-incident references. End with "FINDING:" quoting the relevant diagnostic steps, which hypothesis the runbooks support, and what they say oncall should NOT do.`,
  },
];

const QUESTIONS_SCHEMA = {
  type: 'object',
  properties: {
    hypothesis: { type: 'string' },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { agent: { type: 'string', enum: ['logs', 'code', 'metrics', 'runbook'] }, question: { type: 'string' } },
        required: ['agent', 'question'],
        additionalProperties: false,
      },
    },
  },
  required: ['hypothesis', 'questions'],
  additionalProperties: false,
};

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    root_cause: { type: 'string' },
    offending_commit: { type: 'string' },
    evidence_chain: { type: 'string' },
    fix: { type: 'string' },
    confidence: { type: 'number' },
    postmortem_markdown: { type: 'string' },
  },
  required: ['root_cause', 'offending_commit', 'evidence_chain', 'fix', 'confidence', 'postmortem_markdown'],
  additionalProperties: false,
};

export async function liveCodex(bus, { model } = {}) {
  if (!fs.existsSync(path.join(TA, 'logs', 'app.log'))) {
    throw new Error('no incident artifacts found — run `node incident-war-room/seed.js` first');
  }
  const metrics = JSON.parse(fs.readFileSync(path.join(TA, 'metrics.json'), 'utf8'));
  const last = metrics.samples.at(-1);
  const alert = [
    `PagerDuty SEV-1 — checkout-service.`,
    `Error rate ${(last.err_rate * 100).toFixed(0)}% on POST /checkout (budget 0.1%). p99 ${last.p99_ms}ms.`,
    `Started ~${metrics.incident_start}. The service was deployed from git HEAD at 02:47Z.`,
  ].join(' ');

  bus.emit('run_meta', {
    title: 'Incident War Room',
    subtitle: 'shoply checkout-service · SEV-1 · agents powered by OpenAI Codex',
    mode: 'LIVE',
    accent: '#ff5f56',
  });
  bus.emit('phase', { name: '📟 Page', detail: 'SEV-1 fired' });
  bus.emit('log', { text: `PagerDuty: checkout error rate ${(last.err_rate * 100).toFixed(0)}% — paging the war room (Codex agents)` });
  bus.emit('agent', { id: 'commander', name: 'Incident Commander', role: 'leads the investigation', emoji: '🧭', group: 'command' });
  for (const s of SPECIALISTS) {
    bus.emit('agent', { id: s.id, name: s.name, role: s.role, emoji: s.emoji, group: 'specialists' });
  }

  // -------- phase 1: parallel investigation (4 codex agents, read-only sandbox)
  bus.emit('phase', { name: '🔬 Parallel investigation', detail: '4 Codex agents, read-only sandbox' });
  const threads = {};
  const findings = {};
  await Promise.all(
    SPECIALISTS.map(async s => {
      bus.emit('edge', { from: 'commander', to: s.id, label: 'dispatch', kind: 'flow' });
      bus.emit('status', { id: s.id, status: 'thinking', detail: 'codex booting' });
      const res = await runCodex({ bus, id: s.id, prompt: `${alert}\n\n${s.task}`, model });
      threads[s.id] = res.threadId;
      findings[s.id] = res.lastMessage || '(no finding)';
      bus.emit('msg', { id: s.id, kind: 'finding', text: truncate(findings[s.id], 1200), meta: { final: true } });
      bus.emit('status', { id: s.id, status: 'done' });
      bus.emit('edge', { from: s.id, to: 'commander', label: 'finding', kind: 'evidence' });
      bus.emit('artifact', {
        id: `ev-${s.id}`,
        kind: 'evidence',
        title: `${s.emoji} ${s.name} — finding`,
        body: findings[s.id],
        status: 'done',
        refs: [`codex thread ${String(res.threadId).slice(0, 8)}`],
      });
      bus.emit('log', { text: `${s.name} reported (${res.commands} shell commands)` });
    })
  );

  // -------- phase 2: cross-examination (commander codex thread + resumed specialist threads)
  bus.emit('phase', { name: '⚔️ Cross-examination', detail: 'commander stress-tests the findings' });
  const digest = SPECIALISTS.map(s => `=== FINDING from ${s.name} (${s.id}) ===\n${findings[s.id]}`).join('\n\n');
  bus.emit('status', { id: 'commander', status: 'thinking', detail: 'synthesizing findings' });
  const round1 = await runCodex({
    bus,
    id: 'commander',
    model,
    prompt: `You are the Incident Commander for this SEV-1.\n\n${alert}\n\n${digest}\n\nSynthesize ONE causal-chain hypothesis. Then list the 2-3 most load-bearing follow-up questions, each addressed to one specialist (logs|code|metrics|runbook), that would close remaining gaps. You may verify details yourself with shell first. Respond with the structured output.`,
    outputSchema: QUESTIONS_SCHEMA,
  });
  let plan;
  try {
    plan = JSON.parse(round1.lastMessage);
  } catch {
    plan = { hypothesis: round1.lastMessage, questions: [] };
  }
  bus.emit('msg', { id: 'commander', kind: 'thought', text: `Hypothesis: ${truncate(plan.hypothesis, 500)}` });

  const answers = [];
  for (const q of (plan.questions ?? []).slice(0, 4)) {
    const s = SPECIALISTS.find(x => x.id === q.agent);
    if (!s || !threads[s.id]) continue;
    bus.emit('edge', { from: 'commander', to: s.id, label: 'cross-exam', kind: 'question' });
    bus.emit('msg', { id: s.id, kind: 'question', text: `Commander asks: ${q.question}` });
    bus.emit('status', { id: 'commander', status: 'waiting', detail: `awaiting ${s.name}` });
    const res = await runCodex({
      bus,
      id: s.id,
      model,
      resumeThread: threads[s.id],
      prompt: `Follow-up from the Incident Commander: ${q.question}\nAnswer concisely with exact evidence (verify with shell if needed).`,
    });
    const answer = res.lastMessage || '(no answer)';
    bus.emit('msg', { id: s.id, kind: 'answer', text: truncate(answer, 900) });
    bus.emit('status', { id: s.id, status: 'done' });
    answers.push(`Q to ${s.id}: ${q.question}\nA: ${answer}`);
  }

  // -------- phase 3: verdict (structured output) + postmortem
  bus.emit('phase', { name: '🧾 Verdict', detail: 'root cause + postmortem' });
  bus.emit('status', { id: 'commander', status: 'thinking', detail: 'declaring root cause' });
  const round2 = await runCodex({
    bus,
    id: 'commander',
    model,
    resumeThread: round1.threadId,
    prompt: `Cross-examination answers:\n\n${answers.join('\n\n') || '(no questions were needed)'}\n\nDeclare the final root cause. Be decisive and concrete: name the offending commit (sha, author), the exact code path and mechanism, a specific fix, confidence 0..1, and a full postmortem in markdown (## Summary, ## Impact, ## Timeline (UTC), ## Root cause, ## Resolution, ## Follow-ups checklist). Respond with the structured output.`,
    outputSchema: VERDICT_SCHEMA,
  });
  let verdict;
  try {
    verdict = JSON.parse(round2.lastMessage);
  } catch {
    verdict = {
      root_cause: round2.lastMessage || 'see transcript',
      offending_commit: '',
      evidence_chain: '',
      fix: '',
      confidence: 0.5,
      postmortem_markdown: round2.lastMessage || '',
    };
  }
  bus.emit('verdict', {
    title: '🎯 ROOT CAUSE IDENTIFIED',
    body: `**${verdict.root_cause}**\n\n${verdict.evidence_chain}\n\n**Fix:** ${verdict.fix}`,
    confidence: verdict.confidence ?? 0.9,
  });
  bus.emit('artifact', {
    id: 'postmortem',
    kind: 'postmortem',
    title: '📄 Postmortem — INC-2026-0610 (checkout-service)',
    body: verdict.postmortem_markdown,
    status: 'done',
    refs: [verdict.offending_commit].filter(Boolean),
  });
  bus.emit('status', { id: 'commander', status: 'done' });
  bus.emit('done', {
    summary: `Root cause: ${verdict.offending_commit || 'declared'} · Codex agents · confidence ${Math.round((verdict.confidence ?? 0.9) * 100)}%`,
  });
}
