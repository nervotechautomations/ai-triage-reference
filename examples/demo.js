/**
 * Offline demo — runs the whole pipeline with a scripted classifier.
 *
 * No API key, no network, no install. `npm run demo`.
 *
 * The point is to show the routing decisions side by side, including the two
 * that matter most: an account-access question that cannot be automated no
 * matter how confident the model is, and an infrastructure failure that still
 * produces a ticket.
 */

import { triage } from '../src/triage.js';

const SCENARIOS = [
  {
    label: 'Routine question, answered from the knowledge base',
    inquiry: { id: 'inq_1', question: 'How big can a single file be on Pro?' },
    classify: async () => ({
      category: 'auto_answerable',
      confidence: 0.96,
      summary: 'File size limit on Pro',
      draft_reply: 'On Pro and Team the maximum single file size is 50 GB.\n\nThe Team',
      needs_human: false,
      kb_gap: '',
    }),
  },
  {
    label: 'Account access — ALWAYS a human, at any confidence',
    inquiry: { id: 'inq_2', question: 'Locked out, lost my 2FA device, need my files' },
    classify: async () => ({
      category: 'account_access',
      // Note the confidence: the model is certain. It does not matter.
      confidence: 0.99,
      summary: 'Lost 2FA device, cannot access account',
      draft_reply: 'Recovery codes are the only self-service path when 2FA is lost.',
      needs_human: false,
      kb_gap: '',
    }),
  },
  {
    label: 'Outside the knowledge base — reports its own ignorance',
    inquiry: { id: 'inq_3', question: 'Do you support SOC 2 audit log export?' },
    classify: async () => ({
      category: 'unknown_question',
      confidence: 0.3,
      summary: 'Asked about SOC 2 audit log export',
      draft_reply: 'Let me check with the team and come back to you.',
      needs_human: true,
      kb_gap: 'no published policy on SOC 2 or audit log export',
    }),
  },
  {
    label: 'Low confidence — drafted, but a human decides',
    inquiry: { id: 'inq_4', question: 'If I downgrade mid-year do I get money back?' },
    classify: async () => ({
      category: 'general_support',
      confidence: 0.55,
      summary: 'Mid-cycle downgrade refund',
      draft_reply: 'Downgrades take effect at the end of the current period.',
      needs_human: false,
      kb_gap: 'unclear whether a partial refund applies on annual downgrades',
    }),
  },
  {
    label: 'THE OUTAGE — credit balance exhausted',
    inquiry: { id: 'inq_5', question: 'How do I share a folder with a password?' },
    classify: async () => {
      throw new Error('API 400: your credit balance is too low to access the API');
    },
  },
];

const BAR = '─'.repeat(74);

console.log(`\n${BAR}\n  AI TRIAGE — offline demo (no API key, no network)\n${BAR}`);

for (const s of SCENARIOS) {
  // autoSend deliberately left off, matching the production default.
  const out = await triage(s.inquiry, s.classify);

  const badge = out.status === 'unaddressed' ? '👤 HUMAN' : '📝 DRAFT ';
  console.log(`\n${badge}  ${s.label}`);
  console.log(`   Q: ${s.inquiry.question}`);
  console.log(`   → category=${out.category}  confidence=${out.confidence.toFixed(2)}  status=${out.status}`);

  if (out.kb_gap) console.log(`   → knowledge gap: ${out.kb_gap}`);
  if (out.triage_failed) console.log(`   → ⚠️  triage failed: ${out.triage_failed}`);
}

console.log(`\n${BAR}`);
console.log('  Note what did NOT happen:');
console.log('   · inq_2 was not auto-answered despite 0.99 confidence');
console.log('   · inq_5 still produced a ticket after the API threw');
console.log('   · nothing was sent to a customer — every path awaits review');
console.log(`${BAR}\n`);
