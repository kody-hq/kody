import { resolve } from 'node:path'
import { defineProject, mergeConfig } from 'vitest/config'
import { nodeForkTestFiles, nodeTestGlobs } from './tools/node-test-pool.ts'
import {
	rootDir,
	sharedProjectConfig,
	sharedTestExclude,
} from './vitest-shared.ts'

const config = mergeConfig(
	sharedProjectConfig,
	defineProject({
		ssr: {
			// Inline so the `cloudflare:workers` alias below applies inside these
			// packages; the OAuth provider (aliased below from its generated
			// deferred module) imports `WorkerEntrypoint` at module top.
			// isomorphic-git is aliased from its generated additional module to
			// the thin re-export entry for the same reason.
			noExternal: [
				'@cloudflare/codemode',
				'@cloudflare/workers-oauth-provider',
				'isomorphic-git',
			],
		},
		resolve: {
			alias: [
				{
					find: /^#start\/server\/(.*)$/,
					replacement: resolve(rootDir, 'packages/worker/start/server/$1.ts'),
				},
				{
					find: '#worker/og/og-image-assets.ts',
					replacement: resolve(
						rootDir,
						'packages/worker/src/og/og-image-assets.node.ts',
					),
				},
				{
					find: /\/og\/og-image-assets\.ts$/,
					replacement: resolve(
						rootDir,
						'packages/worker/src/og/og-image-assets.node.ts',
					),
				},
				{
					find: '#worker/og/og-resvg-wasm.ts',
					replacement: resolve(
						rootDir,
						'packages/worker/src/og/og-resvg-wasm.node.ts',
					),
				},
				{
					find: /\/og\/og-resvg-wasm\.ts$/,
					replacement: resolve(
						rootDir,
						'packages/worker/src/og/og-resvg-wasm.node.ts',
					),
				},
				{
					find: '#worker/og/og-binary-assets.ts',
					replacement: resolve(
						rootDir,
						'packages/worker/src/og/og-binary-assets.node.ts',
					),
				},
				{
					find: /\/og\/og-binary-assets\.ts$/,
					replacement: resolve(
						rootDir,
						'packages/worker/src/og/og-binary-assets.node.ts',
					),
				},
				{
					find: '@sentry/cloudflare',
					replacement: resolve(
						rootDir,
						'packages/worker/src/test-support/sentry-cloudflare-stub.ts',
					),
				},
				{
					find: 'cloudflare:workers',
					replacement: resolve(
						rootDir,
						'packages/worker/src/test-support/cloudflare-workers-stub.ts',
					),
				},
				{
					find: 'cloudflare:workflows',
					replacement: resolve(
						rootDir,
						'packages/worker/src/test-support/cloudflare-workflows-stub.ts',
					),
				},
				// The generated deferred module lives under a `node_modules/`
				// path, which vite-node would externalize (so the
				// `cloudflare:workers` alias above would not reach it). Point node
				// tests at the installed package instead; `ssr.noExternal` inlines
				// it so the alias applies.
				{
					find: './node_modules/.kody-generated/oauth-provider.mjs',
					replacement: '@cloudflare/workers-oauth-provider',
				},
				{
					find: './node_modules/.kody-generated/local-execute-runtime-support.mjs',
					replacement: resolve(
						rootDir,
						'packages/worker/src/package-runtime/local-execute-runtime-support.ts',
					),
				},
				{
					find: './node_modules/.kody-generated/isomorphic-git.mjs',
					replacement: resolve(
						rootDir,
						'packages/worker/src/repo/isomorphic-git-module.ts',
					),
				},
				{
					find: './node_modules/.kody-generated/postal-mime.mjs',
					replacement: resolve(
						rootDir,
						'packages/worker/src/email/postal-mime-module.ts',
					),
				},
				{
					find: './node_modules/.kody-generated/disposable-email-domains.mjs',
					replacement: resolve(
						rootDir,
						'packages/worker/src/identity/disposable-email-domains-module.ts',
					),
				},
				{
					find: './node_modules/.kody-generated/module-source-parser.mjs',
					replacement: resolve(
						rootDir,
						'packages/worker/src/module-source-parser-module.ts',
					),
				},
				{
					find: './node_modules/.kody-generated/codemode-normalize.mjs',
					replacement: resolve(
						rootDir,
						'packages/worker/src/mcp/codemode-normalize-module.ts',
					),
				},
			],
		},
		test: {
			name: 'node-unit',
			environment: 'node',
			exclude: [...sharedTestExclude],
			globalSetup: [resolve(rootDir, 'tools/vitest-global-setup-node.ts')],
			// Merged with the shared setupFiles (console spies). Routes the
			// audit-log sink through a shared spy; see test-support/audit-log-spy.ts.
			setupFiles: [
				resolve(rootDir, 'packages/worker/src/test-support/audit-log-spy.ts'),
				resolve(
					rootDir,
					'packages/worker/src/test-support/mail-domain-dns-stub.ts',
				),
				resolve(
					rootDir,
					'packages/worker/src/test-support/cloudflare-global-stub.ts',
				),
			],
		},
	}),
)

const forkFiles = nodeForkTestFiles(rootDir, sharedTestExclude)

export function nodeUnitProject(pool: 'forks' | 'threads') {
	return mergeConfig(
		config,
		defineProject({
			test: {
				name: pool === 'forks' ? 'node-unit' : 'node-unit-threads',
				pool,
				isolate: true,
				include: pool === 'forks' ? forkFiles : nodeTestGlobs,
				exclude: pool === 'forks' ? [] : forkFiles,
			},
		}),
	)
}

export default nodeUnitProject('forks')
