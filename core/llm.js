// Minimal OpenAI-compatible chat client (native fetch, zero deps).
//
// Works with any /chat/completions endpoint:
//   OPENAI_API_KEY  + optional OPENAI_BASE_URL (default api.openai.com/v1)
//                   + optional OPENAI_MODEL    (default gpt-5.1, auto-falls back to gpt-4o)
//   or ANTHROPIC_API_KEY — uses Anthropic's OpenAI-compatible endpoint.

const FALLBACK_MODEL = 'gpt-4o';

export function resolveProvider(env = process.env) {
  if (env.OPENAI_API_KEY) {
    return {
      baseUrl: env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_MODEL ?? 'gpt-5.1',
    };
  }
  if (env.ANTHROPIC_API_KEY) {
    return {
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: env.ANTHROPIC_API_KEY,
      model: env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6',
    };
  }
  return null;
}

export class LLM {
  constructor(provider = resolveProvider()) {
    if (!provider) {
      throw new Error(
        'No API key found. Set OPENAI_API_KEY (or ANTHROPIC_API_KEY), or run with --replay.'
      );
    }
    this.p = provider;
  }

  // messages: standard chat format. tools: OpenAI function-tool specs.
  // Returns the assistant message: {content, tool_calls?}
  async chat(messages, { tools, temperature = 0.4 } = {}) {
    const body = { model: this.p.model, messages, temperature };
    if (tools?.length) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${this.p.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.p.apiKey}`,
        },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const data = await res.json();
        return data.choices[0].message;
      }
      const text = await res.text();
      // Unknown model id -> retry once on a universally available model.
      if (res.status === 404 && /model/i.test(text) && body.model !== FALLBACK_MODEL) {
        body.model = FALLBACK_MODEL;
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise(r => setTimeout(r, 1500 * 2 ** attempt));
        continue;
      }
      throw new Error(`LLM error ${res.status}: ${text.slice(0, 400)}`);
    }
  }
}
