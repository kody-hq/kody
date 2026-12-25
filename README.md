# Kody

Kody gives AI agents portable memory, credentials, code, and automations over
MCP. Connect your host, then use `search` to find packages and capabilities and
`execute` to run them.

## Quick Start

- **Use Kody:**
  [Connect your agent](https://kody.codes/docs/connect-your-agent), then
  [search and run](https://kody.codes/docs/search-and-execute).
- **Build a package:**
  [Choose, test, and publish](https://kody.codes/docs/package-lifecycle).
- **Work on this repo:** Read [AGENTS.md](./AGENTS.md) and
  [getting started](./docs/contributing/getting-started.md).

```sh
pnpm install
pnpm run dev
```

The dev server prints its URL (port 3742 by default). To scaffold a separate
project from the starter, run `npx create-epicflare`.

## Tech Stack

Cloudflare Workers, TanStack Start, D1, KV, and Durable Objects in an Nx
workspace.

## Scope

See [project intent](./docs/contributing/project-intent.md) for what Kody does
and does not do.

## How It Works

See
[architecture](./docs/contributing/architecture/index.md#production-worker-fleet)
for worker roles and request routing.

## Documentation

- [User docs](https://kody.codes/docs) and [MCP reference](./docs/use/index.md)
- [Contributing docs](./docs/contributing/index.md)

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the CLA and how public packages
differ.

## License

Free for personal, family, nonprofit, and classroom use. For any other use,
contact [support](https://kody.codes/contact).

Kody is source-available under the [Kody License](./LICENSE)
(`LicenseRef-Kody-FSL-1.1-ALv2-Personal`), the same license as the self-hosted
[kody-hq/kody-celld](https://github.com/kody-hq/kody-celld). It is a modified
[Functional Source License 1.1](https://fsl.software/) that limits the free
Permitted Purposes to personal, family, nonprofit, and classroom use, including
self-hosted deployments and modified forks you run on infrastructure you
control. It keeps the FSL competing-use restriction, and each version becomes
available under the Apache License 2.0 on the second anniversary of its release.

Code published before this change stays under the standard
[FSL-1.1-ALv2](https://fsl.software/), the license it was released under,
including its two-year Apache 2.0 conversion. Directories with their own LICENSE
file, such as [`packages/cli`](./packages/cli/LICENSE) and
[`packages/dev-runtime`](./packages/dev-runtime/LICENSE), use that license
(MIT). Third-party files keep their original licenses.

Public packages published through Kody do not use this repository's CLA and have
no license gate; that is separate from this repository's license.

---

<div align="center">
  <sub>Built with ❤️ by <a href="https://epicweb.dev">Epic Web</a></sub>
</div>
