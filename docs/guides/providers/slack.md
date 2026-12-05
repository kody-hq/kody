---
id: provider_slack
title: Connect Slack
summary:
  Verified walkthrough for connecting Slack to Kody with a user-token Slack app,
  then calling it from `@kody/slack`.
category: provider
provider: Slack
lastVerified: 2026-08
---

# Connect Slack

Connect a Slack OAuth **user** token for the workspace to list channels and post
with the user-token helpers.

## Create a user-token Slack app

1. Confirm there is no existing **user-token** Slack connection:
   `integrationList`. A connection named `slack` that only has a bot grant does
   not count - leave it and use a distinct name such as `slack-user`.
2. Create a Slack app at <https://api.slack.com/apps> with **User Token
   Scopes**. User-token Slack uses `oauth/v2_user` + `oauth.v2.user.access`, not
   the bot-token `oauth/v2` + `oauth.v2.access`.
3. Register the redirect URI `https://kody.codes/connect/oauth`.
4. Ask the user for the **client id**. They paste the **client secret** on
   `/connect/oauth` - never in chat.
5. Open `/connect/oauth` (or `/connect/oauth?provider=slack-user` when `slack`
   is already a bot grant). Fill:
   - **Name:** `slack` when free, otherwise a distinct name
   - **Authorization URL:** `https://slack.com/oauth/v2/authorize`
   - **Token URL:** `https://slack.com/api/oauth.v2.user.access`
   - **Client ID:** the Slack app client id
   - **Client secret:** paste on the form
   - **Scopes:** comma-separated User Token Scopes
   - **PKCE:** off (confidential client)
   - **Allowed hosts:** `slack.com,files.slack.com`
6. After they authorize, `./smoke-test` on your fork of `@kody/slack` (a public
   community package from the `@kody` org) must report a user identity. A bot
   token is a failed setup, not a package bug.

See the [OAuth guide](../oauth.md) for query parameters, confidential exchange,
and reconnect behavior.

## Verify

Send `POST https://slack.com/api/auth.test` through the Slack connection. A
working user grant returns `ok: true` and `user_id`. If it returns `bot_id`
without `user_id`, reconnect the app with **User Token Scopes** before using
`@kody/slack`.

## Troubleshooting

- `invalid_auth` / `token_revoked`: reconnect with your `/connect/oauth` URL.
- Missing channels or post failures: the granted User Token Scopes do not cover
  the API method. Reconnect with a Slack app that includes them.
- `redirect_uri` mismatches: the registered redirect must be exactly
  `https://kody.codes/connect/oauth`.
- `auth.test` shows `bot_id` and no `user_id`: this is a bot token. Do not retry
  `@kody/slack` helpers. Connect a user-token Slack app instead (use a distinct
  name such as `slack-user` if `slack` is already the bot connection).

## Do not

Use [the OAuth form](#create-a-user-token-slack-app) for Slack OAuth tokens and
the client secret, not the Key form, a saved Key, or chat.
