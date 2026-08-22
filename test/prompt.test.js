/**
 * Prompt tests — asserting the cache structure without an API key.
 *
 * These catch a specific silent regression: someone adds per-request context to
 * a system block, the cache breaks on every call, and nothing fails. The only
 * symptom is the bill.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { buildRequest, TRIAGE_SCHEMA, SYSTEM_PROMPT } from '../src/prompt.js';
import { KNOWLEDGE } from '../src/knowledge.js';
import { createClassifier } from '../src/classifier.js';

const inquiry = { question: 'How big can a single file be?', intent: 'general' };

describe('buildRequest — cache correctness', () => {
  test('the knowledge base carries a cache breakpoint', () => {
    const body = buildRequest(KNOWLEDGE, inquiry);
    const kbBlock = body.system.find((b) => b.text.includes('<knowledge_base>'));

    assert.ok(kbBlock, 'the knowledge base must be a system block');
    assert.deepEqual(kbBlock.cache_control, { type: 'ephemeral' });
  });

  test('no system block contains per-request content', () => {
    // The whole point of the breakpoint. Anything volatile ahead of it
    // invalidates the cache on every single call.
    const body = buildRequest(KNOWLEDGE, inquiry);
    const systemText = body.system.map((b) => b.text).join('\n');

    assert.doesNotMatch(systemText, /How big can a single file be/);
    assert.doesNotMatch(systemText, /Stated intent/);
  });

  test('the volatile question lives in the user turn, after the breakpoint', () => {
    const body = buildRequest(KNOWLEDGE, inquiry);
    const userText = body.messages[0].content.map((c) => c.text).join('\n');

    assert.match(userText, /How big can a single file be/);
  });

  test('system blocks are byte-identical across calls with different questions', () => {
    // If this ever fails, the cache is being invalidated on every request.
    const a = buildRequest(KNOWLEDGE, { question: 'first question' });
    const b = buildRequest(KNOWLEDGE, { question: 'a completely different one' });

    assert.deepEqual(a.system, b.system);
  });

  test('the default TTL is used — no explicit 1h upgrade', () => {
    // Documented in prompt.js: at low volume a 1h TTL pays a 2x write premium
    // for a cache that expires before the next request reads it.
    const body = buildRequest(KNOWLEDGE, inquiry);
    const kbBlock = body.system.find((b) => b.text.includes('<knowledge_base>'));

    assert.equal(kbBlock.cache_control.ttl, undefined, 'TTL should be the 5m default');
  });
});

describe('TRIAGE_SCHEMA', () => {
  test('constrains category to the four known values', () => {
    assert.deepEqual(TRIAGE_SCHEMA.properties.category.enum, [
      'auto_answerable',
      'general_support',
      'account_access',
      'unknown_question',
    ]);
  });

  test('forbids extra properties', () => {
    assert.equal(TRIAGE_SCHEMA.additionalProperties, false);
  });

  test('carries no unsupported JSON Schema keywords on confidence', () => {
    // Structured outputs reject min/max. Clamping happens in code instead.
    const c = TRIAGE_SCHEMA.properties.confidence;
    assert.equal(c.minimum, undefined);
    assert.equal(c.maximum, undefined);
  });

  test('requires the kb_gap field', () => {
    // Dropping this loses the gap-aggregation signal, which in production was
    // more valuable than the automation itself.
    assert.ok(TRIAGE_SCHEMA.required.includes('kb_gap'));
  });
});

describe('SYSTEM_PROMPT', () => {
  test('instructs the model to prefer ignorance over a guess', () => {
    assert.match(SYSTEM_PROMPT, /Prefer unknown_question over a plausible guess/);
  });
});

describe('createClassifier — with an injected transport', () => {
  test('parses a well-formed response', async () => {
    const classify = createClassifier(KNOWLEDGE, {
      transport: async () => ({
        stop_reason: 'end_turn',
        usage: { cache_read_input_tokens: 900, input_tokens: 40 },
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              category: 'auto_answerable',
              confidence: 0.92,
              summary: 'File size limit',
              draft_reply: '50 GB on Pro and Team.',
              needs_human: false,
              kb_gap: '',
            }),
          },
        ],
      }),
    });

    const r = await classify(inquiry);
    assert.equal(r.category, 'auto_answerable');
    assert.equal(r.confidence, 0.92);
  });

  test('a refusal becomes an escalation, not an answer', async () => {
    const classify = createClassifier(KNOWLEDGE, {
      transport: async () => ({ stop_reason: 'refusal', content: [], usage: {} }),
    });

    const r = await classify(inquiry);
    assert.equal(r.needs_human, true);
    assert.equal(r.category, 'unknown_question');
    assert.match(r.kb_gap, /refusal/);
  });

  test('truncated output becomes an escalation', async () => {
    const classify = createClassifier(KNOWLEDGE, {
      transport: async () => ({ stop_reason: 'max_tokens', content: [], usage: {} }),
    });

    const r = await classify(inquiry);
    assert.equal(r.needs_human, true);
  });

  test('unparseable output becomes an escalation, not a zero-confidence answer', async () => {
    const classify = createClassifier(KNOWLEDGE, {
      transport: async () => ({
        stop_reason: 'end_turn',
        usage: {},
        content: [{ type: 'text', text: 'I think probably 50 GB?' }],
      }),
    });

    const r = await classify(inquiry);
    assert.equal(r.category, 'unknown_question');
    assert.match(r.kb_gap, /could not be parsed/);
  });

  test('transport errors propagate — the classifier does not swallow them', async () => {
    // Catch where you can act. triage.js turns this into a human ticket; a
    // catch here would hide an outage behind a fallback.
    const classify = createClassifier(KNOWLEDGE, {
      transport: async () => {
        throw new Error('API 400: credit balance is too low');
      },
    });

    await assert.rejects(() => classify(inquiry), /credit balance/);
  });

  test('logs cache usage so the caching assumption stays observable', async () => {
    const lines = [];
    const classify = createClassifier(KNOWLEDGE, {
      log: (m) => lines.push(m),
      transport: async () => ({
        stop_reason: 'end_turn',
        usage: { cache_read_input_tokens: 1200, cache_creation_input_tokens: 0, input_tokens: 35 },
        content: [{ type: 'text', text: '{"category":"general_support","confidence":0.5,"summary":"x","draft_reply":"y","needs_human":true,"kb_gap":""}' }],
      }),
    });

    await classify(inquiry);
    assert.match(lines.join('\n'), /cache_read=1200/);
  });
});
