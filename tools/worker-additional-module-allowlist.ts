/**
 * Filenames Wrangler may upload from `packages/worker/src` via
 * `find_additional_modules`. The three worker `wrangler.jsonc` files name
 * these files exactly. A `*.mjs` glob also uploads a stray file left in
 * `node_modules/.kody-generated/` (Friction #2504).
 *
 * Both spellings are required: the bare path matches the on-disk walk, and
 * the `./` path matches the import specifier (Wrangler's specifier matcher
 * has no globstar). The `node_modules/` prefix stays so the directory
 * watcher skips these files (Friction #1789).
 */

export const guideGeneratedModuleNames = [
	'guide-catalog.mjs',
	'guide-metadata.mjs',
] as const

/**
 * Committed generated modules under `packages/worker/src`, kept out of the
 * main script and loaded through `import()` (see `builtin-domains.ts`).
 */
export const committedGeneratedEsModuleNames = [
	'index.generated.mjs',
	'admin-index.generated.mjs',
	'domain-access.generated.mjs',
	'domain-account.generated.mjs',
	'domain-admin.generated.mjs',
	'domain-apps.generated.mjs',
	'domain-chat.generated.mjs',
	'domain-community.generated.mjs',
	'domain-coding.generated.mjs',
	'domain-email.generated.mjs',
	'domain-executionContexts.generated.mjs',
	'domain-files.generated.mjs',
	'domain-follow.generated.mjs',
	'domain-integrations.generated.mjs',
	'domain-jobs.generated.mjs',
	'domain-mcpServers.generated.mjs',
	'domain-meta.generated.mjs',
	'domain-profiles.generated.mjs',
	'domain-orgs.generated.mjs',
	'domain-packages.generated.mjs',
	'domain-repo.generated.mjs',
	'domain-runs.generated.mjs',
	'domain-secrets.generated.mjs',
	'domain-storage.generated.mjs',
	'domain-webhooks.generated.mjs',
] as const

export const workerBundlerSourceEntries = {
	'workbook-engine.mjs': 'src/files/workbook-engine-module.ts',
	'local-execute-runtime-support.mjs':
		'src/package-runtime/local-execute-runtime-support.ts',
	'isomorphic-git.mjs': 'src/repo/isomorphic-git-module.ts',
	'postal-mime.mjs': 'src/email/postal-mime-module.ts',
	'codemode-normalize.mjs': 'src/mcp/codemode-normalize-module.ts',
	'module-source-parser.mjs': 'src/module-source-parser-module.ts',
	'disposable-email-domains.mjs':
		'src/identity/disposable-email-domains-module.ts',
	'package-app-worker-source.mjs':
		'src/package-runtime/package-app-worker/entry.ts',
} as const

export const kodyGeneratedEsModuleNames = [
	'worker-bundler.mjs',
	'worker-bundler-typescript.mjs',
	'oauth-provider.mjs',
	...Object.keys(workerBundlerSourceEntries),
] as const

export const kodyGeneratedWasmNames = ['esbuild.wasm'] as const

/** Planted by the startup-bundle check. Never an allowlisted upload name. */
export const strayKodyGeneratedModuleName = 'stray-experiment.mjs'

export const wranglerAdditionalModuleConfigPaths = [
	'packages/worker/wrangler.jsonc',
	'packages/platform-worker/wrangler.jsonc',
	'packages/runtime-worker/wrangler.jsonc',
] as const

export function expectedKodyGeneratedUploadNames() {
	return [...kodyGeneratedEsModuleNames, ...kodyGeneratedWasmNames]
}
