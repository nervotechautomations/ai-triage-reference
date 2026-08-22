/**
 * Prompt construction — and the caching decision behind it.
 *
 * Pure functions returning the request body. Kept separate from the transport so
 * the cache-block structure can be asserted in tests without an API key.
 */

/**
 * Strict output shape.
 *
 * Enforced by the API rather than by parsing, so malformed output is rejected
 * before it reaches our code and the model retries against the schema.
 *
 * Note the absence of `minimum`/`maximum` on `confidence`: structured outputs
 * reject unsupported JSON Schema keywords, so the bound is applied by clamping
 * after parse instead. Discovering that cost an afternoon; it is written down
 * here so it costs nobody else one.
 */
export const TRIAGE_SCHEMA = {
  type: 'object',
  properties: {
    category: {
      type: 'string',
      enum: ['auto_answerable', 'general_support', 'account_access', 'unknown_question'],
    },
    confidence: { type: 'number' },
    summary: { type: 'string' },
    draft_reply: { type: 'string' },
    needs_human: { type: 'boolean' },
    // Asking the model to name what it could NOT answer turns out to be the most
    // valuable field here. Aggregated across tickets it becomes a ranked list of
    // documentation gaps — in the production system this is drawn from, the first
    // backfill surfaced four questions the company had no published answer for.
    // That list was worth more than the automation that produced it.
    kb_gap: { type: 'string' },
  },
  required: ['category', 'confidence', 'summary', 'draft_reply', 'needs_human', 'kb_gap'],
  additionalProperties: false,
};

export const SYSTEM_PROMPT = `You are a support triage assistant.

Classify each customer question into exactly one category:

  auto_answerable   — fully answered by the knowledge base; you can quote policy
  general_support   — a real question needing a person, but not urgent
  account_access    — the customer cannot access their account, funds, or payout
  unknown_question  — the knowledge base does not cover this

Rules:
- Ground every claim in the knowledge base. Never invent a policy, number, or
  deadline. If the knowledge base does not say it, you do not know it.
- Prefer unknown_question over a plausible guess. Being unhelpful is recoverable;
  being confidently wrong about someone's money is not.
- Set kb_gap to a short description of anything you could not answer, even when
  you answered most of the question. Leave it empty only if the knowledge base
  fully covered everything asked.
- draft_reply is written to the customer, in plain language, signed "The Team".
- confidence is your honest probability that draft_reply is correct and complete.`;

/**
 * Build the request body.
 *
 * ── ON THE CACHE BREAKPOINT ─────────────────────────────────────────────────
 *
 * System blocks render before messages and are byte-identical on every call, so
 * the whole knowledge base caches. The customer's question is the only volatile
 * part and lives in the user turn, AFTER the breakpoint. Putting anything
 * per-request ahead of the breakpoint would invalidate the cache on every call
 * and quietly cost you the entire benefit.
 *
 * ── ON THE TTL — deliberately the 5-minute default ──────────────────────────
 *
 * The API also offers a 1-hour cache, and for a document this stable that sounds
 * obviously better. It is not, at low volume:
 *
 *     a cache WRITE costs 1.25x base at 5m, but 2x at 1h
 *     the premium is only repaid by cache READS
 *
 * The system this is drawn from sees roughly 5 inquiries a day, hours apart. The
 * entry had almost always expired before the next one arrived — so a 1h TTL
 * would have paid double for a cache nobody ever read. 1h only wins at 3+
 * requests inside the same hour.
 *
 * Do not "upgrade" this without re-checking the arrival rate. It looks like an
 * obvious improvement and it is a regression under this traffic shape.
 *
 * ── ON THE MINIMUM CACHEABLE PREFIX ─────────────────────────────────────────
 *
 * Small models have a minimum cacheable prefix (4,096 tokens on the Haiku tier).
 * A knowledge base below that floor silently does not cache at all — no error,
 * just a bill. Log the usage counters and watch them; see classifier.js.
 *
 * @param {string} knowledgeBase
 * @param {{question: string, intent?: string, name?: string}} inquiry
 * @param {{model?: string, maxTokens?: number}} [opts]
 */
export function buildRequest(knowledgeBase, inquiry, opts = {}) {
  return {
    model: opts.model ?? 'claude-haiku-4-5',
    max_tokens: opts.maxTokens ?? 2048,
    output_config: {
      format: { type: 'json_schema', schema: TRIAGE_SCHEMA },
    },
    system: [
      { type: 'text', text: SYSTEM_PROMPT },
      {
        type: 'text',
        text: `<knowledge_base>\n${knowledgeBase}\n</knowledge_base>`,
        cache_control: { type: 'ephemeral' },
      },
    ],
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              `Stated intent: ${inquiry.intent || 'general'}`,
              '',
              'Their question:',
              inquiry.question,
            ].join('\n'),
          },
        ],
      },
    ],
  };
}
