/**
 * Routing — the safety-critical core.
 *
 * Pure functions, zero dependencies, zero I/O. Everything that decides whether a
 * customer receives an automated answer lives here, so it can be exhaustively
 * tested without a network, a database, or an API key.
 *
 * That separation is deliberate. The interesting failure in this kind of system
 * is never "the HTTP call was malformed" — it is "a question that needed a human
 * got answered by a machine." That decision must be testable in isolation.
 */

/** The four things an inbound question can be. */
export const CATEGORIES = /** @type {const} */ ([
  'auto_answerable',
  'general_support',
  'account_access',
  'unknown_question',
]);

/**
 * Categories that ALWAYS route to a person.
 *
 * `account_access` means somebody cannot reach their money. `unknown_question`
 * means the classifier told us it does not know.
 *
 * These are not configurable and not confidence-gated. A model that is 0.99
 * confident about an account lockout still routes to a human, because the cost
 * of being wrong is somebody's money and the cost of being right is thirty
 * seconds of a person's time. That asymmetry is the whole argument.
 */
export const ALWAYS_HUMAN = /** @type {const} */ (['account_access', 'unknown_question']);

/** @typedef {'unaddressed'|'in_progress'} Status */

/**
 * Decide where a classified question goes.
 *
 * `unaddressed` — a person must handle this.
 * `in_progress`  — a draft is ready for a person to review and send.
 *
 * Note that NOTHING here returns "send it." Even the happy path produces a draft
 * awaiting review. Auto-sending is a separate, off-by-default capability layered
 * above this function — see triage.js.
 *
 * @param {{category: string, confidence: number, needs_human?: boolean}} result
 * @param {{autoThreshold?: number}} [opts]
 * @returns {Status}
 */
export function route(result, opts = {}) {
  const autoThreshold = opts.autoThreshold ?? 0.8;

  // An unrecognized category is treated as unknown rather than trusted. If the
  // model invents a fifth category, that is exactly the moment to involve a
  // person, not to guess which of the four it meant.
  const known = CATEGORIES.includes(result.category);

  const needsHuman =
    Boolean(result.needs_human) ||
    !known ||
    ALWAYS_HUMAN.includes(/** @type {any} */ (result.category));

  const confident = clampConfidence(result.confidence) >= autoThreshold;

  return needsHuman || !confident ? 'unaddressed' : 'in_progress';
}

/**
 * Coerce a confidence value into [0, 1].
 *
 * Anything non-finite becomes 0 — the pessimistic end. A NaN confidence must
 * never compare as "above threshold," and `NaN >= 0.8` is already false, but
 * relying on that is relying on a coincidence of IEEE semantics rather than on
 * an explicit decision.
 *
 * @param {unknown} n
 * @returns {number}
 */
export function clampConfidence(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/**
 * Whether a ticket may be auto-sent without human review.
 *
 * Deliberately stricter than `route`. Three independent conditions must all
 * hold, and `ALWAYS_HUMAN` is re-checked here even though `route` already
 * enforced it.
 *
 * The redundancy is intentional: this is the last gate before an email reaches a
 * customer, and it should not depend on an upstream caller having done its job.
 * A future refactor that loosens `route` must also independently loosen this.
 *
 * @param {{category: string, confidence: number, needs_human?: boolean}} result
 * @param {{autoSend?: boolean, autoThreshold?: number}} [opts]
 * @returns {boolean}
 */
export function mayAutoSend(result, opts = {}) {
  if (!opts.autoSend) return false;
  if (ALWAYS_HUMAN.includes(/** @type {any} */ (result.category))) return false;
  if (result.category !== 'auto_answerable') return false;
  if (result.needs_human) return false;
  return clampConfidence(result.confidence) >= (opts.autoThreshold ?? 0.8);
}
