# AI Support Triage — Reference Implementation

Classify inbound support questions with an LLM, draft grounded replies, and route anything uncertain to a human. **Nothing reaches a customer without a person approving it.**

```bash
git clone <this repo> && cd ai-triage-reference
npm test      # 44 tests, zero dependencies, no install needed
npm run demo  # see the routing decisions, no API key required
```

No `npm install` step. There are no dependencies — the tests use Node's built-in runner and the API call uses `fetch`.

---

## Why this exists

This is a cleaned-up reference version of a support desk I built and run in production for a financial-services company, where it triages customer inquiries against a generated knowledge base at roughly $0.03 per ticket.

It is extracted rather than copied: the production system carries a database, a dashboard, email threading, and a lot of company-specific policy. What's here is the part worth reading — **the decisions that determine whether a customer gets an automated answer**, and the error handling that decides what happens when the model is unavailable.

Two of those decisions came out of a production incident. They're the reason this repo is worth your time rather than the fifteenth "LLM classifier" example.

---

## The design

```
inquiry
   │
   ├─ classify()  ← the ONLY thing that touches the network
   │     │
   │     ├─ success ────────► category · confidence · draft · kb_gap
   │     └─ throws ─────────► escalate()  ⚠️ flagged, still a ticket
   │
   ├─ route()     ← pure. exhaustively testable. no I/O.
   │     │
   │     ├─ account_access ─────┐
   │     ├─ unknown_question ───┤
   │     ├─ low confidence ─────┼──► unaddressed   👤 a person handles this
   │     └─ needs_human ────────┘
   │     └─ confident FAQ ─────────► in_progress   📝 draft awaiting review
   │
   └─ mayAutoSend()  ← off by default; the last gate before a customer
```

The safety-critical logic lives in `src/routing.js`, which is pure functions with no imports. That's what makes the exhaustive tests below possible — no network, no key, no mocking framework.

---

## Three decisions worth explaining

### 1. Two categories can never be automated

```js
export const ALWAYS_HUMAN = ['account_access', 'unknown_question'];
```

`account_access` means somebody cannot reach their money. A model that is 0.99 confident about an account lockout still routes to a person — the cost of being wrong is somebody's money and the cost of being right is thirty seconds of a person's time. That asymmetry is the whole argument.

This isn't enforced by a config flag. It's enforced by a test that **brute-forces the input space**:

```js
test('account_access can NEVER be auto-answered — exhaustive', () => {
  for (let c = 0; c <= 1; c += 0.01) {
    for (const autoThreshold of [0, 0.1, 0.25, 0.5, 0.8, 0.99, 1]) {
      for (const needs_human of [true, false]) {
        assert.equal(route({ category: 'account_access', confidence: c, needs_human },
                           { autoThreshold }), 'unaddressed');
```

Anyone adding a "high confidence bypass" later has to make that test fail on purpose. That friction is the point.

### 2. The error boundary wraps one call, not the request

This one came from a real outage. The obvious implementation:

```js
try {
  const result = await classify(inquiry);
  const ticket = await insertTicket(inquiry, result);   // ← never runs
  return ok(ticket);
} catch (e) {
  return error(500);                                     // ← nothing persisted
}
```

That shipped. Then the API credit balance hit zero, `classify` threw, execution jumped past the ticket write, and **support requests silently vanished for ten days.** Nothing alerted, because a 500 with an empty database is indistinguishable from "nobody asked anything."

A fallback already existed — for model refusals and unparseable output. A billing error is neither. *The failure lived in a category the fallback didn't model.*

The fix moves the boundary to the one call that can fail for reasons unrelated to the inquiry:

```js
let result, infraFailure = '';
try {
  result = await classify(inquiry);
} catch (e) {
  infraFailure = String(e?.message ?? e).slice(0, 300);
  result = escalate(`automated triage unavailable — ${infraFailure}`);
}
// everything below ALWAYS runs
```

Now an outage produces a flagged human ticket instead of nothing. **A degraded ticket is recoverable; a dropped one is not.**

The rule generalizes: *wrap the call that can fail independently of the work, not the whole request.* And the deeper lesson — the system had no concept of "it's been unusually long since a ticket was created," which is the single signal that would have caught this in hours instead of days. **Monitoring the absence of expected work catches a strictly larger class of problem than monitoring errors.**

### 3. The cache TTL is the 5-minute default, deliberately

The knowledge base is static and identical on every call, so it goes in a cached system block ahead of the volatile user turn. The API also offers a 1-hour TTL, and for a stable document that sounds obviously better.

It's worse at low volume:

| | write cost | repaid by |
| --- | --- | --- |
| 5-minute TTL | 1.25× base | any read within 5 min |
| 1-hour TTL | **2× base** | reads within the hour |

The production system sees ~5 inquiries a day, hours apart. The entry had almost always expired before the next one arrived — so a 1-hour TTL would pay double for a cache nobody read. **It only wins at 3+ requests inside the same hour.**

There's a test asserting no explicit TTL is set, and the classifier logs `cache_read` / `cache_write` on every call so the assumption stays observable rather than assumed. If the knowledge base ever shrinks below the model's minimum cacheable prefix (4,096 tokens on the Haiku tier) caching silently stops — no error, just a bill.

---

## What's here

| File | |
| --- | --- |
| `src/routing.js` | The safety-critical core. Pure, no I/O, exhaustively tested. |
| `src/triage.js` | Orchestration and the error boundary. |
| `src/classifier.js` | The only module that touches the network. Injectable transport. |
| `src/prompt.js` | Request construction, cache breakpoint, output schema. |
| `src/knowledge.js` | A sample knowledge base for a fictional company. |
| `test/` | 44 tests. Safety invariants, failure modes, cache structure. |
| `examples/demo.js` | The whole pipeline, offline. |
| `examples/run-live.js` | Against the real API, if you have a key. |

---

## Things this deliberately doesn't do

Being explicit, because a reference implementation that quietly omits the hard parts is misleading:

- **No persistence.** The production system writes tickets and threads customer replies back onto them. That's a database schema, not an interesting decision.
- **No sending.** `mayAutoSend` returns a boolean; actually delivering email is a separate service behind a human, by design.
- **No retries.** A transient 429 should probably back off and retry before escalating. The production system doesn't do this either, and it should.
- **The bundled knowledge base is too short to cache.** Intentional, so the repo stays readable. Called out in `src/knowledge.js` because discovering it from a bill would be worse.

---

## Notes on grounding

The system prompt tells the model to prefer `unknown_question` over a plausible guess, and requires a `kb_gap` field describing anything it couldn't answer.

That second field turned out to be the most valuable part. Aggregated across tickets it becomes a ranked list of questions customers keep asking that the company has no published answer for. On the first production backfill it surfaced four genuine documentation gaps — **that list was worth more than the automation that produced it.**

It only exists because the classifier was asked to report its own ignorance instead of papering over it.

---

MIT licensed. Built by [Cristian Dieguez](https://www.linkedin.com/in/cristian-dieguez-127042209) · cristian@nervo-tech.com
