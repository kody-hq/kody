---
id: provider_spotify
title: Connect Spotify
summary:
  Verified walkthrough for connecting Spotify to Kody: dashboard app
  creation, the Development Mode Premium requirement and endpoint limits in
  force since February 2026, the PKCE public-client connect link, listening
  and playback scopes, and a profile smoke test.
category: provider
provider: Spotify
lastVerified: 2026-08
---

# Connect Spotify

Use your own Spotify app and PKCE. Check Premium and Development Mode limits
first; playback also requires an active device.

## Before you start

Use [Development Mode](#costs-and-limits) for personal apps.

### Costs and limits

The owner needs Premium. Up to 25 client IDs share one quota.
[Development Mode excludes some endpoints](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide);
Extended Quota is for organizations with at least 250k monthly active users.
Refresh tokens expire six months after initial consent.

## Create the app

In the [Spotify developer dashboard](https://developer.spotify.com/dashboard),
create a **Web API** app. Register `https://kody.codes/connect/oauth` (or the
deployment's HTTPS origin plus `/connect/oauth`), not localhost. Copy Client ID;
PKCE does not need a secret. Use **User Management** for other users (maximum
five); the owner can authorize without an entry.

## Connect to Kody

`flow=pkce` is Kody's default, so the link needs no flow parameter and no client
secret:

```text
https://kody.codes/connect/oauth?provider=spotify&authorizeUrl=https%3A%2F%2Faccounts.spotify.com%2Fauthorize&tokenUrl=https%3A%2F%2Faccounts.spotify.com%2Fapi%2Ftoken&scopes=user-read-recently-played%20user-read-playback-state%20user-library-read&allowedHosts=api.spotify.com
```

For team setup add `&org=<team-slug>`
([org selection](../oauth.md#choosing-the-organization-org)).

Paste the client ID into the setup form, then authorize.

Access tokens last one hour. Refresh responses may rotate the refresh token or
omit it (keep using the existing one when omitted) - Kody's token refresh
handles both cases automatically. Refresh tokens hard-expire six months after
the original authorization regardless of use.

## Verify

Fetch `https://api.spotify.com/v1/me` through the connected Spotify credential
and check the returned profile.

## Scopes

Space-delimited. Start with the read tier:

- Minimal read-mostly tier: `user-read-recently-played`,
  `user-read-playback-state`, `user-read-currently-playing`,
  `user-library-read`, `playlist-read-private`, `user-top-read`. These cover
  listening history, current playback, saved tracks, private playlists, and top
  artists/tracks.
- Fuller tier: add `user-modify-playback-state` to control playback (play,
  pause, skip, queue). Playback control acts on your real devices, so only add
  it when you actually want Kody driving the speakers.

Changing scopes means reconnecting: `/connect/oauth?provider=spotify` with a new
`scopes` value re-runs consent.

## Troubleshooting

- `INVALID_CLIENT: Invalid redirect URI`: the dashboard redirect URI must be
  exactly `https://kody.codes/connect/oauth`. Spotify rejects `localhost` and
  any non-HTTPS URI.
- `403 User not registered in the Developer Dashboard`: someone other than the
  app owner tried to authorize a Development Mode app. Add them under **User
  Management** (max 5) or have them create their own app.
- `403` on a specific endpoint that works elsewhere: that endpoint may be
  unavailable in Development Mode; check the February 2026 migration guide.
- App suddenly failing across the board: check that the app owner's Premium
  subscription is active - Development Mode requires it.
- `401` after roughly an hour in a long-running script: access tokens expire
  hourly. Use `createAuthenticatedFetch`, which refreshes automatically, instead
  of caching a raw token.
- `invalid_grant` on refresh about six months after connecting: the refresh
  token reached its six-month lifetime (measured from the original
  authorization, not the last refresh). Reconnect at
  `/connect/oauth?provider=spotify` to start a fresh six-month window.

## Use a helper package and verify

Search Community for `spotify`. Review and fork a matching helper; there is no
official `@kody/spotify` package. Use a connection named `spotify` if the helper
expects that default. Remove unused second-account wiring, test library or
search, and activate a device before testing playback.
