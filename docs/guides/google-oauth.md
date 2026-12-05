---
id: google_oauth
title: Google OAuth walkthrough
summary:
  Interactive transcript of a coding agent walking a naive user through
  Google OAuth for Gmail inbox reading: official guides first, one
  console step at a time, prefilled /connect/oauth, refuse secrets in
  chat, then a Gmail profile smoke test.
category: platform
---

# Google OAuth walkthrough

For Gmail read access, register a Google Cloud OAuth app you own and connect it
at `/connect/oauth`. Follow [Google provider setup](./providers/google.md) for
exact scopes and links. Add credentials in the form, never in chat. The goal is
a working `gmail.readonly` integration, not a package.

## The loop

1. **Ask for inbox access.** The user wants Kody to read Gmail for invoices (for
   example from Acme) and does not know the steps.
2. **Look up the guides.** Search for Google / Gmail / OAuth, then open
   `guide:provider_google`, `guide:oauth`, and `guide:integration_bootstrap`.
3. **Walk the console.** Create the OAuth client in Google Cloud and Google Auth
   Platform one step at a time: project, enable Gmail API, branding and External
   audience, Web client with redirect `https://kody.codes/connect/oauth`, Data
   Access scope `https://www.googleapis.com/auth/gmail.readonly`, test user
   while Testing, then Publish to Production so refresh tokens are not limited
   to seven days.
4. **Connect on Kody.** Send a prefilled `/connect/oauth` URL (confidential,
   `gmail.readonly`, `gmail.googleapis.com`, `access_type=offline`,
   `prompt=consent`). Paste client ID and secret only on that form. Refuse any
   secret pasted in chat.
5. **Smoke-test.** After authorize, call `createAuthenticatedFetch('google')`
   against `https://gmail.googleapis.com/gmail/v1/users/me/profile`. Later
   reconnects can use `/connect/oauth?provider=google` alone.

## When to load this guide

Load `google_oauth` when someone wants a teaching walkthrough of Google OAuth
for Gmail inbox reading, or when an agent should see how to coach a user through
the console without inventing steps. For the authoritative console checklist,
load `provider_google`. For the generic OAuth path, load `oauth`. For ordering
before packages, load `integration_bootstrap`. For drafts the agent must not
send (Google has no drafts-only scope), load `locked_gmail_drafts`.
