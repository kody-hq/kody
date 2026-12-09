# @kodycodes/dev-runtime

`kody dev` installs and starts this local worker bundle for
[the CLI](https://www.npmjs.com/package/@kodycodes/cli). The published CLI uses
the `cli-v1` compatibility tag rather than a matching version number.

```bash
cd ./my-package
npx @kodycodes/cli@latest dev
```

## What's inside

The origin, platform, runtime, jobs, and highlight workers use local D1, Durable
Objects, KV, R2, queues, workflows, and loaders. The CLI mocks Artifacts.
Package storage, events, email, workflows, realtime, jobs, and capabilities run
their handlers against local data, not your hosted account.

## What's mocked

Only the edges of the system:

- Outbound fetch goes through your package's `.kody/mocks.ts`.
- `packageSecrets` returns placeholders and never a real secret.
- Email is written to a local outbox at `/__kody/dev/outbox`.
- AI, Vectorize, Images, analytics and billing are stubbed or turned off.

Timing flags such as `--simulate-latency`, `--cold`, `--clock` and the CPU
warning are simulations, not exact Cloudflare behavior.

## Docs

- [Local testing with `kody dev`](https://kody.codes/docs/package-apps#local-testing-with-kody-dev)
- [Boundary mocks in `kody dev`](https://kody.codes/docs/package-apps#boundary-mocks-in-kody-dev)
- [Mock package secrets](https://kody.codes/docs/package-apps#mock-package-secrets)

Local state lives under `<kody cache>/dev-state/<hash of the package root>`. The
runtime reuses the ports saved for that state unless an explicit origin port
changes. It retries Wrangler bind collisions on newly selected ports, up to
three startup attempts. If a requested or saved port is in use, free that port
first. Delete the state directory only if you want to start over with fresh
local data.

Copyright © 2026 [Kent C. Dodds](https://kentcdodds.com). MIT licensed.
