---
id: package_app_custom_domains
title: Custom domains
summary:
  Serve an app on a domain you own. Covers which hostnames are allowed, the
  exact DNS records (DNS only, proxy off), how Kody checks status and emails
  you, and what pending, active, and needs attention mean.
category: platform
---

# Custom domains

Paid organizations (not free) can serve package apps on a hostname they own,
such as `apps.example.com`, through Cloudflare for SaaS.

| `binding_kind` | Serves                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `app`          | One app at the root (`https://apps.example.com/`). Private apps keep `kody.run` sign-in and access rules; turning internet visibility off keeps the domain, sign-in only |
| `org`          | The org's private apps at `/{package-name}` (also `/packages/{package-name}`)                                                                                            |

Several verified app bindings: the canonical URL is
[the first hostname lexically](../../packages/worker/src/package-app-custom-hostnames/lookup.ts).
Verified means hostname and certificate both active.

## Which hostnames are allowed

Refused: anything under `kody.codes`, `kody.run` or other Kody-serving domains
(keeping app code away from sign-in cookies), and `workers.dev`. Registration
and serving share the rule. Prefer a subdomain; a root domain needs CNAME
flattening or ALIAS.

## Set it up

1. **Add.** `packageAppCustomHostnameAdd` with `hostname`, `binding_kind`, and
   `package_id` for app bindings (or **Settings > Custom domains** with
   `org:write`). For a named app, pass its `kody.app` key as `app_id`; omit it
   to use the primary app. `ssl_method: "txt"` issues the certificate before
   traffic moves.
2. **Publish DNS** from `setup.records` (`type`, full `name`, `relative_name`,
   `value`). Copy from the result, not this table:

   | Type  | Name                                   | Value              | Purpose     |
   | ----- | -------------------------------------- | ------------------ | ----------- |
   | CNAME | `apps.example.com`                     | `domains.kody.run` | routing     |
   | TXT   | `_cf-custom-hostname.apps.example.com` | value from `setup` | ownership   |
   | TXT   | `_acme-challenge.apps.example.com`     | value from `setup` | certificate |

3. **DNS only.** Proxied (orange cloud) records never validate.
4. **Wait.** Kody re-checks every few minutes for the first hour, then less
   often, up to 48 hours; most go active within minutes. One
   `packageAppCustomHostnameSync` forces a check (same `setup`); do not loop.
5. **Active.** Owners get email and package **Settings** shows **Active**.

## Provider notes

- **Cloudflare:** DNS only (grey cloud).
- **GoDaddy, Namecheap, Squarespace, Porkbun, most registrars:** enter
  `relative_name` (for example `apps`).
- **Route 53, Google Cloud DNS, zone files:** the full `name`.
- **CAA records** must allow Cloudflare's certificate authorities.

## Status

`packageAppCustomHostnameList` (and add, sync, settings) shows `status`:

- `pending`: records or certificate not ready; the reason says what is awaited.
- `active`: serving.
- `needs_attention`: never active within 48 hours, or a terminal Cloudflare
  error; checks stop and owners get email. Fix DNS and sync once to resume; some
  failures need remove and re-add (the reason says).

Raw `hostname_status` and `ssl_status` remain for debugging. An active hostname
whose CNAME disappears is kept for a grace period, then removed. Remove with
`packageAppCustomHostnameDelete`.

Add, list, and sync return `app_id` on the hostname record: the named app's key,
or `null` for a primary app or org binding.

## Abuse takedown (Kody admins)

`adminPackageAppCustomHostnameRemove` with `hostname` and a `reason` (10+
characters) deletes it from Cloudflare and the database immediately and audits
admin, hostname, owner and reason. The org can re-add within limits, so pair it
with account action for ongoing abuse.
