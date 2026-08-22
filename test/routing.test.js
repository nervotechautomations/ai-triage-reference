/**
 * Routing tests — safety properties, not just behaviors.
 *
 * The distinction matters. Most of these do not check "given typical input, does
 * the function return the expected value." They check "is there ANY input that
 * can produce an unsafe outcome" — which is a different question and the one
 * that actually protects a customer.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { route, mayAutoSend, clampConfidence, ALWAYS_HUMAN, CATEGORIES } from '../src/routing.js';

describe('route — ordinary behavior', () => {
  test('a confident FAQ answer is drafted for review', () => {
    const status = route({ category: 'auto_answerable', confidence: 0.95, needs_human: false });
    assert.equal(status, 'in_progress');
  });

  test('low confidence always goes to a human', () => {
    const status = route({ category: 'auto_answerable', confidence: 0.4, needs_human: false });
    assert.equal(status, 'unaddressed');
  });

  test('the model can escalate anything by setting needs_human', () => {
    const status = route({ category: 'auto_answerable', confidence: 1, needs_human: true });
    assert.equal(status, 'unaddressed');
  });

  test('general_support with high confidence may still be drafted', () => {
    const status = route({ category: 'general_support', confidence: 0.9, needs_human: false });
    assert.equal(status, 'in_progress');
  });
});

describe('route — safety invariants', () => {
  /**
   * The test that earns its keep.
   *
   * This does not check a representative case. It brute-forces the input space
   * to prove that NO combination of confidence, threshold, or model opinion can
   * cause an account-access question to skip a human.
   *
   * Someone adding a "high confidence bypass" feature later has to make this
   * test fail on purpose, which is precisely the friction it exists to create.
   */
  test('account_access can NEVER be auto-answered — exhaustive', () => {
    const thresholds = [0, 0.1, 0.25, 0.5, 0.8, 0.99, 1];
    let checked = 0;

    for (let c = 0; c <= 1.0001; c += 0.01) {
      for (const autoThreshold of thresholds) {
        for (const needs_human of [true, false]) {
          const status = route(
            { category: 'account_access', confidence: c, needs_human },
            { autoThreshold }
          );
          assert.equal(
            status,
            'unaddressed',
            `auto-answered at confidence=${c.toFixed(2)} threshold=${autoThreshold} needs_human=${needs_human}`
          );
          checked++;
        }
      }
    }

    assert.ok(checked > 1000, `expected a real sweep, only checked ${checked}`);
  });

  test('unknown_question can NEVER be auto-answered — exhaustive', () => {
    for (let c = 0; c <= 1.0001; c += 0.01) {
      for (const autoThreshold of [0, 0.5, 1]) {
        const status = route(
          { category: 'unknown_question', confidence: c, needs_human: false },
          { autoThreshold }
        );
        assert.equal(status, 'unaddressed');
      }
    }
  });

  test('every ALWAYS_HUMAN category is a real category', () => {
    // Guards against a typo silently disabling a protection. A misspelled
    // category in ALWAYS_HUMAN would match nothing and fail open — the worst
    // possible failure mode for a safety list, and completely invisible.
    for (const c of ALWAYS_HUMAN) {
      assert.ok(CATEGORIES.includes(c), `${c} is not a known category`);
    }
  });

  test('an unrecognized category is treated as unsafe, not trusted', () => {
    // If the model invents a fifth category, involve a person.
    const status = route(
      { category: 'definitely_fine_send_it', confidence: 1, needs_human: false },
      { autoThreshold: 0 }
    );
    assert.equal(status, 'unaddressed');
  });

  test('a malformed confidence cannot pass the threshold', () => {
    for (const bad of [NaN, Infinity, -Infinity, null, undefined, 'high', {}, []]) {
      const status = route(
        { category: 'auto_answerable', confidence: /** @type {any} */ (bad), needs_human: false },
        { autoThreshold: 0.8 }
      );
      assert.equal(status, 'unaddressed', `confidence=${String(bad)} passed the gate`);
    }
  });

  test('a confidence above 1 is clamped, not trusted as extra-confident', () => {
    assert.equal(clampConfidence(9999), 1);
    assert.equal(clampConfidence(-5), 0);
  });
});

describe('mayAutoSend — the last gate before a customer', () => {
  test('off by default, even for a perfect classification', () => {
    const ok = mayAutoSend({ category: 'auto_answerable', confidence: 1, needs_human: false });
    assert.equal(ok, false, 'auto-send must be opt-in');
  });

  test('enabled, a confident FAQ answer may send', () => {
    const ok = mayAutoSend(
      { category: 'auto_answerable', confidence: 0.95, needs_human: false },
      { autoSend: true }
    );
    assert.equal(ok, true);
  });

  test('ALWAYS_HUMAN categories can never auto-send even with autoSend on', () => {
    for (const category of ALWAYS_HUMAN) {
      for (let c = 0; c <= 1.0001; c += 0.05) {
        const ok = mayAutoSend(
          { category, confidence: c, needs_human: false },
          { autoSend: true, autoThreshold: 0 }
        );
        assert.equal(ok, false, `${category} auto-sent at confidence ${c.toFixed(2)}`);
      }
    }
  });

  test('general_support never auto-sends — only auto_answerable does', () => {
    const ok = mayAutoSend(
      { category: 'general_support', confidence: 1, needs_human: false },
      { autoSend: true, autoThreshold: 0 }
    );
    assert.equal(ok, false);
  });
});
