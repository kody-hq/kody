# Package execution canary

Publish this directory as the private `@kody-ops/status-canary` package. Use a
dedicated non-human canary principal and grant it package execution access to
this fixture and credential use only for the mapped canary key.

1. Generate a random 32-byte value. Set it as `STATUS_PACKAGE_CANARY_CREDENTIAL`
   on the status worker and save it as a Kody Key with provider `status-canary`,
   the status worker's hostname as its only approved host, and the default
   scoped credential injection (`Authorization: Bearer {value}`). Map the key to
   the package's `status-canary` need for the canary principal.
2. Mint a renewable headless API token with the `org:execute` scope and the
   least-privilege profile that can run the fixture and use its key. Set
   `STATUS_PACKAGE_EXECUTE_CANARY_TOKEN` last, after the import and mapping are
   ready. The check stays unknown until both Worker secrets are configured.
3. Confirm the **Package execution** component reports operational. To test
   another environment, configure `STATUS_PACKAGE_EXECUTE_API_ORIGIN` and
   `STATUS_PACKAGE_EXECUTE_CANARY_EXPORT` if they differ from production. Use a
   separate fixture key and token, and a non-production status Worker. For a
   custom export, configure the same `STATUS_INCIDENT_EVENT_SECRET` on the
   status and API origin workers so the origin can verify synthetic evidence.
   Without verification, custom canary successes never count as live evidence,
   but platform failures still count as live failures.

When the status hostname changes, approve the new hostname for the key before
changing the verifier URL. Do not follow a redirect with the credential.
