#!/usr/bin/env node
// Builds dist/ as an esbuild bundle instead of one file per module.
//
// Every pure-JS dependency is bundled, so `npm install @kodycodes/cli` only
// has to fetch the packages that ship native code or platform binaries (the
// `dependencies` in package.json): fewer tarballs and a fraction of the bytes,
// which is most of what a cold `npx @kodycodes/cli` waits on. Code splitting
// keeps every `await import()` in src a separate chunk, so a command still
// loads only what it uses. `kody:*` is resolved by workerd at run time and msw
// is installed into the Kody cache on demand, so both stay unbundled.
//
// CommonJS dependencies call `require()` for Node builtins; an ESM bundle has
// no `require`, so each output file gets one from `createRequire`.
import { copyFileSync, rmSync } from 'node:fs'
import { buildCli } from './build-cli.mjs'

rmSync('dist', { recursive: true, force: true })

await buildCli()
copyFileSync(
	new URL('../publish-builder-fallback/v3.bin', import.meta.url),
	'dist/publish-builder-v3.bin',
)
