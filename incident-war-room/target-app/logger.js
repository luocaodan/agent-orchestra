// Structured line logger -> stdout + logs/app.log
// Format: <iso-ts> <LEVEL> <component> <message>
// The clock is injectable so load tests can map onto a fixed incident window.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LOG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'logs');
let clock = () => new Date();
let stream = null;
let quiet = false;

export function setClock(fn) {
  clock = fn;
}

export function setQuiet(q) {
  quiet = q;
}

function ensureStream() {
  if (!stream) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    stream = fs.createWriteStream(path.join(LOG_DIR, 'app.log'), { flags: 'a' });
  }
  return stream;
}

export function log(level, component, message) {
  const line = `${clock().toISOString()} ${level.padEnd(5)} ${component.padEnd(9)} ${message}`;
  ensureStream().write(line + '\n');
  if (!quiet) process.stdout.write(line + '\n');
}
