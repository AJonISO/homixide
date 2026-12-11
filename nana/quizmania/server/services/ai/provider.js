'use strict';
// AI provider abstraction. The rest of the application calls complete()/completeJson() and never
// talks to a vendor API directly. Providers: Anthropic Messages API and any OpenAI-compatible
// Chat Completions endpoint (OpenAI, Azure-compatible gateways, local Ollama, ...).
const config = require('../../config');
const db = require('../../db');
const log = require('../../log');
const { now } = require('../../util');
const { unavailable, tooMany } = require('../../http/errors');

class AIError extends Error {
  constructor(message, { retryable = false, status } = {}) { super(message); this.retryable = retryable; this.status = status; }
}

let testOverride = null; // tests inject a fake transport here
const enabled = () => !!config.ai.provider || !!testOverride;
function setTransport(fn) { testOverride = fn; }

function assertAvailable(userId) {
  if (!enabled()) throw unavailable('AI features are not configured on this server. Everything else keeps working; ask the administrator to set AI_PROVIDER.', 'ai_disabled');
  if (userId && config.ai.dailyRequestsPerUser >= 0) {
    const since = new Date(Date.now() - 86400000).toISOString();
    const used = db.get('SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = ? AND created_at > ?', userId, since).n;
    if (used >= config.ai.dailyRequestsPerUser) throw tooMany('You have reached the daily AI allowance. It resets over the next 24 hours.');
  }
}

async function fetchJson(url, init, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try { res = await fetch(url, { ...init, signal: ctrl.signal }); }
  catch (e) { throw new AIError(e.name === 'AbortError' ? 'The AI provider did not respond in time.' : 'Could not reach the AI provider.', { retryable: true }); }
  finally { clearTimeout(timer); }
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = null; }
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || `HTTP ${res.status}`;
    throw new AIError(`AI provider error: ${String(msg).slice(0, 300)}`, { retryable: res.status === 429 || res.status >= 500, status: res.status });
  }
  if (!body) throw new AIError('The AI provider returned an unreadable response.', { retryable: true });
  return body;
}

async function callProvider({ system, messages, maxTokens, temperature }) {
  if (testOverride) return testOverride({ system, messages, maxTokens, temperature });
  const { provider, apiKey, model, baseUrl, timeoutMs } = config.ai;
  if (provider === 'anthropic') {
    const body = await fetchJson((baseUrl || 'https://api.anthropic.com') + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, system, messages, max_tokens: maxTokens, temperature }),
    }, timeoutMs);
    const text = (body.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    return { text, inputTokens: body.usage?.input_tokens || 0, outputTokens: body.usage?.output_tokens || 0, truncated: body.stop_reason === 'max_tokens' };
  }
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const body = await fetchJson((baseUrl || 'https://api.openai.com').replace(/\/+$/, '') + '/v1/chat/completions', {
    method: 'POST', headers,
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, ...messages], max_tokens: maxTokens, temperature }),
  }, timeoutMs);
  const choice = body.choices?.[0];
  return { text: choice?.message?.content || '', inputTokens: body.usage?.prompt_tokens || 0, outputTokens: body.usage?.completion_tokens || 0, truncated: choice?.finish_reason === 'length' };
}

function record(userId, feature, ok, r, latency, error) {
  db.run('INSERT INTO ai_usage (user_id, feature, provider, model, input_tokens, output_tokens, latency_ms, ok, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    userId ?? null, feature, config.ai.provider || 'test', config.ai.model || 'test', r?.inputTokens || 0, r?.outputTokens || 0, latency, ok ? 1 : 0, error ? String(error).slice(0, 300) : null, now());
}

// Text completion with retries (exponential backoff) for temporary failures only.
async function complete({ userId, feature, system, messages, maxTokens = config.ai.maxOutputTokens, temperature = 0.3, retries = 2 }) {
  assertAvailable(userId);
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const started = Date.now();
    try {
      const r = await callProvider({ system, messages, maxTokens, temperature });
      record(userId, feature, true, r, Date.now() - started);
      return r;
    } catch (e) {
      const err = e instanceof AIError ? e : new AIError(e.message || 'AI request failed', { retryable: false });
      record(userId, feature, false, null, Date.now() - started, err.message);
      lastErr = err;
      log.warn('ai_call_failed', { feature, attempt, retryable: err.retryable, error: err.message });
      if (!err.retryable || attempt === retries) break;
      await new Promise(r => setTimeout(r, Math.min(8000, 800 * 2 ** attempt)));
    }
  }
  throw lastErr;
}

function extractJson(text) {
  let t = String(text).trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  const start = t.search(/[[{]/);
  if (start > 0) t = t.slice(start);
  const lastObj = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (lastObj >= 0) t = t.slice(0, lastObj + 1);
  return JSON.parse(t);
}

// JSON completion: parse, validate with the given function, and ask once more if the output is malformed.
async function completeJson({ validate, ...opts }) {
  let messages = opts.messages;
  for (let round = 0; round < 2; round++) {
    const r = await complete({ ...opts, messages });
    let parsed, problem;
    try { parsed = extractJson(r.text); } catch { problem = 'The response was not valid JSON.'; }
    if (!problem) {
      try { return { value: validate(parsed), raw: r }; } catch (e) { problem = e.message; }
    }
    if (round === 0) {
      messages = [...opts.messages, { role: 'assistant', content: r.text.slice(0, 20000) },
        { role: 'user', content: `Your previous answer could not be used: ${problem} Reply again with only the corrected JSON, following the required format exactly.` }];
    } else throw new AIError(`The AI response could not be validated: ${problem}`, { retryable: false });
  }
  throw new AIError('unreachable');
}

module.exports = { enabled, assertAvailable, complete, completeJson, extractJson, setTransport, AIError };
