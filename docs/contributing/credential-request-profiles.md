# Approved request profiles

A Key's request profile describes how `credential(key).fetch()` builds a
specific request. See
[Approve an exact request](../guides/credentials.md#approve-an-exact-request)
for the website flow. The profile JSON describes locations, not secret values.

- **Body:** Pin the package, method, media type, and fields. Set `endpoint` to
  one canonical HTTPS URL, or set `endpoints` to a list of 1 to 16 distinct
  canonical HTTPS URLs, not both. Kody matches the whole URL exactly, not a
  prefix or wildcard pattern. Do not include user info, queries, fragments, or
  encoded or double-slash path segments. All listed URLs share the same method
  and body settings, and each host still needs to be allowed on the Key. The
  [JSON body schema and preparation](../../packages/worker/src/credentials/body-placement.ts)
  check the caller's JSON and any resource selectors before resolving values. A
  GraphQL profile supplies the operation document and name; the caller supplies
  variables. A sealed-box profile supplies a recipient public key, key ID, and
  key ID field. For `application/x-www-form-urlencoded` or
  `multipart/form-data`, the
  [form profile](../../packages/worker/src/credentials/form-placement.ts) uses
  flat field names in `fields` and optional
  `selectors: [{ "field": "resource", "value": "approved" }]`. Pass a
  `URLSearchParams` or `FormData` body, respectively, and omit the protected
  fields. A selector must occur exactly once as a text field. Multipart files in
  other fields are preserved, and the gateway generates its own boundary. Form
  bodies must be uncompressed and at most 256 KiB; multipart credential values
  must be single-line. GraphQL, sealed-box output, and composition body sites
  are JSON-only.
- **Path:** Pin the package, HTTPS origin, method, and a path template with one
  credential segment. The
  [path schema](../../packages/worker/src/credentials/path-placement.ts) also
  supports typed caller parameters (slug, integer, or UUID). Both path and
  composition profiles validate the inserted Key value as a single segment:
  1–128 ASCII letters, digits, or `_~.-`, starting with a character other than a
  dot
  ([path test](../../packages/worker/src/credentials/path-placement.node.test.ts),
  [composition test](../../packages/worker/src/credentials/credential-composition.node.test.ts)).
- **Composition:** Attach multiple credentials to one package, method, and
  endpoint. The
  [composition schema](../../packages/worker/src/credentials/credential-composition.ts)
  describes header, Basic auth, query, path, JSON body, and Login or OAuth
  connection sites. Each body site must pin only the composition's endpoint.
  Save the same profile on each participating Key and call the need mapped to
  its entry Key.

  To fill one secret path segment alongside another credential, put a literal
  `:credential` segment in the endpoint, for example
  `https://api.example.com/hooks/:credential`, and add one site
  `{ "kind": "path", "credentialId": "<path Key ID>" }`. For a Bearer token from
  a separate Key, add a header site named `Authorization` with
  `parts: ["Bearer ", { "credentialId": "<Bearer Key ID>" }]`. Enable path
  placement for the path Key. Pass the exact endpoint, including the marker, to
  `credential(key).fetch`. The gateway replaces only that segment.

## Tracking legacy fills

Use the site-admin
[`adminLegacyCredentialUsage` capability](../../packages/worker/src/mcp/capabilities/admin/admin-legacy-credential-usage.ts)
to review legacy fill counts by placement, surface, mode, and outcome for a
window of up to seven days. Webhook signing requires a credential mapping. The
capability can still report historical webhook fills and count stored legacy
webhook settings and active name-based provider settings. The
[`credential.legacy_fill` audit writer](../../packages/worker/src/credentials/legacy-fill-audit.ts)
records site counts, not credential values. It also records scope when known,
run kind, and a published commit SHA when the package revision can be attributed
unambiguously. A skipped fill is stored as a denied audit event with
`details.outcome: 'skipped'`.
