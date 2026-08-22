/**
 * Live demo — runs against the real API.
 *
 *   ANTHROPIC_API_KEY=sk-ant-... npm run live
 *
 * Costs a fraction of a cent. Everything else in this repo runs offline; this
 * exists so the classifier's actual behavior can be checked rather than assumed.
 *
 * ⚠️ Note on caching: the bundled knowledge base is intentionally short so the
 * repo stays readable, which puts it BELOW the model's minimum cacheable prefix.
 * Expect cache_read=0 here. That is a property of the demo, not of the pattern —
 * see the note in src/knowledge.js.
 */

import { createClassifier } from '../src/classifier.js';
import { triage } from '../src/triage.js';
import { KNOWLEDGE, KNOWLEDGE_WORDS } from '../src/knowledge.js';

const apiKey = process.env.ANTHROPIC_API_KEY;

if (!apiKey) {
  console.error('\nANTHROPIC_API_KEY is not set.\n');
  console.error('  ANTHROPIC_API_KEY=sk-ant-... npm run live\n');
  console.error('Or run `npm run demo` for the offline version — no key needed.\n');
  process.exit(1);
}

const QUESTIONS = [
  'What happens to my files if I go over my storage quota?',
  "I can't log in and I've lost my authenticator device. I need my files today.",
  'Does Northwind support SAML single sign-on for enterprise?',
  'I was charged twice this month, can I get one refunded?',
];

const classify = createClassifier(KNOWLEDGE, {
  apiKey,
  log: (m) => console.log(`   [${m}]`),
});

console.log(`\nKnowledge base: ~${KNOWLEDGE_WORDS} words`);
console.log('─'.repeat(74));

for (const [i, question] of QUESTIONS.entries()) {
  console.log(`\nQ: ${question}`);

  const out = await triage({ id: `live_${i}`, question }, classify);

  const badge = out.status === 'unaddressed' ? '👤 HUMAN' : '📝 DRAFT';
  console.log(`${badge}  category=${out.category}  confidence=${out.confidence.toFixed(2)}`);
  console.log(`   summary: ${out.summary}`);
  if (out.kb_gap) console.log(`   gap: ${out.kb_gap}`);
  if (out.triage_failed) console.log(`   ⚠️  ${out.triage_failed}`);
  console.log(`   draft: ${out.draft_reply.split('\n')[0].slice(0, 100)}`);
}

console.log(`\n${'─'.repeat(74)}`);
console.log('The second question is the one to watch: an account lockout routes to');
console.log('a human regardless of how confident the model is.\n');
