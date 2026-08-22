/**
 * Sample knowledge base — a fictional company.
 *
 * Deliberately invented. A reference implementation should be runnable by anyone
 * without carrying a real company's policies into a public repo, and a fictional
 * KB also makes the classifier's behavior reproducible for anyone reading along.
 *
 * In production this is GENERATED, never hand-written: a scraper pulls the
 * company's published policy pages and compiles them into a module the function
 * imports. Two properties follow from that, and both matter:
 *
 *   1. The model quotes real published policy because it is reading real
 *      published policy. "Grounded" is a property of the pipeline, not a
 *      hopeful instruction in the prompt.
 *
 *   2. There is exactly one source of truth. Two hand-maintained copies of the
 *      same facts WILL diverge — and when they do, the regenerated one is right.
 *      A test asserts the compiled artifact matches its source, because the
 *      function imports the compiled version and a stale compile deploys wrong
 *      facts with no error anywhere.
 */

export const KNOWLEDGE = `
# Northwind Cloud Storage — Customer Policy Reference

## Plans and billing

- Free: 5 GB, one device, no version history.
- Pro: $9/month or $90/year, 2 TB, five devices, 30-day version history.
- Team: $18/user/month, 5 TB pooled, unlimited devices, 180-day version history.
- Billing runs on the calendar day of signup. A failed charge retries on days
  3 and 7, then the account moves to read-only.
- Annual plans are refundable in full within 14 days of purchase. Monthly plans
  are not refundable, but cancel immediately and retain access to the end of the
  paid period.
- Changing plans mid-cycle is prorated automatically. Downgrades take effect at
  the end of the current period, never immediately.

## Storage and limits

- Maximum single file size is 50 GB on Pro and Team, 2 GB on Free.
- Deleted files remain recoverable from Trash for 30 days on all plans.
- Exceeding your storage quota puts the account in read-only mode. Existing
  files remain downloadable; new uploads are blocked until usage is under quota.
- Sync conflicts create a duplicate file suffixed "(conflicted copy)". Neither
  version is ever discarded automatically.

## Sharing

- Share links can be set to view-only or edit, and can carry an expiry date and
  a password on Pro and Team.
- Free accounts can create view-only links with no expiry and no password.
- Link recipients do not need a Northwind account.
- A shared folder counts against the storage quota of the OWNER only.

## Security

- Two-factor authentication is available on all plans via authenticator app or
  hardware key. SMS-based 2FA was retired in 2024 and is not available.
- Files are encrypted in transit and at rest. Northwind staff cannot read
  customer file contents.
- Account recovery requires access to the registered email address. If 2FA is
  enabled and the device is lost, recovery codes are the only self-service path.

## Support

- Email support on all plans, answered within one business day.
- Team plans include priority support answered within four business hours.
- Live chat is available to Team plans only, 9am-6pm ET on weekdays.
`.trim();

/**
 * Word count, exposed so the caching threshold can be reasoned about.
 *
 * ⚠️ This sample KB is intentionally SHORT — a few hundred tokens — so the repo
 * stays readable. That is well below the 4,096-token minimum cacheable prefix on
 * the Haiku tier, which means running this against the real API will NOT cache.
 *
 * That is fine for a demo and would be a bug in production. The distinction is
 * worth stating rather than quietly leaving for someone to discover on a bill:
 * a real deployment of this pattern needs a KB comfortably above the floor, and
 * the usage log in classifier.js is how you confirm it.
 */
export const KNOWLEDGE_WORDS = KNOWLEDGE.split(/\s+/).length;
