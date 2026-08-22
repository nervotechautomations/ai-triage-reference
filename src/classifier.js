/**
 * The classifier — the only module that touches the network.
 *
 * Isolated behind a factory so every other module can be tested with a fake.
 * That is not test-ceremony: the safety-critical logic in routing.js is
 * exhaustively testable precisely because it never imports this file.
 */

import { buildRequest } from './prompt.js';
import { escalate } from './triage.js';

/**
 * Build a classify() function bound to a knowledge base and a transport.
 *
 * @param {string} knowledgeBase
 * @param {object} [opts]
 * @param {(body: object) => Promise<any>} [opts.transport] injected HTTP call
 * @param {string} [opts.apiKey]
 * @param {string} [opts.model]
 * @param {(msg: string) => void} [opts.log]
 */
export function createClassifier(knowledgeBase, opts = {}) {
  const log = opts.log ?? (() => {});
  const transport = opts.transport ?? defaultTransport(opts.apiKey, log);

  return async function classify(inquiry) {
    const body = buildRequest(knowledgeBase, inquiry, { model: opts.model });

    // NOTE: no try/catch here. Failures propagate to the caller, which is
    // triage.js, which converts them into a human ticket. Swallowing them here
    // would hide an outage behind a fallback and lose the signal that something
    // is down. Catch where you can act, not where the error happens.
    const response = await transport(body);

    // Makes the caching assumption observable rather than assumed. If the
    // knowledge base ever drops below the model's minimum cacheable prefix,
    // cache_read goes to zero and stays there — visible here, invisible anywhere
    // else until the bill arrives.
    const u = response.usage ?? {};
    log(
      `triage cache_read=${u.cache_read_input_tokens ?? 0} ` +
        `cache_write=${u.cache_creation_input_tokens ?? 0} ` +
        `uncached=${u.input_tokens ?? 0}`
    );

    // A refusal or a truncated response must never become a customer-facing
    // answer. Truncation is the sneaky one: the JSON is malformed, so it would
    // fail to parse anyway — but checking stop_reason gives a precise message
    // instead of a generic parse error.
    if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
      return escalate(`classifier stopped: ${response.stop_reason}`);
    }

    const text = (response.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');

    try {
      const parsed = JSON.parse(text);
      return {
        ...parsed,
        summary: String(parsed.summary ?? '').slice(0, 120),
        draft_reply: String(parsed.draft_reply ?? ''),
        kb_gap: String(parsed.kb_gap ?? ''),
      };
    } catch {
      // Unparseable output is a failure, not a low-confidence answer. Returning
      // it with confidence 0 would let it flow through as a real classification.
      return escalate('classifier output could not be parsed');
    }
  };
}

/**
 * Real transport. Plain fetch — no SDK dependency, so this repo installs nothing.
 *
 * @param {string|undefined} apiKey
 * @param {(m: string) => void} log
 */
function defaultTransport(apiKey, log) {
  return async function post(body) {
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await res.text();
      // Billing and auth failures arrive here as ordinary non-2xx responses.
      // This is exactly the class of error that must reach triage.js and become
      // a human ticket rather than being retried into silence.
      throw new Error(`API ${res.status}: ${detail.slice(0, 200)}`);
    }

    return res.json();
  };
}
