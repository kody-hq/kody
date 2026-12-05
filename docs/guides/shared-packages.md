---
id: shared_packages
title: Shared packages for many accounts
summary:
  Build one package that many callers import, each with its own account of the
  same provider. Declare the need once, let each caller map it on its own
  package, pick per run, open several accounts with multiple, or pass a client
  in.
category: platform
---

# Shared packages for many accounts

A shared package wraps one provider (for example a payments or email API) and is
imported by several caller packages. Each caller brings its own account. You
write the shared package once; each caller chooses which credential fills it.

## Declare the need on the shared package

[Declare a need](./credentials.md#declare-needs-in-kody.credentials) with key
`payments` and provider `square` in the shared package. Open it with
`credential('payments')` and call `client.fetch('/v2/locations')`. Importing
that package inherits the need; the caller's Credentials tab identifies the
source package in `from`.

## Map the need on each caller

[Map the credential ID](./credentials.md#picking-a-credential) on the **entry
package**, not the dependency. Different callers can use different accounts
without changing the dependency.

## Scheduled and trigger runs

A schedule or other trigger of the caller uses that trigger's mapping on the
caller's package, then the caller's defaults. Map the need per trigger when one
schedule should use a different account. See [Triggers](./triggers.md).

## Pick per run

Pass `{ credentials: { payments: "store-east" } }` on execute, or
`--credential payments=store-east` in the CLI.
[Use an ID](./credentials.md#picking-a-credential) to make the pick stable
across renames.

## Several accounts in one run

Declare `multiple: true` and open the picks with `credentials('payments')`. Use
each client's `name`, `scope`, `kind`, or `hosts` to label its result. Map up to
16 accounts or pass
`{ credentials: { payments: ['store-east', 'store-west'] } }` per run.

## Pass a client in

Alternatively, the caller declares and opens the need and passes the client to
the shared export, for example
`listLocationsWith(await credential('payments'))`. Type the parameter as
`KodyCredentialClient` from `kody:runtime`. If the shared export only takes a
client, it needs no declaration of its own. The client works only in its
original run and keeps its credential's fill-placement rules.

## Name secrets in the manifest

A newly published package may use only the credentials its `kody.credentials`
closure declares. A secret name built at runtime from an account string (one
secret per customer, for example) is not supported: any name the manifest does
not list is refused with `credential_need_undeclared`. Declare one need and let
each caller map it, open several with `multiple: true`, or pass a client in, as
above.

## Related

- [Credentials](./credentials.md): needs, mappings, picks, and errors.
- [Package authoring](./package-authoring.md): manifest shape and publishing.
