#!/usr/bin/env node
// Mock OpenAI-compatible endpoint for testing live mode without an API key.
//
//   node scripts/mock-llm.mjs &                # listens on :7799
//   OPENAI_API_KEY=mock OPENAI_BASE_URL=http://127.0.0.1:7799/v1 \
//     node incident-war-room/run.js --no-open
//
// Behavior: first turn of each conversation returns a call to the agent's
// first tool (exercising the real tool execution path); subsequent turns
// return a short canned text — so the full orchestration executes quickly.

import http from 'node:http';

const PORT = 7799;
let calls = 0;

http
  .createServer((req, res) => {
    let raw = '';
    req.on('data', c => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      calls++;
      const hasToolResult = (body.messages ?? []).some(m => m.role === 'tool');
      const firstTool = body.tools?.[0]?.function?.name;
      let message;
      if (!hasToolResult && firstTool) {
        message = {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: `call_${calls}`, type: 'function', function: { name: firstTool, arguments: '{}' } },
          ],
        };
      } else {
        message = {
          role: 'assistant',
          content: `MOCK(${body.model}): synthesized response #${calls} based on ${body.messages.length} messages.`,
        };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  })
  .listen(PORT, '127.0.0.1', () => console.log(`mock LLM on :${PORT} (${process.pid})`));
