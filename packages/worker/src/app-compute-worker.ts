import * as Sentry from '@sentry/cloudflare'
import { getWorkerEntrypointSentryOptions } from './sentry-options.ts'
import { renderCommunitySvgIcon } from './community/community-icon.ts'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { applyWorkbookPatch } from './files/workbook-patch.ts'
import type { assemblePresentationBundle as assemblePresentationBundleType } from './files/presentation-bundle.ts'

import {
	bundleWorkerFiles,
	type bundleWorkerFilesLocal,
} from './package-runtime/module-graph-bundle-builders.ts'
import { buildKodyAppClientBundle } from './package-runtime/module-graph-client-bundle.ts'
import { stageClientBundleForRpc } from './package-runtime/client-bundle-rpc.ts'
import {
	readBundleJson,
	readBundleSnapshot,
	type streamBundleSnapshot,
	streamWorkerBundle,
} from './package-runtime/bundle-rpc-stream.ts'
import { collectRetainedStaticImports } from './repo/unresolved-relative-imports.ts'
import { runPackageTypecheckLanguageService } from './repo/checks.ts'

// Bound only to the trusted host. There is no fetch handler, no user code
// evaluation and no user credentials. Client Wasm uses the same bucket and denylist.
class AppComputeEntrypoint extends WorkerEntrypoint<Env> {
	checkPolicyBindings() {
		if (!this.env.PACKAGE_WASM || !this.env.BUNDLE_ARTIFACTS_KV)
			throw new Error('Missing private compute Wasm policy bindings')
		return true
	}

	async bundle(
		options: Omit<
			Parameters<typeof bundleWorkerFiles>[0],
			'sharedModules' | 'files' | 'sourceFiles'
		>,
		snapshot: ReturnType<typeof streamBundleSnapshot>,
		sharing: Parameters<typeof bundleWorkerFiles>[1],
	): Promise<{
		bundle: ReturnType<typeof streamWorkerBundle>
		recorder: NonNullable<typeof sharing>['recorder'] | null
	}> {
		const files =
			await readBundleSnapshot<
				Pick<
					Parameters<typeof bundleWorkerFilesLocal>[0],
					'files' | 'sourceFiles'
				>
			>(snapshot)
		const bundle = await bundleWorkerFiles({ ...options, ...files }, sharing)
		return {
			bundle: streamWorkerBundle(bundle),
			recorder: sharing?.recorder ?? null,
		}
	}
	async client(
		options: Omit<
			Parameters<typeof buildKodyAppClientBundle>[0],
			'env' | 'sourceFiles'
		>,
		snapshot: ReturnType<typeof streamBundleSnapshot>,
		hasEnv: boolean,
	) {
		// The shared reader tolerates absent KV in local stacks. A partial
		// service rollout must never turn that into a denylist bypass.
		if (hasEnv) this.checkPolicyBindings()
		const { sourceFiles } = await readBundleSnapshot<{
			sourceFiles: Record<string, string>
		}>(snapshot)
		const bundle = await buildKodyAppClientBundle({
			...options,
			sourceFiles,
			...(hasEnv ? { env: this.env } : {}),
		})
		return stageClientBundleForRpc(this.env, bundle)
	}
	async retained(
		...args: Parameters<typeof collectRetainedStaticImports>
	): Promise<Set<string>> {
		return collectRetainedStaticImports(...args)
	}
	async typecheck(
		input: Parameters<typeof runPackageTypecheckLanguageService>[0],
	) {
		return runPackageTypecheckLanguageService(input)
	}

	async renderIcon(source: string) {
		return renderCommunitySvgIcon(source)
	}
	async readGuideBody(id: string, includeAdmin: boolean) {
		const { importGuideCatalog } = await import('./guide-catalog-modules.ts')
		const { guides } = await importGuideCatalog()
		const guide = guides.find(
			(guide) => guide.id === id && (includeAdmin || !guide.adminOnly),
		)
		if (!guide) throw new Error('Guide missing from compute catalog.')
		return guide.body
	}
	async rankGuideSections(
		query: string,
		guideIds: ReadonlyArray<string>,
		includeAdmin: boolean,
	) {
		const { rankGuideSections } =
			await import('./mcp/tools/search-entity-plugins/guide.ts')
		return rankGuideSections(query, guideIds, includeAdmin)
	}
	async patch(...args: Parameters<typeof applyWorkbookPatch>) {
		try {
			return { ok: true as const, value: await applyWorkbookPatch(...args) }
		} catch (error) {
			return {
				ok: false as const,
				message:
					error instanceof Error ? error.message : 'Invalid workbook changes.',
			}
		}
	}
	async importPowerPoint(fileId: string, input: ReadableStream<Uint8Array>) {
		return streamPresentationImport(async () => {
			const { importPowerPointPresentation } =
				await import('./files/powerpoint-import.ts')
			return importPowerPointPresentation(
				fileId,
				new Uint8Array(await new Response(input).arrayBuffer()),
			)
		}, 'Could not import the PowerPoint file.')
	}
	async importHyperFrames(fileId: string, input: ReadableStream<Uint8Array>) {
		return streamPresentationImport(async () => {
			const { html, assets, requiredSceneIds } = await readBundleJson<{
				html: string
				assets?: Parameters<typeof assemblePresentationBundleType>[1]
				requiredSceneIds?: Array<string>
			}>(input)
			const { importHyperFramesPresentation } =
				await import('./files/hyperframes-import.ts')
			return importHyperFramesPresentation(
				fileId,
				assets
					? (
							await import('./files/presentation-bundle.ts')
						).assemblePresentationBundle(html, assets)
					: html,
				requiredSceneIds,
			)
		}, 'Could not import the HyperFrames deck.')
	}
	async redactPresentationTimeline(html: string) {
		try {
			const { publicTimelineHtml } =
				await import('#universal/public-workspace-presentation.ts')
			return { ok: true as const, value: publicTimelineHtml(html) }
		} catch (error) {
			return {
				ok: false as const,
				message:
					error instanceof Error
						? error.message
						: 'Could not prepare the public timeline.',
			}
		}
	}
}

async function streamPresentationImport(
	run: () => Promise<object>,
	fallback: string,
) {
	try {
		return { ok: true as const, value: Response.json(await run()).body! }
	} catch (error) {
		return {
			ok: false as const,
			message: error instanceof Error ? error.message : fallback,
		}
	}
}

export const AppCompute = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	AppComputeEntrypoint,
)
export type AppCompute = AppComputeEntrypoint
