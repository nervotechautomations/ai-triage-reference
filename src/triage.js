/**
 * Triage orchestration — where the error boundary goes.
 *
 * This module is small on purpose. Its only real job is placing one try/catch
 * correctly, and that placement is the difference between a system that degrades
 * and a system that silently loses customer requests.
 */

import { route, mayAutoSend, clampConfidence } from './routing.js';

/**
 * @typedef {object} Triage
 * @property {string} category
 * @property {number} confidence
 * @property {string} summary
 * @property {string} draft_reply
 * @property {boolean} needs_human
 * @property {string} kb_gap
 */

/**
 * The fallback used whenever the classifier cannot be trusted.
 *
 * Every distrust path converges here — refusal, truncation, unparseable output,
 * and infrastructure failure. One shape, one place to reason about.
 *
 * @param {string} reason
 * @returns {Triage}
 */
export function escalate(reason) {
  return {
    category: 'unknown_question',
    confidence: 0,
    summary: 'Needs manual review — automated triage failed',
    draft_reply:
      'Hi there,\n\nThanks for reaching out. A member of our team is looking into ' +
      'your question and will follow up shortly.\n\nThe Team',
    needs_human: true,
    kb_gap: reason,
  };
}

/**
 * Triage one inquiry into a ticket.
 *
 * ── THE ERROR BOUNDARY ──────────────────────────────────────────────────────
 *
 * `classify` is the only step that depends on an external API, so it is the only
 * step that can fail for reasons having nothing to do with the inquiry: an
 * expired key, an exhausted credit balance, a provider outage.
 *
 * The obvious implementation wraps the whole function in a try/catch and returns
 * a 500 on failure. That version shipped in the system this is drawn from, and
 * it dropped ten days of support requests: the classifier threw, execution
 * jumped past the ticket write, and the caller got a 500 with nothing persisted.
 * A 500 with an empty database is indistinguishable from "nobody asked
 * anything," so nothing alerted and nobody noticed.
 *
 * There was already a fallback for refusals and unparseable output. A billing
 * error is neither — the failure lived in a category the fallback did not model.
 *
 * So the boundary sits around `classify` alone. Everything after it is local
 * work that cannot fail for external reasons, and it ALWAYS runs.
 *
 * The rule: wrap the call that can fail independently of the work, not the whole
 * request. A degraded ticket is recoverable; a dropped one is not.
 *
 * @param {{id: string, question: string, intent?: string, name?: string}} inquiry
 * @param {(inquiry: any) => Promise<Triage>} classify  injected — see classifier.js
 * @param {{autoSend?: boolean, autoThreshold?: number}} [opts]
 */
export async function triage(inquiry, classify, opts = {}) {
  const question = String(inquiry.question ?? '').trim();

  // No question means there is nothing to answer and nobody to notify. Return
  // before doing any work rather than creating an empty ticket.
  if (!question) {
    return { inquiry_id: inquiry.id, skipped: 'no question' };
  }

  /** @type {Triage} */
  let result;
  let infraFailure = '';

  try {
    result = await classify({ ...inquiry, question });
  } catch (e) {
    infraFailure = String(e?.message ?? e).slice(0, 300);
    result = escalate(`automated triage unavailable — ${infraFailure}`);
  }

  // Defensive: a classifier returning a malformed object should not be able to
  // produce an out-of-range confidence that sails past the threshold.
  result = { ...result, confidence: clampConfidence(result.confidence) };

  const status = route(result, opts);
  const autoSendable = mayAutoSend(result, opts);

  return {
    inquiry_id: inquiry.id,
    category: result.category,
    status,
    confidence: result.confidence,
    summary: result.summary,
    draft_reply: result.draft_reply,
    kb_gap: result.kb_gap || null,
    // Surfaced so a caller can alert on it. Infrastructure failure during a bulk
    // backfill is exactly when per-ticket alerting stays quiet and you most need
    // to know.
    triage_failed: infraFailure || null,
    auto_sendable: autoSendable,
    note: triageNote(result, status, infraFailure),
  };
}

/**
 * The human-readable note attached to the ticket.
 *
 * An infrastructure failure is NOT a knowledge-base gap, and filing it as one
 * sends whoever works the queue hunting for missing documentation instead of
 * checking a dead API key. Say plainly that there is no AI draft, and why.
 *
 * @param {Triage} r
 * @param {string} status
 * @param {string} infraFailure
 */
export function triageNote(r, status, infraFailure = '') {
  if (infraFailure) {
    return [
      '⚠️ AUTOMATED TRIAGE FAILED — this ticket was not classified by the AI.',
      `Reason: ${infraFailure}`,
      '',
      'The reply below is a generic holding message, not a researched answer.',
      'Check the API key and credit balance, then answer this manually.',
      `Status: ${status}`,
    ].join('\n');
  }

  return [
    `Category: ${r.category}`,
    `Confidence: ${r.confidence.toFixed(2)}`,
    `Status: ${status}`,
    `Summary: ${r.summary}`,
    r.kb_gap ? `Knowledge-base gap: ${r.kb_gap}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}
