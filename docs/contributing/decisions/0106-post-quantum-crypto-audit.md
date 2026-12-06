# 0106: Post-quantum cryptography audit and migration plan

- **Status:** proposed (audit and plan; nothing in this record is implemented)
- **Date:** 2026-12-05

## Context

A cryptographically relevant quantum computer (CRQC) breaks the asymmetric
primitives Kody relies on (RSA, ECDSA, ECDH, Ed25519, X25519) through Shor's
algorithm. It only weakens symmetric ciphers, MACs, and hashes through Grover's
algorithm, which roughly halves their security level (AES-256 and HMAC-SHA-256
keep about 128 bits). Two failure modes matter:

- **Harvest now, decrypt later (HNDL).** Anything encrypted under an asymmetric
  key exchange today can be recorded and decrypted once a CRQC exists. This is
  urgent for confidentiality (TLS sessions, sealed boxes, Web Push payloads).
- **Future forgery.** Signatures cannot be harvested, but a CRQC lets an
  attacker mint new signatures from a public key. This matters at the moment a
  CRQC exists, and most for long-lived trust anchors that are hard to rotate
  (pinned roots in shipped CLIs, archived backup manifests).

This record inventories every crypto use in this repository and in the
dependencies that carry Kody security. It was written from a source scan of
`main`, a read of the relevant dependency code, and runtime probes (see
[Platform support](#platform-support)). No production data was read. Counts are
of first-party non-test source files.

| Scan                                                                               | Files |
| ---------------------------------------------------------------------------------- | ----- |
| `crypto.subtle.*`, `createHmac`, `createHash`, `createCipheriv`, `timingSafeEqual` | 157   |
| HMAC                                                                               | 31    |
| AES-GCM                                                                            | 8     |
| `getRandomValues` / `randomUUID` / `randomBytes`                                   | 241   |
| `Math.random` (worker, shared, cli)                                                | 9     |
| First-party ML-KEM, ML-DSA, SLH-DSA, Kyber, or Dilithium                           | 0     |

## Platform support

Probed directly on the toolchain this repository pins:

| Runtime                                                    | Ed25519 / X25519 | ML-DSA-65                                      | ML-KEM-768 |
| ---------------------------------------------------------- | ---------------- | ---------------------------------------------- | ---------- |
| `workerd` 1.20261001.1, WebCrypto `generateKey`            | yes              | no ("Unrecognized key generation algorithm")   | no         |
| `workerd` 1.20261001.1, `node:crypto` with `nodejs_compat` | yes              | no (type must be rsa, ec, ed25519, x25519, dh) | no         |
| Node 26.14 (OpenSSL 3.5.9), WebCrypto and `node:crypto`    | yes              | yes                                            | yes        |

- **Cloudflare Workers.** No ML-DSA or ML-KEM through WebCrypto or `node:crypto`
  in the pinned runtime. The binary contains BoringSSL strings for
  `X25519MLKEM768` and ML-DSA, so the TLS stack has them, but no API exposes
  them to Worker code. Every Worker or Durable Object signature or key exchange
  is blocked on workerd exposing ML-DSA and ML-KEM (or on shipping a pure-JS
  implementation, see [Decisions for Kent](#decisions-for-kent)).
- **Cloudflare edge TLS.** Cloudflare negotiates hybrid `X25519MLKEM768` with
  clients that offer it, for its zones and custom hostnames. That covers
  browsers and Electron (Chromium) talking to `kody.codes` and package app
  hosts. Server certificates stay ECDSA or RSA: no public WebPKI CA issues
  ML-DSA certificates yet, so TLS authentication stays classical everywhere.
  Whether Worker `fetch()` subrequests to third-party origins offer hybrid key
  exchange is Cloudflare's choice and must be confirmed per Cloudflare's
  post-quantum docs before Kody claims it.
- **Node.** OpenSSL 3.5 offers `X25519MLKEM768` in its default TLS key shares.
  Official Node builds bundle OpenSSL 3.5 from Node 22.20 and Node 24.5 (Node
  22.20.0 and 24.5.0 release notes); Node 22.19 and Node 24.0 through 24.4
  bundle OpenSSL 3.0. Builds that link an external OpenSSL get whatever that
  library offers. ML-DSA and ML-KEM in WebCrypto and `node:crypto` arrive in
  Node 24.7; Node 22 exposes neither. The CLI declares `engines.node >=22.19`,
  so CLI and daemon TLS is classical on Node 22.19, Node 24.0 through 24.4, and
  builds linked to an OpenSSL older than 3.5, and can negotiate hybrid key
  exchange with default groups on official Node 22.20+ and 24.5+ builds.
- **Electron.** The desktop app pins Electron 45 (Chromium), which offers hybrid
  TLS by default.
- **JOSE / OIDC / OAuth.** ML-DSA for JWS and COSE is still IETF draft work.
  External issuers Kody verifies (GitHub Actions OIDC, Cloudflare Access, OIDC
  webhook senders) sign with RSA or ECDSA. No relying party Kody serves can
  verify an ML-DSA ID token today.
- **WebAuthn.** Authenticators and the WebAuthn registry offer ES256, RS256, and
  EdDSA. No deployed post-quantum passkey algorithm exists.
- **Web Push.** RFC 8291 and RFC 8292 fix ECDH P-256 and ECDSA P-256. No
  post-quantum profile exists.
- **GitHub, npm, Apple, Microsoft.** GitHub's secrets API requires an X25519
  sealed box. npm provenance (Sigstore) and Apple and Windows code signing are
  ECDSA or RSA. All vendor controlled.

## Inventory

Legend: **S** = Shor-breakable asymmetric, **G** = Grover-weakened symmetric or
hash (still adequate at 256-bit keys), **HNDL** = harvest-now-decrypt-later
exposure (yes, no, or n/a for signatures).

### TLS

| Item                      | Where                                                                                                                                         | Protects                                                          | Class                      | HNDL                                             | Notes                                                                                                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edge termination          | Cloudflare (no first-party code)                                                                                                              | All browser, CLI, desktop, MCP, webhook traffic to Kody hosts     | S (key exchange and certs) | yes, unless the client negotiates hybrid         | Hybrid when the client offers it                                                                                                                                                            |
| Worker subrequests        | `fetch()` in Workers and DOs                                                                                                                  | Provider APIs, OAuth token endpoints, MCP upstreams, webhooks out | S                          | yes                                              | Cloudflare-controlled; confirm                                                                                                                                                              |
| CLI and daemon client TLS | [capability-proxy.ts](../../../packages/cli/src/capability-proxy.ts), [tls-errors.ts](../../../packages/cli/src/tls-errors.ts) (Node, undici) | CLI tokens, ECP frames, capability proxy                          | S                          | yes below OpenSSL 3.5 (Node 22.19, 24.0 to 24.4) | Custom CA via `NODE_EXTRA_CA_CERTS`, `--use-system-ca`, or explicit CA. The `rejectUnauthorized: false` probe only classifies failures and reads `socket.authorized`; it carries no traffic |
| mTLS, certificate pinning | none found                                                                                                                                    | n/a                                                               | n/a                        | n/a                                              | Cloudflare API Shield types appear only in generated declarations                                                                                                                           |

### JWT, JWS, and OIDC

| Item                                                                     | Where                                                                                                                        | Protects                                           | Class                  | HNDL          |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------- | ------------- |
| Kody OIDC issuer (RS256, PKCS#8, one `kid`)                              | [oidc/keys.ts](../../../packages/worker/src/oidc/keys.ts), [oidc/id-token.ts](../../../packages/worker/src/oidc/id-token.ts) | ID tokens relying parties trust                    | S                      | n/a (forgery) |
| OAuth provider access tokens and client assertions (RS256, ES256 verify) | `@cloudflare/workers-oauth-provider` plus [its patch](../../../patches/@cloudflare+workers-oauth-provider+1.2.1.patch)       | MCP and API OAuth clients                          | S                      | n/a           |
| Secret JWT signing (RS, PS, ES, EdDSA, HS families)                      | [jwt-signing.ts](../../../packages/worker/src/mcp/capabilities/secrets/jwt-signing.ts)                                       | User-held signing credentials for third-party APIs | S (asymmetric), G (HS) | n/a           |
| Inbound OIDC webhook verification (RS256, ES256)                         | [webhooks/oidc-jwt.ts](../../../packages/worker/src/webhooks/oidc-jwt.ts)                                                    | Webhook sender identity                            | S                      | n/a           |
| Cloudflare Access JWT verification (RSA)                                 | [backup-control-plane/access-auth.ts](../../../packages/backup-control-plane/access-auth.ts)                                 | Backup control-plane operator access               | S                      | n/a           |

### Webhooks

| Item                                                                 | Where                                                                                                                                                                                                         | Class | Notes                                               |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------- |
| URL secrets (random, stored as SHA-256, constant-time compare)       | [webhooks/crypto.ts](../../../packages/worker/src/webhooks/crypto.ts)                                                                                                                                         | G     | Adequate                                            |
| HMAC-SHA256 with rotation, legacy HMAC-SHA1 for senders that need it | [webhooks/crypto.ts](../../../packages/worker/src/webhooks/crypto.ts), [hmac-rotation.ts](../../../packages/worker/src/webhooks/hmac-rotation.ts), [types.ts](../../../packages/worker/src/webhooks/types.ts) | G     | HMAC-SHA1 is still a sound MAC; not a quantum issue |
| OIDC JWT senders                                                     | see JWT table                                                                                                                                                                                                 | S     | Blocked on issuers                                  |
| Standard Webhooks outbound signatures (HMAC-SHA256)                  | [events/subscriptions-repo.ts](../../../packages/worker/src/mcp/events/subscriptions-repo.ts)                                                                                                                 | G     | Adequate                                            |

### Encryption at rest and key wrapping

| Item                                                    | Where                                                                                                                                                                   | Primitive                                                                                  | Class | HNDL                                                                                                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----- | --------------------------------------------------------------------------------------------------------- |
| Secret store, sealed OAuth storage, 2FA secrets         | [mcp/secrets/crypto.ts](../../../packages/worker/src/mcp/secrets/crypto.ts), [sealed-oauth-storage.ts](../../../packages/worker/src/mcp-client/sealed-oauth-storage.ts) | AES-256-GCM, key = SHA-256(`SECRET_STORE_KEY`, purpose), context AAD, versioned ciphertext | G     | no while `SECRET_STORE_KEY` stays secret                                                                  |
| Sealed integration tokens                               | [sealed-token.ts](../../../packages/worker/src/credentials/sealed-token.ts)                                                                                             | HKDF-SHA-256 to AES-256-GCM                                                                | G     | no                                                                                                        |
| Pending-signup provider tokens in cookies               | [oauth-pending-signup.ts](../../../packages/worker/src/app/oauth-pending-signup.ts)                                                                                     | AES-GCM inside a signed cookie                                                             | G     | no                                                                                                        |
| OAuth provider grants and transactions                  | `@cloudflare/workers-oauth-provider`                                                                                                                                    | AES-GCM keyed from 256-bit random handles, SHA-256 lookups                                 | G     | no                                                                                                        |
| `SECRET_STORE_KEY` escrow                               | [seal-escrow.ts](../../../tools/disaster-recovery/seal-escrow.ts), [access-and-escrow.md](../disaster-recovery/access-and-escrow.md)                                    | PBKDF2-SHA-256 600,000 iterations, AES-256-GCM                                             | G     | no; strength rests on the passphrase                                                                      |
| CLI execution-context keystore                          | [keystore.ts](../../../packages/cli/src/execution-context/keystore.ts)                                                                                                  | scrypt, AES-256-GCM                                                                        | G     | no                                                                                                        |
| CLI API token store                                     | [api-token-store.ts](../../../packages/cli/src/api-token-store.ts), [keyring-entry.ts](../../../packages/cli/src/keyring-entry.ts) via `@napi-rs/keyring`               | OS keychain, 0600 file fallback                                                            | n/a   | no                                                                                                        |
| Sealed box for provider body placement (GitHub secrets) | [sealed-box.ts](../../../packages/worker/src/credentials/sealed-box.ts) via `@stablelib/nacl`, `@stablelib/x25519`, `@noble/hashes`                                     | X25519, XSalsa20-Poly1305, BLAKE2b nonce                                                   | **S** | **yes**: secret values encrypted to the recipient key                                                     |
| Preview rehearsal credentials                           | [seal.ts](../../../tools/preview-rehearsal/seal.ts), [preview-rehearsal.yml](../../../.github/workflows/preview-rehearsal.yml)                                          | RSA-OAEP (SHA-256) wrapping an AES-256-GCM key                                             | **S** | **yes**: the sealed site admin password and CLI tokens ship as a 30-day Actions artifact on a public repo |
| Web Push payloads                                       | [shared/web-push.ts](../../../packages/shared/src/web-push.ts), [push/deliver.ts](../../../packages/worker/src/push/deliver.ts)                                         | ECDH P-256, HKDF, AES-128-GCM                                                              | **S** | **yes**: notification title and body pass through third-party push services                               |

### Credential and token hashing, MACs

| Item                                                                                                                    | Where                                                                                                                                                                                                      | Class                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Password hashing (PBKDF2-SHA-256, 100,000 iterations, the Workers ceiling)                                              | [password-hash.ts](../../../packages/shared/src/password-hash.ts)                                                                                                                                          | G (classical cost is the real constraint, not quantum) |
| API tokens, CLI bootstrap codes, claim tokens, newsletter tokens (random, stored as SHA-256)                            | [api-tokens/service.ts](../../../packages/worker/src/api-tokens/service.ts), [cli-credential-bootstrap.ts](../../../packages/worker/src/api-tokens/cli-credential-bootstrap.ts) and peers                  | G                                                      |
| Signed cookies, credential client handles, unsubscribe and export links, restore confirmations (HMAC-SHA-256, 31 files) | [credential-client-handle.ts](../../../packages/worker/src/credentials/credential-client-handle.ts), [restore-confirm-token.ts](../../../packages/backup-control-plane/restore-confirm-token.ts) and peers | G                                                      |
| TOTP (algorithm stored per secret, HMAC based)                                                                          | [two-factor.ts](../../../packages/worker/src/identity/two-factor.ts)                                                                                                                                       | G                                                      |

### OAuth and CLI auth bootstrap

| Item                                                                    | Where                                                                                                                                                                    | Class                                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Authorization code with S256-only PKCE (server)                         | [oauth-handlers.ts](../../../packages/worker/src/oauth-handlers.ts), [oauth-pkce.ts](../../../packages/worker/src/oauth-pkce.ts), `@cloudflare/workers-oauth-provider`   | G                                                                          |
| CLI browser login (`oauth4webapi`, random state and verifier, S256)     | [oauth-browser.ts](../../../packages/cli/src/oauth-browser.ts)                                                                                                           | G                                                                          |
| Desktop browser login PKCE                                              | [browser-login.cjs](../../../packages/desktop/browser-login.cjs)                                                                                                         | G                                                                          |
| Client secrets, refresh tokens                                          | provider storage above                                                                                                                                                   | G at rest, S in transit (TLS)                                              |
| Token binding (DPoP, mTLS-bound tokens)                                 | none                                                                                                                                                                     | n/a                                                                        |
| CLI bootstrap codes (`kody_bc_`, random, hashed, one-time, short-lived) | [cli-credential-bootstrap.ts](../../../packages/worker/src/api-tokens/cli-credential-bootstrap.ts), [cli-token.ts](../../../packages/worker/src/api-tokens/cli-token.ts) | G; transported over TLS (S, HNDL if replayable, which it is not after use) |

Bearer tokens are only as quantum safe as the TLS that carries them. A recorded
classical TLS session exposes every long-lived refresh token or API token in it.

### Signatures and trust anchors

| Item                                                            | Where                                                                                                                                                                                                                                                                                                                                       | Primitive                                                                           | Class |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----- |
| Execution Context Protocol envelopes, HTTP signatures, key sets | [envelope.ts](../../../packages/shared/src/execution-context-protocol/envelope.ts), [http-signature.ts](../../../packages/shared/src/execution-context-protocol/http-signature.ts), [server-keys.ts](../../../packages/shared/src/execution-context-protocol/server-keys.ts), [protocol doc](../architecture/execution-context-protocol.md) | Ed25519, domain-separated; two pinned roots (one standby) sign rotatable frame keys | S     |
| Backup manifests and readiness attestations                     | [backup-manifest.ts](../../../packages/shared/src/backup-manifest.ts), [full-manifest-signing.ts](../../../packages/backup-control-plane/full-manifest-signing.ts), [restore-trust.ts](../../../tools/disaster-recovery/restore-trust.ts)                                                                                                   | Ed25519 with checked-in trusted public keys                                         | S     |
| Request-bound HTTP signing credentials                          | [http-signature.ts](../../../packages/worker/src/credentials/http-signature.ts), [0099](./0099-rsa-request-signing.md)                                                                                                                                                                                                                      | RSA-SHA256 (provider dictated)                                                      | S     |
| Passkeys                                                        | [webauthn-operations.ts](../../../packages/worker/src/identity/webauthn-operations.ts) via `@simplewebauthn/server` and `@simplewebauthn/browser`                                                                                                                                                                                           | ES256, RS256, EdDSA                                                                 | S     |
| Web Push VAPID                                                  | [shared/web-push.ts](../../../packages/shared/src/web-push.ts)                                                                                                                                                                                                                                                                              | ECDSA P-256                                                                         | S     |

### Package signing and integrity

| Item                                                         | Where                                                                                       | Class                                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Package snapshot digests                                     | [package-skills.ts](../../../packages/worker/src/package-registry/package-skills.ts)        | G (SHA-256)                                                                                 |
| CLI self-update integrity check against npm `dist.integrity` | [auto-update.ts](../../../packages/cli/src/execution-context/auto-update.ts)                | G (SHA-512); trust rests on registry TLS (S)                                                |
| npm provenance via GitHub OIDC                               | [publish-cli.yml](../../../.github/workflows/publish-cli.yml) and the MCP registry workflow | S (Sigstore ECDSA, vendor controlled)                                                       |
| Desktop code signing                                         | [electron-builder.release.cjs](../../../packages/desktop/electron-builder.release.cjs)      | S (Apple, Windows, vendor controlled)                                                       |
| Git object ids in Artifacts                                  | `isomorphic-git`                                                                            | SHA-1 object format; a collision-resistance issue, not a quantum one; no git object signing |

### Random generation

Security values use `crypto.getRandomValues`, `crypto.randomUUID`, or
`randomBytes` (241 files). The 9 `Math.random` sites are retry jitter, log and
CPU sampling, update-check spacing, and one repo-session id fallback that only
runs when `crypto.randomUUID` is missing (never in workerd). CSPRNG output is
not affected by quantum attacks. No change needed.

## Decision (proposed)

Migrate in this order. Effort: S is under a day, M is days, L is a multi-PR
project. Every item touching secrets, OAuth, or signing needs Kent's approval
before code changes.

| P   | Item                                                                                                                               | Why first                                                   | Effort                | Risk                                    | Blocked on                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------- | --------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | Confirm and document hybrid TLS coverage on every Kody host (apex, package app hosts, custom hostnames) and for Worker subrequests | HNDL on all bearer tokens and secrets in transit            | S                     | low                                     | Nothing for edge; Cloudflare for subrequests                                   |
| 2   | CLI and daemon hybrid TLS by moving the supported Node floor to an OpenSSL 3.5 line (`^22.20 \|\| >=24.5`)                         | CLI carries long-lived tokens and ECP traffic               | S code, M support     | low (drops Node 22.19 and 24.0 to 24.4) | Kent decision                                                                  |
| 3   | Minimize Web Push payloads to an id plus a generic title, fetch details over TLS                                                   | ECDH P-256 payloads sit at third-party push services (HNDL) | S                     | low                                     | Kent decision (notification UX)                                                |
| 4   | Pre-pin a post-quantum ECP standby root in the CLI so the later switch needs no emergency release                                  | Pinned roots are the hardest thing to rotate                | M                     | medium                                  | ML-DSA verify needs Node 24.7+ in the CLI; signing roots offline is fine today |
| 5   | Hybrid (Ed25519 plus ML-DSA) backup manifest and readiness signatures                                                              | Archived manifests must stay verifiable for years           | M                     | medium                                  | workerd ML-DSA for in-Worker signing, or a pure-JS signer                      |
| 6   | Hybrid ECP frame and HTTP signatures                                                                                               | Live session integrity                                      | L                     | high (hot path, latency)                | workerd ML-DSA                                                                 |
| 7   | Crypto agility for the Kody OIDC issuer: publish more than one `kid`, make algorithm configurable                                  | Enables ML-DSA later without a flag day                     | M                     | medium                                  | JOSE ML-DSA standardization, relying parties                                   |
| 8   | Add ML-DSA to secret JWT signing and to inbound OIDC verification                                                                  | Interop when issuers and APIs adopt it                      | S each                | low                                     | JOSE registry, issuers, workerd                                                |
| 9   | Post-quantum passkeys, VAPID, GitHub sealed boxes, RSA request signing, npm and desktop signing                                    | Third-party protocols                                       | S each when available | low                                     | WebAuthn, IETF Web Push, GitHub, providers, Sigstore, Apple, Microsoft         |
| 10  | Symmetric hygiene: keep 256-bit keys everywhere new; drop legacy HMAC-SHA1 webhooks when no sender needs it                        | Grover only; already adequate                               | S                     | low                                     | none                                                                           |

Rejected for now:

- **No first-party post-quantum TLS work.** Termination belongs to Cloudflare;
  Kody verifies and documents coverage instead.
- **No re-encryption of data at rest for quantum reasons.** AES-256-GCM and
  HMAC-SHA-256 with 256-bit keys already meet the post-quantum bar. The risk is
  key disclosure. Rotating `SECRET_STORE_KEY`
  ([secret rotation](../secret-rotation.md)) protects only rows re-encrypted
  under the new key: anyone holding the old key and an old ciphertext copy
  (backup, export, log) still reads those values. A disclosure may therefore
  also require rotating the affected provider credentials at each provider.
- **No migration of the preview rehearsal envelope yet.** It seals credentials
  for a throwaway branch preview: short CLI tokens expire within 24 hours, long
  ones and the site admin password stop working when the preview is deleted, and
  the artifact expires after 30 days. A recorded envelope opened by a future
  CRQC yields nothing usable. Move it to ML-KEM (the workflow runs Node 26) if
  it ever seals credentials that outlive their preview.
- **No ML-DSA-only signatures.** Use hybrid (classical plus ML-DSA) so a flaw in
  a young implementation cannot drop security below today's.

## Decisions for Kent

1. **CLI Node floor.** Raise `engines.node` from `>=22.19` to `^22.20 || >=24.5`
   (bundled OpenSSL 3.5) to get hybrid TLS in the CLI and daemon, and later to
   `>=24.7` (first release with ML-DSA and ML-KEM in `node:crypto`) when the CLI
   needs native ML-DSA, or wait for Node 22 end of life (2027-04-30)?
2. **Pure-JS post-quantum in Workers.** Allow an audited pure-JS ML-DSA
   implementation for low-volume, offline-verified signatures (backup manifests,
   readiness attestations, ECP root key sets) before workerd ships native
   support, or wait for native support for everything?
3. **Web Push content.** Accept generic push notifications (id only, details
   loaded in the app) to remove the HNDL exposure at third-party push services?
4. **ECP post-quantum standby root.** Generate and pin an ML-DSA (or hybrid)
   standby root now, ahead of any frame-signing change?
5. **OIDC issuer agility.** Approve a later pass that publishes multiple JWKS
   keys and decouples `kid` from algorithm (touches signing, so it needs
   explicit approval)?
6. **Re-check cadence.** Who re-probes workerd, JOSE, and WebAuthn support, and
   how often (suggested: each workerd bump, plus quarterly)?

## Consequences

- Kody has one inventory to update when it adds crypto. New crypto should use
  256-bit symmetric keys, versioned ciphertext or signature formats, and
  algorithm fields, so it can move to hybrid without a flag day.
- Most asymmetric migrations are blocked upstream. The items Kody can act on now
  are TLS coverage (1, 2), Web Push payload content (3), and the ECP standby
  root (4).
- Revisit when workerd exposes ML-DSA or ML-KEM, when JOSE registers ML-DSA, or
  when a supported CLI Node line drops below OpenSSL 3.5.
