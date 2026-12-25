import { buildOrgHost } from './tools/build-org-host.ts'
import { officeViewers } from './tools/vite-office-viewers.ts'
import {
	buildServedPublishBuilder,
	publishBuilderDigestDefine,
	servePublishBuilder,
} from './tools/vite-publish-builder.ts'
import {
	buildOriginEngineBundles,
	serveOriginEngineBundles,
} from './tools/vite-origin-engines.ts'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { redact } from '@tanstack/redact/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath } from 'vite'
import {
	collectLocalOriginDevVars,
	localE2eViteCacheDir,
	localGeneratedConfigBasename,
	writeLocalOriginDevConfig,
} from './tools/local-origin-dev-config.ts'
import { writeLocalAuxiliaryDevConfig } from './tools/local-auxiliary-dev-config.ts'
import { writeLocalSiblingDevConfig } from './tools/local-sibling-dev-config.ts'
import { resolveLocalD1PersistPath } from './tools/local-d1-persist.ts'
import { ensureGuideCatalogModules } from './tools/build-guide-catalog-modules.ts'
import { ensureWorkerBundlerModules } from './tools/build-worker-bundler-modules.ts'
import { inlineCssText } from './tools/vite-inline-css-text.ts'
import { markdownAsText } from './tools/vite-markdown-as-text.ts'
import { harfbuzzWorker } from './tools/vite-harfbuzz-worker.ts'
import { flattenClientPreloads } from './tools/vite-flatten-client-preloads.ts'
import { clientStartupPreloads } from './tools/vite-startup-preloads.ts'
import { portableStartManifest } from './tools/vite-portable-start-manifest.ts'
import { workerWholeGraphReload } from './tools/vite-worker-whole-graph-reload.ts'

const root = path.dirname(fileURLToPath(import.meta.url))
// `@cloudflare/vite-plugin` reads `CLOUDFLARE_ENV` itself (not this
// file's `envName`) to pick `env.production` / `env.test` bindings. Local
// `pnpm run dev` does not set the variable, so without this default the
// plugin loads the top-level wrangler config (no D1/DO/KV) and origin
// `/health` fails with Missing APP_DB.
const envName = process.env.CLOUDFLARE_ENV?.trim() || 'production'
if (!process.env.CLOUDFLARE_ENV?.trim()) {
	process.env.CLOUDFLARE_ENV = envName
}
const persistPath = resolveLocalD1PersistPath()
const wranglerConfigPath =
	process.env.KODY_WRANGLER_CONFIG ?? 'packages/worker/wrangler.jsonc'
const isOriginDeployBuild = Boolean(process.env.KODY_WRANGLER_CONFIG)

function alias(prefix: string, target: string) {
	return {
		find: new RegExp(`^${prefix}/`),
		replacement: `${target}/`,
	}
}

// Match tanstack.com's Worker setup: every server variant uses one runtime.
const redactServerAliases = [
	'react-dom/server',
	'react-dom/server.edge',
	'react-dom/server.node',
	'react-dom/server.bun',
	'react-dom/server.browser',
	'react-dom/static.edge',
	'react-dom/static.node',
	'react-dom/static',
].map((specifier) => ({
	find: new RegExp(`^${specifier.replaceAll('.', '\\.')}$`),
	replacement: '@tanstack/redact/server',
}))

// The static asset handler redirects literal @ in an asset path to %40.
function clientChunkFileName({ name }: { name: string }) {
	return name.includes('@')
		? `assets/${name.replace(/[^A-Za-z0-9._-]/g, '_')}-[hash].js`
		: 'assets/[name]-[hash].js'
}

export default defineConfig(async ({ command, isPreview }) => {
	if (isPreview) {
		// Serves the bundle `tools/e2e-web-server.ts` built. The Cloudflare plugin
		// reads its deploy config under the root, so rooting at the per-port build
		// keeps parallel Playwright servers apart. Bindings come from the built
		// `wrangler.json` files.
		//
		// Those files are already flattened to env=test. Selecting it again
		// renames the Workers and breaks their service bindings.
		process.env.CLOUDFLARE_ENV = ''
		return {
			root: process.env.KODY_VITE_OUTDIR,
			publicDir: false,
			plugins: [
				cloudflare({
					persistState: { path: path.resolve(persistPath) },
					inspectorPort: false,
					remoteBindings: false,
				}),
			],
		}
	}
	// The Playwright server builds with its local bindings, then previews them.
	const isE2eBuild =
		command === 'build' && process.env.KODY_E2E_WEB_SERVER === '1'
	await ensureWorkerBundlerModules()
	await ensureGuideCatalogModules()
	const [publishBuilder, originEngines] = await Promise.all([
		buildServedPublishBuilder(),
		command === 'build' ? buildOriginEngineBundles() : Promise.resolve(null),
	])
	const publishBuilderDefines = {
		[publishBuilderDigestDefine]: JSON.stringify(publishBuilder.digest),
	}
	const ssrOriginEngineDefines = originEngines
		? {
				__KODY_ORIGIN_ENGINE_LOADER__: 'true',
				__KODY_WORKBOOK_ENGINE_DIGEST__: JSON.stringify(
					originEngines.workbook.digest,
				),
				__KODY_PRESENTATION_ENGINE_DIGEST__: JSON.stringify(
					originEngines.presentation.digest,
				),
			}
		: {
				__KODY_ORIGIN_ENGINE_LOADER__: 'false',
			}

	const auxiliaryWorkers: Array<{
		configPath: string
		devOnly: boolean
	}> = []
	let serveWranglerConfigPath = wranglerConfigPath

	if ((command === 'serve' || isE2eBuild) && !isOriginDeployBuild) {
		// Vite's Cloudflare plugin reads Worker bindings from the Wrangler
		// config, not process env. Write the same local-dev vars wrangler-env
		// used to pass with `--var` so origin `env` still sees them.
		// E2E uses a separate generated basename so it cannot overwrite a
		// concurrent `dev:ensure` config on reload (#3731).
		const generatedBasename = localGeneratedConfigBasename(process.env)
		serveWranglerConfigPath = await writeLocalOriginDevConfig({
			originConfigPath: wranglerConfigPath,
			envName,
			vars: collectLocalOriginDevVars(process.env, process.env.PORT),
			generatedBasename,
			// Same always-remote strip as the platform sibling: keep the
			// committed production/preview `artifacts` binding for deploys,
			// but omit it from the generated local origin so `packageSave`
			// uses the mock Artifacts REST path instead of failing with
			// "Binding ARTIFACTS needs to be run remotely".
			dropAlwaysRemoteBindings: ['artifacts'],
		})
		if (process.env.KODY_E2E_WEB_SERVER === '1') {
			const { unstable_getVarsForDev } = await import('wrangler')
			const expected = collectLocalOriginDevVars(process.env, process.env.PORT)
			const resolved = unstable_getVarsForDev(
				serveWranglerConfigPath,
				undefined,
				expected,
				envName,
				true,
			)
			if (
				!expected.STRIPE_SECRET_KEY?.startsWith('sk_test_e2e_') ||
				resolved.STRIPE_SECRET_KEY?.value !== expected.STRIPE_SECRET_KEY ||
				resolved.STRIPE_API_BASE_URL?.value !== expected.STRIPE_API_BASE_URL
			) {
				throw new Error(
					'E2E Stripe configuration was overridden by local environment files. Remove the Stripe overrides before running isolated billing tests.',
				)
			}
		}
		// Jobs + highlight stay attached in the test env (Playwright e2e).
		// Platform/runtime have no test env and stay skipped there. Pin the
		// registered names so origin `service: "kody-jobs"` / `kody-highlight`
		// resolve under `--env production` (otherwise wrangler registers
		// `kody-jobs-production`).
		const jobsDevConfigPath = await writeLocalAuxiliaryDevConfig({
			configPath: 'packages/jobs-worker/wrangler.jsonc',
			envName,
			mainWorkerDevName: `kody-${envName}`,
			generatedBasename,
		})
		const highlightDevConfigPath = await writeLocalAuxiliaryDevConfig({
			configPath: 'packages/highlight-worker/wrangler.jsonc',
			envName,
			mainWorkerDevName: `kody-${envName}`,
			generatedBasename,
		})
		auxiliaryWorkers.push(
			{
				configPath: jobsDevConfigPath,
				devOnly: !isE2eBuild,
			},
			{
				configPath: highlightDevConfigPath,
				devOnly: !isE2eBuild,
			},
		)
		if (envName !== 'test') {
			const runtimeDevConfigPath = await writeLocalSiblingDevConfig({
				configPath: 'packages/runtime-worker/wrangler.jsonc',
				envName,
				mainWorkerDevName: `kody-${envName}`,
				port: process.env.PORT,
				generatedBasename,
			})
			const platformDevConfigPath = await writeLocalSiblingDevConfig({
				configPath: 'packages/platform-worker/wrangler.jsonc',
				envName,
				mainWorkerDevName: `kody-${envName}`,
				port: process.env.PORT,
				generatedBasename,
				dropAlwaysRemoteBindings: ['ai', 'artifacts'],
			})
			auxiliaryWorkers.push(
				{ configPath: runtimeDevConfigPath, devOnly: true },
				{ configPath: platformDevConfigPath, devOnly: true },
			)
		}
	}

	// Full commit SHA baked into the client for deploy-skew recovery (KODY-DP).
	// Validate each candidate so an invalid override cannot blank a valid
	// fallback. Require a full 40-char object id so it matches X-Kody-Build.
	const bakedAppCommitSha =
		[
			process.env.KODY_APP_COMMIT_SHA,
			process.env.APP_COMMIT_SHA,
			process.env.DEPLOY_COMMIT_SHA,
			process.env.GITHUB_SHA,
		]
			.map((value) => value?.trim().toLowerCase() ?? '')
			.find((value) => /^[a-f0-9]{40}$/.test(value)) ?? ''

	return {
		base: '/',
		// Vite stores its dev-server lock with the dependency cache. Playwright
		// must be able to start alongside the developer's running origin and
		// alongside another Playwright server on a different PLAYWRIGHT_PORT.
		cacheDir:
			command === 'serve' && process.env.KODY_E2E_WEB_SERVER === '1'
				? localE2eViteCacheDir(process.env)
				: undefined,
		publicDir: 'packages/worker/public',
		define: {
			__KODY_APP_COMMIT_SHA__: JSON.stringify(bakedAppCommitSha),
			__KODY_ORG_HOST_SOURCE__: JSON.stringify(await buildOrgHost()),
			...publishBuilderDefines,
		},
		environments: {
			client: {
				build: {
					rolldownOptions: {
						output: {
							chunkFileNames: clientChunkFileName,
							entryFileNames: clientChunkFileName,
						},
					},
				},
				// Prebundle the late-injected Buffer polyfill, Node `events`
				// (jszip via excluded pptxgenjs), and lazy feature dependencies
				// so first use cannot reload an unfinished form or cancel a
				// download waiter.
				optimizeDeps: {
					exclude: ['pptxgenjs'],
					include: [
						'buffer',
						'events',
						'd3-scale',
						'@tanstack/charts/hierarchy/treemap',
						'@tanstack/charts/hierarchy/tree',
						'@tiptap/pm/tables',
						'@tiptap/pm/history',
					],
				},
			},
			ssr: {
				define: ssrOriginEngineDefines,
				// Keep server mappings under Cloudflare's aggregate upload limit.
				build: {
					rolldownOptions: {
						output: {
							sourcemapExcludeSources: true,
							// `@__PURE__` hints only steer tree shaking, which is done by
							// now. Dropping them frees isolate heap; licenses stay.
							comments: { annotation: false, legal: true },
							// workerd keeps every module's source text on the isolate
							// heap and V8 doubles any source holding a character above
							// U+00FF. Escaping them (and dropping whitespace) took the
							// idle isolate from 95 MB to 56 MB of the 128 MB limit.
							minify: {
								compress: false,
								mangle: false,
								codegen: { asciiOnly: true },
							},
						},
					},
				},
				optimizeDeps: { noDiscovery: true, include: [] },
				resolve: { noExternal: ['@tanstack/redact'] },
			},
		},
		ssr: { noExternal: ['@tanstack/redact'] },
		build: {
			// Nothing uploads or measures the Playwright bundle.
			sourcemap: !isE2eBuild,
			reportCompressedSize: !isE2eBuild,
			outDir: process.env.KODY_VITE_OUTDIR ?? 'dist',
		},
		plugins: [
			{
				name: 'kody-refresh-guide-catalog',
				apply: 'serve',
				async hotUpdate({ file }) {
					// Production and dev both read the generated modules. Rebuild
					// those once per markdown edit so Vite can reload their importers.
					if (
						this.environment.name === 'ssr' &&
						file.startsWith(
							normalizePath(path.join(root, 'docs', 'guides')) + '/',
						) &&
						file.endsWith('.md')
					) {
						await ensureGuideCatalogModules()
					}
				},
			},
			{
				name: 'pptxgenjs-browser-target',
				enforce: 'pre',
				transform(code, id) {
					if (
						this.environment.name !== 'client' ||
						!/[/\\]pptxgenjs[/\\]dist[/\\]pptxgen\.es\.js$/.test(id)
					)
						return
					// PptxGenJS shares its ESM entry across runtimes. Lock its runtime
					// checks to the browser so the bundler can drop the Node branches.
					return {
						code: code.replace(
							/const isNode = typeof process [^;]+;/g,
							'const isNode = false;',
						),
						map: null,
					}
				},
			},
			servePublishBuilder(publishBuilder),
			originEngines && serveOriginEngineBundles(originEngines),
			officeViewers(),
			harfbuzzWorker(),
			markdownAsText(),
			inlineCssText(),
			cloudflare({
				configPath: serveWranglerConfigPath,
				viteEnvironment: { name: 'ssr' },
				persistState: { path: persistPath },
				// E2E webServer sets KODY_E2E_WEB_SERVER=1 and uses its own
				// persist dir + port. Disabling the inspector avoids fighting
				// a healthy `dev:ensure` origin for the default inspector port
				// (Parent environment not initialized / #3731).
				inspectorPort: (() => {
					if (process.env.KODY_E2E_WEB_SERVER === '1') return false
					if (process.env.KODY_VITE_INSPECTOR_PORT === 'false') return false
					const raw = process.env.KODY_VITE_INSPECTOR_PORT?.trim()
					if (!raw) return undefined
					if (!/^\d+$/.test(raw)) return undefined
					const port = Number.parseInt(raw, 10)
					return Number.isFinite(port) ? port : undefined
				})(),
				remoteBindings: false,
				auxiliaryWorkers,
			}),
			workerWholeGraphReload(),
			clientStartupPreloads(),
			portableStartManifest(root),
			redact(),
			...flattenClientPreloads(
				tanstackStart({
					srcDirectory: 'packages/worker/start',
					serverFns: {
						base: '/_serverFn',
						// Specs read the function name from this ID, as the dev server
						// writes it. Other builds keep the default hash.
						generateFunctionId: isE2eBuild
							? ({ filename, functionName }) =>
									Buffer.from(
										JSON.stringify({ file: filename, export: functionName }),
									).toString('base64url')
							: undefined,
					},
					router: {
						basepath: '/',
						codeSplittingOptions: {
							defaultBehavior: [
								['loader'],
								['component'],
								['pendingComponent'],
								['errorComponent'],
								['notFoundComponent'],
							],
						},
					},
					server: { entry: 'server.ts' },
				}),
			),
			react({
				include: /\/start\/.*\.[jt]sx?$/,
				jsxImportSource: '@emotion/react',
			}),
		],
		resolve: {
			alias: [
				...redactServerAliases,
				{
					find: /^use-sync-external-store\/shim\/index\.js$/,
					replacement: '@tanstack/redact',
				},

				{
					find: /^#start\/server\/(.*)$/,
					replacement: path.resolve(root, 'packages/worker/start/server/$1.ts'),
				},
				alias('#app', path.resolve(root, 'packages/worker/src/app')),
				alias('#client', path.resolve(root, 'packages/worker/client')),
				alias('#universal', path.resolve(root, 'packages/worker/universal')),
				alias('#worker', path.resolve(root, 'packages/worker/src')),
				alias('#mcp', path.resolve(root, 'packages/worker/src/mcp')),
			],
		},
		oxc: {
			jsx: { runtime: 'automatic' as const, importSource: '@emotion/react' },
		},
	}
})
