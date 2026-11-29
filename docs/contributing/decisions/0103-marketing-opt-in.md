# 0103: One general marketing opt-in replaces What's New consent

- **Status:** accepted
- **Date:** 2026-11-28
- **Amends:** [0102](./0102-whats-new-email.md)

## Decision

Kody keeps one marketing email opt-in, not one list per campaign or newsletter.
It lives on `users` as `marketing_email_opt_in` (with `_updated_at` and
`_source`), is off by default, and keeps the 0102 rules: a null timestamp means
never chosen, password signup offers an unchecked checkbox, OAuth signup stays
off, exports include every field. Confirmed `/newsletter` sign-ups without an
account are on the same list.

What's New in Kody is one marketing surface that sends to this list. It is not a
built-in capability: the site admin capabilities are
`adminMarketingRecipientList`, `adminMarketingOptInSet`,
`adminMarketingEmailSend`, and `adminMarketingDeliveryEventList`, the send kinds
are `marketing` and `marketing_confirm`, and consent changes reach packages as
`marketing.consent.changed` through `marketing_consent_outbox`. The blog and
other non-email surfaces are unaffected.

Migration `0305-marketing-email-opt-in.sql` copies every stored What's New
choice, pending outbox row, and send ledger entry. Its triggers mirror the
writes the previous Worker makes before the new one is live.
`0307-drop-whats-new-consent.sql` then drops the triggers, old columns, old
table, and old send keys. No code reads or writes the old names.
