#!/usr/bin/env node
// 🚨 Incident War Room — multi-agent incident investigation, live on a dashboard.
//
//   node incident-war-room/run.js --replay      # replay the recorded investigation (no key needed)
//   node incident-war-room/run.js               # LIVE: OpenAI Codex agents investigate (codex exec)
//   node incident-war-room/run.js --engine api  # LIVE: built-in engine over /chat/completions
//
// Codex live mode needs `npm i -g @openai/codex` + `codex login`.
// The api engine needs OPENAI_API_KEY (or ANTHROPIC_API_KEY).
// Both need a seeded incident: node incident-war-room/seed.js

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Bus, replay } from '../core/bus.js';
import { start } from '../core/server.js';
import { LLM } from '../core/llm.js';
import { Agent, tool } from '../core/engine.js';
import { logTools, codeTools, metricTools, runbookTools, deployedVersion } from './tools.js';
import { liveCodex } from './codex-engine.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const REPLAY = args.includes('--replay');
const PORT = Number(flag('--port', 7777));
const SPEED = Number(flag('--speed', 1));

const bus = new Bus(REPLAY ? null : path.join(DIR, 'fixtures', `live-${Date.now()}.jsonl`));
start(bus, PORT);
const url = `http://127.0.0.1:${PORT}`;
console.log(`\n  🚨 Incident War Room — dashboard: ${url}\n`);
if (!args.includes('--no-open') && process.platform === 'darwin') {
  spawn('open', [url], { stdio: 'ignore' }).on('error', () => {});
}

if (REPLAY) {
  await new Promise(r => setTimeout(r, 1500)); // give the browser a beat
  await replay(bus, path.join(DIR, 'fixtures', 'replay.jsonl'), SPEED);
  console.log('  ✅ replay complete — dashboard stays up, Ctrl+C to exit');
} else {
  try {
    if (flag('--engine', 'codex') === 'api') {
      await live();
    } else {
      await liveCodex(bus, { model: flag('--model', undefined) });
      bus.close();
      console.log('  ✅ live investigation complete — recording saved to fixtures/. Ctrl+C to exit');
    }
  } catch (err) {
    console.error(`\n  ✗ ${err.message}`);
    console.error('  tip: `node incident-war-room/run.js --replay` needs no key at all\n');
    process.exit(1);
  }
}

// ---------------------------------------------------------------- live mode

async function live() {
  const logFile = path.join(DIR, 'target-app', 'logs', 'app.log');
  if (!fs.existsSync(logFile)) {
    console.error('  ✗ no incident artifacts found — run `node incident-war-room/seed.js` first');
    process.exit(1);
  }
  const llm = new LLM();
  const version = deployedVersion();
  const metrics = JSON.parse(fs.readFileSync(path.join(DIR, 'target-app', 'metrics.json'), 'utf8'));
  const last = metrics.samples.at(-1);
  const alert = [
    `PagerDuty SEV-1 — checkout-service`,
    `Error rate ${(last.err_rate * 100).toFixed(0)}% on POST /checkout (budget: 0.1%). p99 ${last.p99_ms}ms.`,
    `Started ~${metrics.incident_start}. Deployed version: ${version} (deployed 02:47Z).`,
    `Artifacts available: logs/app.log, service metrics, git history, runbooks.`,
  ].join('\n');

  bus.emit('run_meta', {
    title: 'Incident War Room',
    subtitle: 'shoply checkout-service · SEV-1',
    mode: 'LIVE',
    accent: '#ff5f56',
  });
  bus.emit('phase', { name: '📟 Page', detail: 'SEV-1 fired' });
  bus.emit('log', { text: `PagerDuty: checkout-service error rate ${(last.err_rate * 100).toFixed(0)}% — paging the war room` });

  const commander = new Agent({
    id: 'commander',
    name: 'Incident Commander',
    role: 'leads the investigation',
    emoji: '🧭',
    group: 'command',
    bus,
    llm,
    maxTurns: 14,
    system: `You are the Incident Commander for a SEV-1. You lead four specialists. Your job: synthesize their findings into ONE causal chain, cross-examine to close gaps, then declare the root cause.
Rules:
- Use ask_agent for targeted follow-ups. At most 4 questions total — each must test a specific hypothesis or tie two findings together. Never ask for things already answered.
- Then call declare_root_cause EXACTLY once. Name the offending commit (sha, author, what line/path), the mechanism (how it produces the symptoms), and a specific fix.
- Be decisive and concrete. No hedging.`,
    tools: [], // ask_agent / declare_root_cause attached below
  });

  const mk = (id, name, role, emoji, tools, sys) =>
    new Agent({ id, name, role, emoji, group: 'specialists', bus, llm, tools, system: sys, maxTurns: 10 });

  const specialists = {
    logs: mk(
      'logs',
      'Log Analyst',
      'reads the tea leaves in app.log',
      '🔍',
      logTools,
      `You are the Log Analyst in a SEV-1 war room. Investigate with your tools (start with log_stats, then grep_logs to drill in; max 6 calls). Then report a FINDING: 4-8 sentences with exact numbers, timestamps and verbatim log lines. Characterize WHEN each symptom started and what the error messages literally say. Note anything that climbs or correlates. State what you can rule out.`
    ),
    code: mk(
      'code',
      'Code Detective',
      'hunts the diff that did it',
      '🕵️',
      codeTools,
      `You are the Code Detective in a SEV-1 war room. The service was recently deployed. Investigate with your tools (git_log first; git_show suspicious commits; read_file for current code; max 6 calls). Look for recent changes that could cause errors/latency under load. Report a FINDING: name commits by sha+author, quote the exact suspicious code, and explain the mechanism. Rank suspects if several.`
    ),
    metrics: mk(
      'metrics',
      'Metrics Analyst',
      'curves never lie',
      '📈',
      metricTools,
      `You are the Metrics Analyst in a SEV-1 war room. Investigate with your tools (list_metrics, then query the relevant series; max 6 calls). Characterize the SHAPE of each curve (flat / monotonic climb / cliff / plateau), find inflection timestamps, and correlate series against each other. Report a FINDING with exact values and times. The shape of pool_in_use vs rps is usually the story.`
    ),
    runbook: mk(
      'runbook',
      'Runbook Librarian',
      'institutional memory',
      '📚',
      runbookTools,
      `You are the Runbook Librarian in a SEV-1 war room. Search the runbooks for guidance matching the symptoms (max 5 calls). Report a FINDING: quote the diagnostic steps and any past-incident references that match, and say explicitly which hypothesis the runbooks support. Mention what the runbooks say oncall should and should NOT do.`
    ),
  };

  // Phase: parallel investigation
  bus.emit('phase', { name: '🔬 Parallel investigation', detail: '4 specialists, 4 angles' });
  const tasks = {
    logs: 'Analyze logs/app.log for this incident. What exactly is failing, since when, and what does the error text say?',
    code: 'Review recent commits to checkout-service. What shipped recently that could cause this, and how?',
    metrics: 'Analyze the service metrics. What is the shape of the failure? What correlates with what?',
    runbook: 'Find runbook guidance matching this incident and any similar past incidents.',
  };
  const findings = {};
  await Promise.all(
    Object.entries(specialists).map(async ([id, agent]) => {
      bus.emit('edge', { from: 'commander', to: id, label: 'dispatch', kind: 'flow' });
      findings[id] = await agent.run(`${alert}\n\nYOUR TASK: ${tasks[id]}`);
      bus.emit('edge', { from: id, to: 'commander', label: 'finding', kind: 'evidence' });
      bus.emit('artifact', {
        id: `ev-${id}`,
        kind: 'evidence',
        title: `${agent.emoji} ${agent.name} — finding`,
        body: findings[id],
        status: 'done',
        refs: [],
      });
      bus.emit('log', { text: `${agent.name} reported a finding` });
    })
  );

  // Phase: cross-examination
  bus.emit('phase', { name: '⚔️ Cross-examination', detail: 'commander stress-tests the findings' });
  let declared = null;
  commander.tools.set('ask_agent', tool(
    'ask_agent',
    'Ask one specialist a targeted follow-up question. agent is one of: logs, code, metrics, runbook.',
    { agent: { type: 'string' }, question: { type: 'string' } },
    async ({ agent, question }) => {
      const target = specialists[agent];
      if (!target) throw new Error(`unknown agent "${agent}"`);
      bus.emit('edge', { from: 'commander', to: agent, label: 'cross-exam', kind: 'question' });
      target.msg('question', `Commander asks: ${question}`);
      commander.status('waiting', `awaiting ${target.name}`);
      const answer = await target.ask(question);
      commander.status('thinking');
      return answer;
    }
  ));
  commander.tools.set('declare_root_cause', tool(
    'declare_root_cause',
    'Declare the final root cause. Call exactly once, when the causal chain is established.',
    {
      root_cause: { type: 'string', description: '1-3 sentences: offending commit (sha, author), exact code path, mechanism' },
      evidence_chain: { type: 'string', description: 'numbered list tying logs -> metrics -> code -> runbook' },
      fix: { type: 'string', description: 'the specific fix + immediate mitigation' },
      offending_commit: { type: 'string' },
      confidence: { type: 'number' },
    },
    async f => {
      declared = f;
      return 'Root cause recorded. Give your closing summary.';
    }
  ));

  const digest = Object.entries(findings)
    .map(([id, f]) => `=== FINDING from ${specialists[id].name} (${id}) ===\n${f}`)
    .join('\n\n');
  await commander.run(
    `${alert}\n\n${digest}\n\nCross-examine as needed (sparingly), then declare the root cause.`
  );

  // Phase: verdict
  bus.emit('phase', { name: '🧾 Verdict', detail: 'root cause + postmortem' });
  if (!declared) declared = { root_cause: 'see commander summary', evidence_chain: '', fix: '', confidence: 0.5 };
  bus.emit('verdict', {
    title: '🎯 ROOT CAUSE IDENTIFIED',
    body: `**${declared.root_cause}**\n\n${declared.evidence_chain}\n\n**Fix:** ${declared.fix}`,
    confidence: declared.confidence ?? 0.9,
  });

  bus.emit('log', { text: 'Commander is writing the postmortem…' });
  const pm = await llm.chat([
    {
      role: 'system',
      content: 'You write crisp incident postmortems in markdown: ## Summary, ## Impact, ## Timeline (UTC), ## Root cause, ## Resolution, ## Follow-ups (checklist). Concrete numbers and shas only from the material given.',
    },
    { role: 'user', content: `${alert}\n\n${digest}\n\nDECLARED ROOT CAUSE:\n${JSON.stringify(declared, null, 2)}` },
  ]);
  bus.emit('artifact', {
    id: 'postmortem',
    kind: 'postmortem',
    title: `📄 Postmortem — INC-2026-0610 (checkout-service)`,
    body: pm.content,
    status: 'done',
    refs: [declared.offending_commit ?? ''],
  });
  bus.emit('done', { summary: `Root cause: ${declared.offending_commit ?? 'declared'} · confidence ${Math.round((declared.confidence ?? 0.9) * 100)}%` });
  bus.close();
  console.log('  ✅ live investigation complete — recording saved to fixtures/. Ctrl+C to exit');
}
