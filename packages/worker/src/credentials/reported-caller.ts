import { AsyncLocalStorage } from 'node:async_hooks'
import { ownManifestCredentialNeeds } from '#worker/credentials/credential-needs.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { readPublishedSourceManifestSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'

export type ExecutedPackage = {
	packageId: string
	sourceId: string
	publishedCommit: string
}

export type ReportedCaller = {
	moduleSpecifier: string
	packageRevision: string
	declaredKeyMatch: boolean | null
}

export const reportedCallerHeader = 'x-kody-reported-caller-module'
const maxModuleLength = 512
const moduleShape = /^[a-zA-Z0-9_@./-]+$/

export const captureReportedCallerSource = `
function __kodyCaptureReportedCaller() {
	try {
		const stack = new Error().stack;
		if (typeof stack !== 'string' || stack.length > 8192) return null;
		const frame = stack.split('\\n', 4)[3];
		const match = frame?.match(/(?:\\(|\\s)(?:file:\\/\\/)?\\/?([a-zA-Z0-9_@./-]+):[0-9]+:[0-9]+\\)?$/);
		return match && match[1].length <= ${maxModuleLength} ? match[1] : null;
	} catch {
		return null;
	}
}
`

type ResolvedCaller = ExecutedPackage & { moduleSpecifier: string }

export function resolveReportedCaller(
	report: unknown,
	modules: Readonly<Record<string, ExecutedPackage>> | undefined,
): ResolvedCaller | null {
	if (
		typeof report !== 'string' ||
		report.length > maxModuleLength ||
		!moduleShape.test(report) ||
		!modules ||
		!Object.hasOwn(modules, report)
	) {
		return null
	}
	const caller = modules[report]
	if (!caller || !/^[a-zA-Z0-9_-]{1,64}$/.test(caller.publishedCommit))
		return null
	return { ...caller, moduleSpecifier: report }
}

type ReadReportedCaller = (credentialKey?: string) => Promise<ReportedCaller>
const reportedCallerStorage = new AsyncLocalStorage<ReadReportedCaller | null>()

export function runWithReportedCaller<T>(
	env: Env,
	caller: ResolvedCaller | null,
	run: () => T,
) {
	return reportedCallerStorage.run(
		caller
			? async (credentialKey) => {
					let declaredKeyMatch: boolean | null = null
					try {
						const snapshot = credentialKey
							? await readPublishedSourceManifestSnapshot({
									env,
									sourceId: caller.sourceId,
									publishedCommit: caller.publishedCommit,
								})
							: null
						if (snapshot?.manifestContent) {
							const manifest = parseAuthoredPackageJson({
								content: snapshot.manifestContent,
								mode: 'published',
							})
							declaredKeyMatch = ownManifestCredentialNeeds(manifest, {
								supplierSemanticsEnabled: true,
							}).some((need) => need.key === credentialKey)
						}
					} catch {
						// Do not report parse errors: they may contain manifest content.
						return {
							moduleSpecifier: caller.moduleSpecifier,
							packageRevision: caller.publishedCommit,
							declaredKeyMatch: null,
							kind: 'manifest_unavailable',
						}
					}
					return {
						moduleSpecifier: caller.moduleSpecifier,
						packageRevision: caller.publishedCommit,
						declaredKeyMatch,
					}
				}
			: null,
		run,
	)
}

export function readReportedCaller(credentialKey?: string) {
	return reportedCallerStorage.getStore()?.(credentialKey)
}
