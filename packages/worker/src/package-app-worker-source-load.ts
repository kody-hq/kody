import { isolateMemo } from '#worker/isolate-memo.ts'
/**
 * Loads the prebuilt package-app sandbox wrapper (the bundled text of
 * `package-runtime/package-app-worker/entry.ts`) from its additional module,
 * so the wrapper stays off the platform/runtime startup graph. The specifier
 * is `./node_modules/.kody-generated/…` relative to `packages/worker/src`,
 * like `postal-mime-load.ts`.
 */
export const loadPackageAppWorkerSource: () => Promise<string> = isolateMemo(
	() =>
		import('./node_modules/.kody-generated/package-app-worker-source.mjs').then(
			(module) => module.packageAppWorkerSource,
		),
)
