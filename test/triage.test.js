/**
 * Triage tests — the fail-safe boundary.
 *
 * The central assertion here is the one the production incident taught: when the
 * classifier fails for infrastructure reasons, a ticket must STILL be produced.
 * Every test in the first block is a regression test for ten days of silently
 * dropped customer requests.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { triage, escalate, triageNote } from '../src/triage.js';

/** A classifier that always succeeds. */
const good = (overrides = {}) => async () => ({
  category: 'auto_answerable',
  confidence: 0.95,
  summary: 'Asked about refund window',
  draft_reply: 'Annual plans are refundable within 14 days.',
  needs_human: false,
  kb_gap: '',
  ...overrides,
});

/** A classifier that fails the way a real outage fails. */
const throws = (message) => async () => {
  throw new Error(message);
};

const inquiry = { id: 'inq_1', question: 'Can I get a refund?', intent: 'general' };

describe('triage — infrastructure failure must not cost the ticket', () => {
  test('a thrown API error still produces a ticket', async () => {
    const out = await triage(inquiry, throws('API 400: credit balance is too low'));

    assert.equal(out.inquiry_id, 'inq_1');
    assert.ok(out.category, 'a ticket must still be categorized');
    assert.equal(out.status, 'unaddressed', 'a failed triage must reach a human');
    assert.ok(out.triage_failed, 'the failure must be surfaced, not swallowed');
    assert.match(out.triage_failed, /credit balance/);
  });

  test('the ticket is flagged so nobody mistakes the holding message for an answer', async () => {
    const out = await triage(inquiry, throws('API 401: invalid x-api-key'));

    assert.match(out.note, /AUTOMATED TRIAGE FAILED/);
    assert.match(out.note, /not a researched answer/);
    assert.match(out.note, /credit balance/i, 'the note should point at the likely cause');
  });

  test('an infrastructure failure is NOT filed as a knowledge-base gap', async () => {
    // Filing an outage as a documentation gap sends whoever works the queue
    // hunting for missing docs instead of checking a dead API key.
    const out = await triage(inquiry, throws('ECONNRESET'));
    assert.doesNotMatch(out.note, /Knowledge-base gap/);
  });

  test('a failed triage can never be auto-sent, even with autoSend on', async () => {
    const out = await triage(inquiry, throws('API 500'), { autoSend: true, autoThreshold: 0 });
    assert.equal(out.auto_sendable, false);
  });

  test('every failure mode converges on the same safe shape', async () => {
    const failures = [
      'API 400: credit balance is too low',
      'API 401: invalid x-api-key',
      'API 429: rate limit exceeded',
      'API 529: overloaded',
      'ECONNRESET',
      'fetch failed',
    ];

    for (const f of failures) {
      const out = await triage(inquiry, throws(f));
      assert.equal(out.status, 'unaddressed', `${f} did not route to a human`);
      assert.equal(out.confidence, 0, `${f} produced a non-zero confidence`);
      assert.ok(out.draft_reply, `${f} produced no holding message`);
    }
  });
});

describe('triage — ordinary operation', () => {
  test('a confident answer produces a reviewable draft', async () => {
    const out = await triage(inquiry, good());

    assert.equal(out.status, 'in_progress');
    assert.equal(out.triage_failed, null);
    assert.match(out.draft_reply, /14 days/);
    assert.match(out.note, /Category: auto_answerable/);
  });

  test('nothing is auto-sent unless explicitly enabled', async () => {
    const out = await triage(inquiry, good());
    assert.equal(out.auto_sendable, false);
  });

  test('an account-access classification reaches a human', async () => {
    const out = await triage(
      { ...inquiry, question: 'I am locked out and cannot withdraw' },
      good({ category: 'account_access', confidence: 0.99 })
    );
    assert.equal(out.status, 'unaddressed');
    assert.equal(out.auto_sendable, false);
  });

  test('a reported knowledge gap is surfaced for aggregation', async () => {
    const out = await triage(inquiry, good({ kb_gap: 'no policy on partial-year refunds' }));
    assert.equal(out.kb_gap, 'no policy on partial-year refunds');
    assert.match(out.note, /Knowledge-base gap/);
  });

  test('an empty question is skipped rather than becoming an empty ticket', async () => {
    const out = await triage({ id: 'inq_2', question: '   ' }, good());
    assert.equal(out.skipped, 'no question');
  });

  test('a classifier returning garbage confidence cannot bypass the gate', async () => {
    const out = await triage(inquiry, good({ confidence: 99 }));
    assert.equal(out.confidence, 1, 'confidence must be clamped into range');
  });
});

describe('escalate', () => {
  test('always produces a human-routed, zero-confidence result', () => {
    const e = escalate('anything at all');
    assert.equal(e.needs_human, true);
    assert.equal(e.confidence, 0);
    assert.equal(e.category, 'unknown_question');
    assert.ok(e.draft_reply.length > 0, 'a holding message is still sent to the reviewer');
  });

  test('carries the reason through for debugging', () => {
    assert.equal(escalate('provider outage').kb_gap, 'provider outage');
  });
});

describe('triageNote', () => {
  test('a normal note reports the classification', () => {
    const note = triageNote(
      { category: 'general_support', confidence: 0.71, summary: 'Sync conflict', kb_gap: '' },
      'unaddressed'
    );
    assert.match(note, /Category: general_support/);
    assert.match(note, /Confidence: 0\.71/);
  });
});
