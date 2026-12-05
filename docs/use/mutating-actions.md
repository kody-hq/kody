# Mutating actions and confirmations

Before a remote mutation or destructive or quota-consuming operation, confirm
the exact path, HTTP method, and JSON body unless already approved. This applies
to `POST`, `PUT`, `PATCH`, and `DELETE`. Calls use the configured Kody identity,
which may be an automation account.

[Cursor Cloud Agent API](https://cursor.com/docs/cloud-agent/api/endpoints) ·
[Cloudflare API](https://developers.cloudflare.com/fundamentals/api/how-to/make-api-calls/)
