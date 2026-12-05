---
id: heavy_work_offload
title: Offload work that does not fit a Worker isolate
summary:
  When package checks or publish rebuilds exceed isolate memory or CPU - usually
  a large npm graph such as PDF.js - keep the Kody package as a thin
  orchestrator and run the heavy work in a process the owner operates
  (Cloudflare Container, Fly machine, or similar). Do not provision paid infra
  without asking.
category: platform
---

# Offload work that does not fit a Worker isolate

When `repoRunChecks` or artifact rebuild hits isolate memory/CPU limits, move
the heavy dependency to an owner-operated process. Ad hoc success does not prove
publish will work. This is not a fix for `tslib` / `import_tslib.default`
interop, missing exports, type checks, or host approval. See
[No package services primitive](../contributing/decisions/0025-no-package-services-primitive.md).

## The pattern

Keep credentials, jobs, and storage in the package. Present a plan before the
owner creates paid compute; never provision it from `execute`. Call a narrow
HTTPS API or MCP tool, not a shell. For a LAN process see
[Home MCP](./local-mcp-tunnels.md).

## What stays in the package

- Input collection (email attachment, storage object, upload)
- Auth to the owner's process (a declared credential need, host approval)
- `fetch` or MCP call with a hard timeout and a size cap
- Result write to `packageStorage()` or a follow-up notification
- Jobs and subscriptions that _trigger_ the work

```ts
import { credential } from 'kody:runtime'

export default async function extractInvoiceText(input: { objectKey: string }) {
	const extractor = await credential('extractor')
	const response = await extractor.fetch(
		'https://extractor.example.com/extract',
		{
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ objectKey: input.objectKey }),
			signal: AbortSignal.timeout(30_000),
		},
	)
	if (!response.ok) {
		throw new Error(`Extractor returned ${response.status}.`)
	}
	const contentLength = Number(response.headers.get('content-length'))
	if (Number.isFinite(contentLength) && contentLength > 200_000) {
		throw new Error('Extractor response exceeded 200 KB.')
	}
	const body = await response.text()
	if (new TextEncoder().encode(body).byteLength > 200_000) {
		throw new Error('Extractor response exceeded 200 KB.')
	}
	return JSON.parse(body) as { text: string }
}
```

Replace the example origin with the owner's process and approve that host before
calling it. Keep the bearer token in a Key mapped to the package's `extractor`
need.

## What does not stay in the package

Remove `unpdf`, `pdfjs-dist`, Playwright, native addons, and similar large
graphs. Vendoring or dynamic imports still bundle declared dependencies. No
Kody-owned container binding.

## Owner-operated runtimes

Use a Cloudflare Container, [Fly](https://fly.io) machine, or existing box. The
owner pays. Cap request size and page count; return structured text.

## Secrets and approval

1. Create the token Key through `/connect/secret-set` (see
   [secret-backed integration](./secret-backed-integration.md)).
2. Declare the need in `kody.credentials` and map it to that Key
   ([Credentials](https://kody.codes/docs/credentials#declare-needs-in-kody.credentials)).
3. Stop and send the owner the host-approval and package-approval links. Do not
   retry a blocked host.
4. Smoke-test the published export with a small fixture, not a 50 MB invoice.

## If the isolate-limit error is a surprise

Check large dependencies, vendored `node_modules`, generated files, and many
exports bundling the same graph. Remove the graph before retrying.

## Publishing a package that is too big

If only the publish (bundling) is too big, and the package runs fine once built,
build it on your machine or an execution context instead of moving work to your
own infra: `kody package publish <package> --build local` or `--build context`.
See [publish large packages](./publish-large-packages.md).
