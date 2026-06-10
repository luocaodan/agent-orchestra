// Real, sandboxed tools the War Room specialists investigate with.
// Everything reads actual artifacts: target-app/logs/app.log, metrics.json,
// the seeded git history in target-app/_git, and runbooks/.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tool } from '../core/engine.js';

const TA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'target-app');
const LOG_FILE = path.join(TA, 'logs', 'app.log');

function git(...args) {
  const allowed = ['log', 'show', 'diff', 'rev-parse'];
  if (!allowed.includes(args[0])) throw new Error(`git ${args[0]} not allowed`);
  return execFileSync('git', [`--git-dir=${path.join(TA, '_git')}`, `--work-tree=${TA}`, ...args], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
}

function readLogLines() {
  return fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean);
}

// ----------------------------------------------------------- log analyst

export const logTools = [
  tool(
    'log_stats',
    'Aggregate the incident log: per-minute counts of INFO/WARN/ERROR plus the top recurring message patterns. Always a good first call.',
    {},
    () => {
      const lines = readLogLines();
      const perMin = {};
      const patterns = {};
      for (const l of lines) {
        const m = l.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})\S* (\w+)\s+(\w+)\s+(.*)$/);
        if (!m) continue;
        const [, min, level, comp, msg] = m;
        perMin[min] ??= { INFO: 0, WARN: 0, ERROR: 0 };
        perMin[min][level] = (perMin[min][level] ?? 0) + 1;
        const pat = `${level} ${comp} ` + msg.replace(/req-\d+|ord-\d+|c-\d+|ch_\w+|\d+(\.\d+)?/g, '<n>').slice(0, 80);
        patterns[pat] = (patterns[pat] ?? 0) + 1;
      }
      const top = Object.entries(patterns)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([p, n]) => `${String(n).padStart(6)}x  ${p}`);
      return {
        total_lines: lines.length,
        per_minute: perMin,
        top_patterns: top,
      };
    }
  ),
  tool(
    'grep_logs',
    'Search the incident log with a regex. Returns matching line count plus the first and last matches.',
    {
      pattern: { type: 'string', description: 'JS regex, e.g. "DB_POOL_TIMEOUT" or "pool stats"' },
      limit: { type: 'number', description: 'max lines to return (default 20)' },
    },
    ({ pattern, limit = 20 }) => {
      const re = new RegExp(pattern);
      const hits = readLogLines().filter(l => re.test(l));
      const head = hits.slice(0, Math.ceil(limit / 2));
      const tail = hits.length > limit ? hits.slice(-Math.floor(limit / 2)) : hits.slice(head.length);
      return `${hits.length} matching lines\n--- first ---\n${head.join('\n')}\n--- last ---\n${tail.join('\n')}`;
    },
    ['pattern']
  ),
  tool('tail_logs', 'Return the last N lines of the incident log.', { n: { type: 'number' } }, ({ n = 30 }) =>
    readLogLines().slice(-Math.min(n, 100)).join('\n')
  ),
];

// --------------------------------------------------------- code detective

export const codeTools = [
  tool('git_log', 'Recent commit history of checkout-service (what shipped lately).', { n: { type: 'number' } }, ({ n = 15 }) =>
    git('log', `-${Math.min(n, 30)}`, '--pretty=%h %ad %an  %s', '--date=format:%m-%d %H:%M')
  ),
  tool(
    'git_show',
    'Show a commit: message + full diff. Use the short sha from git_log.',
    { sha: { type: 'string' } },
    ({ sha }) => {
      if (!/^[0-9a-f]{6,40}$/i.test(sha)) throw new Error('invalid sha');
      return git('show', sha);
    }
  ),
  tool(
    'read_file',
    'Read a file from the checkout-service working tree (current deployed code).',
    { path: { type: 'string', description: 'relative path, e.g. server.js' } },
    ({ path: rel }) => {
      const abs = path.normalize(path.join(TA, rel));
      if (!abs.startsWith(TA) || abs.includes('_git')) throw new Error('path outside service');
      return fs.readFileSync(abs, 'utf8');
    }
  ),
];

// --------------------------------------------------------- metrics analyst

function metrics() {
  return JSON.parse(fs.readFileSync(path.join(TA, 'metrics.json'), 'utf8'));
}

export const metricTools = [
  tool(
    'list_metrics',
    'List available service metrics and the capture window.',
    {},
    () => {
      const m = metrics();
      const keys = Object.keys(m.samples[0]).filter(k => !['t', 'ts'].includes(k));
      return { incident_start: m.incident_start, samples: m.samples.length, sample_interval_s: 5, metrics: keys };
    }
  ),
  tool(
    'query_metric',
    'Return the full time series for one metric: lines of "<t+Ns> <iso-ts> <value>".',
    { name: { type: 'string', description: 'e.g. pool_in_use, err_rate, p99_ms, rps, pool_waiting' } },
    ({ name }) => {
      const m = metrics();
      if (!(name in m.samples[0])) throw new Error(`unknown metric ${name}`);
      return m.samples.map(s => `t+${String(s.t).padStart(3)}s ${s.ts} ${name}=${s[name]}`).join('\n');
    }
  ),
];

// -------------------------------------------------------- runbook librarian

const RB = path.join(TA, 'runbooks');

export const runbookTools = [
  tool('list_runbooks', 'List available runbooks.', {}, () => fs.readdirSync(RB).join('\n')),
  tool(
    'read_runbook',
    'Read one runbook by filename.',
    { name: { type: 'string' } },
    ({ name }) => {
      const abs = path.normalize(path.join(RB, name));
      if (!abs.startsWith(RB)) throw new Error('bad path');
      return fs.readFileSync(abs, 'utf8');
    }
  ),
  tool(
    'search_runbooks',
    'Case-insensitive keyword search across all runbooks; returns matching lines with filenames.',
    { query: { type: 'string' } },
    ({ query }) => {
      const out = [];
      for (const f of fs.readdirSync(RB)) {
        const lines = fs.readFileSync(path.join(RB, f), 'utf8').split('\n');
        lines.forEach((l, i) => {
          if (l.toLowerCase().includes(query.toLowerCase())) out.push(`${f}:${i + 1}: ${l.trim()}`);
        });
      }
      return out.length ? out.join('\n') : 'no matches';
    }
  ),
];

export function deployedVersion() {
  return git('rev-parse', '--short', 'HEAD').trim();
}
