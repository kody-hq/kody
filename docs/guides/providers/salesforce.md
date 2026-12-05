---
id: provider_salesforce
title: Connect Salesforce
summary:
  Verified connect walkthrough for Salesforce: bring-your-own Connected App
  or External Client App, the exact /connect/oauth callback, production vs
  sandbox login hosts, scopes, prefilled connect links, and a smoke test.
category: provider
provider: Salesforce
lastVerified: 2026-08
---

# Connect Salesforce

Create a Connected App or External Client App in each Salesforce org. Keep
production and sandbox connections separate.

## Before you start

You need app-creation rights (typically system admin) in each Salesforce org.
See [OAuth](../oauth.md) and
[@kody/salesforce](https://kody.codes/@kody/salesforce).

## Create a Connected App or External Client App

Salesforce Setup offers both **Connected Apps** and **External Client Apps**.
Either works. Enable OAuth and treat the consumer key / consumer secret as a
confidential web app.

1. In Salesforce Setup, open **App Manager** (Connected App) or **External
   Client App Manager** and create a new app with OAuth enabled.
2. Set the callback / redirect URI to exactly `https://kody.codes/connect/oauth`
   (a self-hosted deployment registers its own origin plus `/connect/oauth`).
   Matching is exact - a trailing slash or `heykody.dev` host fails.
3. Select OAuth scopes that include `api`, `refresh_token`, and
   `offline_access`. Add more only when a workflow needs them.
4. Copy the consumer key (client ID) and consumer secret (client secret). Paste
   those into Kody's `/connect/oauth` setup form, not into chat.

Production orgs authorize at `login.salesforce.com`. Sandboxes authorize at
`test.salesforce.com`. Using the wrong host looks like a broken client, not a
wrong org.

## Connect to Kody

Open the production link while signed in:

```text
https://kody.codes/connect/oauth?provider=salesforce&authorizeUrl=https%3A%2F%2Flogin.salesforce.com%2Fservices%2Foauth2%2Fauthorize&tokenUrl=https%3A%2F%2Flogin.salesforce.com%2Fservices%2Foauth2%2Ftoken&apiBaseUrl=https%3A%2F%2Flogin.salesforce.com&scopes=api%20refresh_token%20offline_access&flow=confidential&allowedHosts=login.salesforce.com%2C*.salesforce.com%2C*.force.com%2C*.my.salesforce.com
```

For team setup add `&org=<team-slug>`
([org selection](../oauth.md#choosing-the-organization-org)).

Keep the wildcard API hosts to follow the org's instance URL.

For a sandbox, replace every `login.salesforce.com` with `test.salesforce.com`
in `authorizeUrl`, `tokenUrl`, `apiBaseUrl`, and `allowedHosts`. Use a distinct
`provider` name such as `salesforce-sandbox` so it does not overwrite the
production connection.

Paste the consumer key and secret into the setup form, then authorize as a user
who can see the data the workflow needs.

## More than one org

Each org is its own Kody integration. Give production, sandbox, and extra orgs
different `provider` values (`salesforce`, `salesforce-sandbox`,
`salesforce-eu`). The package helpers take `integrationName` so a call targets
that connection instead of the default `salesforce` name.

## Verify

Fork `@kody/salesforce` and invoke `kody:@<your-org>/salesforce/smoke-test`;
pass `integrationName` if the connection is not named `salesforce`. A successful
test confirms OAuth without printing profile data. Then use `./query`,
`./describe-sobject`, `./request`, or `./triage-error`.

## Scopes

Use space-delimited `api refresh_token offline_access`. Add scopes and reconnect
only when needed; missing refresh scopes prevents renewal.

## Troubleshooting

- Redirect URI mismatch: the Connected App / External Client App callback must
  be exactly `https://kody.codes/connect/oauth`. Do not register `heykody.dev` -
  production callback and connect URLs are on `kody.codes`.
- Sandbox authorize or token errors: the connect URL still points at
  `login.salesforce.com`. Rebuild it with `test.salesforce.com` and a distinct
  integration name.
- No refresh token after a successful connect: the app is missing
  `refresh_token` and `offline_access`, or the user previously authorized a
  narrower grant. Add the scopes, revoke the old grant in Salesforce if needed,
  and reconnect.
- API calls fail against `login.salesforce.com` or `test.salesforce.com` after
  connect: those are login hosts, not the org instance. Salesforce returns an
  instance URL (for example `*.my.salesforce.com`) from userinfo; the package
  follows that URL. Keep the wildcard hosts from the connect link so
  `createAuthenticatedFetch` can reach the instance.
- `invalid_client` / secret errors: confirm the consumer secret is current and
  that `flow=confidential` is set. Rotate the secret in Salesforce and reconnect
  if it was regenerated.

After you are connected, fork
[@kody/salesforce](https://kody.codes/@kody/salesforce) and use your copy for
identity, SOQL, sObject metadata, and confirmed record changes.
