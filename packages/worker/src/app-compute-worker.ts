import * as Sentry from '@sentry/cloudflare'
import { getWorkerEntrypointSentryOptions } from './sentry-options.ts'
import { renderCommunitySvgIcon } from './community/community-icon.ts'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { applyWorkbookPatch } from './files/workbook-patch.ts'

import {
	bundleWorkerFiles,
	type bundleWorkerFilesLocal,
} from './package-runtime/module-graph-bundle-builders.ts'
import { buildKodyAppClientBundle } from './package-runtime/module-graph-client-bundle.ts'
import { collectRetainedStaticImports } from './repo/unresolved-relative-imports.ts'
import { runPackageTypecheckLanguageService } from './repo/checks.ts'

// Bound only to the trusted host. There is no fetch handler, no user code
// evaluation and no user credentials. Client Wasm uses the same bucket and denylist.
class AppComputeEntrypoint extends WorkerEntrypoint<Env> {
	async bundle(
		input: Omit<Parameters<typeof bundleWorkerFiles>[0], 'sharedModules'>,
		sharing: Parameters<typeof bundleWorkerFiles>[1],
	): Promise<{
		bundle: Awaited<ReturnType<typeof bundleWorkerFilesLocal>>
		recorder: NonNullable<typeof sharing>['recorder'] | null
	}> {
		const bundle = await bundleWorkerFiles(input, sharing)
		return { bundle, recorder: sharing?.recorder ?? null }
	}
	async client(
		input: Omit<Parameters<typeof buildKodyAppClientBundle>[0], 'env'>,
		hasEnv: boolean,
	) {
		// The shared reader tolerates absent KV in local stacks. A partial
		// service rollout must never turn that into a denylist bypass.
		if (hasEnv && (!this.env.PACKAGE_WASM || !this.env.BUNDLE_ARTIFACTS_KV)) {
			throw new Error('Missing private compute Wasm policy bindings')
		}
		return buildKodyAppClientBundle({
			...input,
			...(hasEnv ? { env: this.env } : {}),
		})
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
}

export const AppCompute = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	AppComputeEntrypoint,
)
export type AppCompute = AppComputeEntrypoint
