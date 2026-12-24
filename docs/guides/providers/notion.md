---
id: provider_notion
title: Connect Notion
summary:
  Connect through Kody's Notion app, choose pages in a workspace, and check
  access. Also covers internal tokens and registering your own OAuth app.
category: provider
provider: Notion
lastVerified: 2026-08
---

# Connect Notion

Open
[Connect Notion](https://kody.codes/connect/oauth?provider=notion-platform&platform=notion-platform)
to use Kody's built-in app. Choose your Kody workspace, continue to Notion,
check the Notion workspace and select the pages you want to share. Child pages
inherit access. Return to Kody and [verify the connection](#verify).

If you see **Reconnect**, check the account before continuing. To keep that
connection and add a new one, [use an unused connection name](../oauth.md).

The built-in link works when Kody has published and enabled the Notion app. If
you see a form for a client ID, use an internal connection token (Lane A) or
your own public OAuth connection (Lane B) below.

To change which pages you share, open
[Connect an account](https://kody.codes/connect/oauth) and reconnect the
existing Notion account. The steps below are for creating a separate connection
in your own Notion developer account.

## Before you start

Use the free [developer portal](https://app.notion.com/developers). Access is
per page; nothing is shared by default.

## Lane A: internal connection token

1. Open the Developer portal at
   [app.notion.com/developers](https://app.notion.com/developers) and create a
   connection for your workspace (type: internal).
2. In the connection's tokens section, copy the secret - it starts with `ntn_`.
3. In Notion, open each page or database Kody should reach, open the page menu
   (`...`) -> **Connections**, and add your connection. Child pages inherit
   access.

### Save the token in Kody

Save it through the account secrets page - never paste the token into chat:

```text
https://kody.codes/@<org-slug>/-/credentials/new?kind=secret&name=notionToken&description=Notion%20internal%20connection%20token&allowedHosts=api.notion.com&scope=user
```

Approve the `api.notion.com` host on the same page after saving.

## Lane B: public connection (OAuth)

1. In the Developer portal, create a **public** connection. Choose the
   installation scope carefully - it cannot be changed after creation.
2. On the **Configuration** tab, set the redirect URI to
   `https://kody.codes/connect/oauth` (a self-hosted deployment registers its
   own origin plus `/connect/oauth`) and copy the client ID and client secret.

### Connect to Kody

```text
https://kody.codes/connect/oauth?provider=notion&authorizeUrl=https%3A%2F%2Fapi.notion.com%2Fv1%2Foauth%2Fauthorize&tokenUrl=https%3A%2F%2Fapi.notion.com%2Fv1%2Foauth%2Ftoken&flow=confidential&extraAuthorizeParams=%7B%22owner%22%3A%22user%22%7D
```

For team setup add `&org=<team-slug>`
([org selection](../oauth.md#choosing-the-organization-org)).

No `tokenExchangeStyle` is needed: Kody defaults `api.notion.com` to
`basic-json` - HTTP Basic credentials with a JSON body - which is what Notion's
token endpoint expects. Kody adds `response_type=code`. Paste the client ID and
secret into the setup form, then authorize and pick the pages Kody may access.

Since June 2026, each successful authorization mints a fresh access/refresh
token pair, and re-authorizing replaces the previous tokens. Kody stores the new
pair automatically on reconnect (`/connect/oauth?provider=notion`), which is
also how you change which pages are shared.

## Verify

Set the Key's provider to `notion` for the internal lane. Through the Key or
OAuth connection fetch `https://api.notion.com/v1/users/me` with
`Notion-Version: 2026-03-11`. Include that header on every Notion request. If
both credentials match,
[pick the intended ID](../credentials.md#picking-a-credential).

## Scopes and access

Notion uses connection capabilities and a page picker. Grant only needed pages.
For a Key, edit **Connections** on the page. For OAuth, reconnect and pick pages
again. When registering your own app, limit read, update, insert and user
information capabilities in the developer portal.

## Troubleshooting

- `object_not_found` for a page you can open yourself: the page has not been
  shared with the connection. Add it via the page's **Connections** menu (Lane
  A) or reconnect and include it in the picker (Lane B).
- `401 unauthorized` on Lane B after re-authorizing elsewhere: each successful
  authorization replaces the token pair, so an older stored token stops working.
  Reconnect so Kody stores the current pair.
- `missing version` error: add the `Notion-Version` header to every request.
- Token exchange fails with `invalid_client`: Notion expects HTTP Basic
  credentials with a JSON body. Leave `tokenExchangeStyle` unset so the
  `api.notion.com` default (`basic-json`) applies.
- Installation scope wrong on a public connection: it cannot be edited after
  creation; create a new public connection instead.

## Use the `@kody/notion` package and verify (Lane B / OAuth)

Install or fork `@kody/notion` for pages, databases, and generic requests. Its
OAuth lane expects a connection named `notion`, not a `notionToken` Key. Run
`kody:@<your-org>/notion/smoke-test` and verify a page selected at consent.
