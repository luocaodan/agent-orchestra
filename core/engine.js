// Agent engine: a tool-using agent whose every step is emitted to the bus.
//
// An Agent owns a conversation with the LLM. run() executes the tool loop
// until the model stops calling tools; ask() continues the same conversation
// with a follow-up question (this is how the IC cross-examines specialists).

const TOOL_RESULT_MODEL_CAP = 8000; // chars sent back to the model
const TOOL_RESULT_VIEW_CAP = 700; // chars shown on the dashboard

export class Agent {
  constructor({ id, name, role, emoji, group, system, tools = [], bus, llm, maxTurns = 12 }) {
    Object.assign(this, { id, name, role, emoji, group, bus, llm, maxTurns });
    this.tools = new Map(tools.map(t => [t.name, t]));
    this.messages = [{ role: 'system', content: system }];
    bus.emit('agent', { id, name, role, emoji, group });
    this.status('idle');
  }

  status(status, detail = '') {
    this.bus.emit('status', { id: this.id, status, detail });
  }

  msg(kind, text, meta = {}) {
    this.bus.emit('msg', { id: this.id, kind, text, meta });
  }

  toolSpecs() {
    return [...this.tools.values()].map(t => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }

  async run(prompt, { finalKind = 'finding' } = {}) {
    this.messages.push({ role: 'user', content: prompt });
    this.status('thinking');
    for (let turn = 0; turn < this.maxTurns; turn++) {
      const reply = await this.llm.chat(this.messages, { tools: this.toolSpecs() });
      this.messages.push(reply);
      if (reply.content?.trim() && reply.tool_calls?.length) {
        this.msg('thought', reply.content.trim());
      }
      if (!reply.tool_calls?.length) {
        const text = reply.content?.trim() ?? '';
        this.msg(finalKind, text, { final: true });
        this.status('done');
        return text;
      }
      for (const call of reply.tool_calls) {
        const name = call.function.name;
        let args = {};
        try {
          args = JSON.parse(call.function.arguments || '{}');
        } catch {}
        this.status('tool', name);
        this.msg('tool_call', `${name}(${JSON.stringify(args)})`, { tool: name });
        let result;
        try {
          const tool = this.tools.get(name);
          if (!tool) throw new Error(`unknown tool ${name}`);
          result = await tool.handler(args, this);
          if (typeof result !== 'string') result = JSON.stringify(result, null, 2);
        } catch (e) {
          result = `ERROR: ${e.message}`;
        }
        this.msg('tool_result', truncate(result, TOOL_RESULT_VIEW_CAP), { tool: name });
        this.messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: truncate(result, TOOL_RESULT_MODEL_CAP),
        });
      }
      this.status('thinking');
    }
    this.status('error', 'max turns exceeded');
    return '(agent exceeded max turns)';
  }

  // Continue the same conversation — used for cross-examination.
  async ask(question, { finalKind = 'answer' } = {}) {
    return this.run(question, { finalKind });
  }
}

export function tool(name, description, properties, handler, required = Object.keys(properties)) {
  return {
    name,
    description,
    parameters: { type: 'object', properties, required },
    handler,
  };
}

function truncate(s, n) {
  return s.length > n ? s.slice(0, n) + `\n… [truncated, ${s.length} chars total]` : s;
}
