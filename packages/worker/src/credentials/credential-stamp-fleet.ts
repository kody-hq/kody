import {
	errorCauseChainIncludes,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { isDurableObjectIsolateResetMessage } from '#worker/sentry-options.ts'
import {
	loadPackageSourceBySourceId,
	loadPackageSourceRowForUser,
} from '#worker/package-registry/source.ts'
import { readPublishedCredentialStamp } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'
import {
	isStoredCredentialStamp,
	type CredentialStamp,
} from './credential-stamp.ts'
import {
	planCredentialStampSeal,
	type CredentialStampGateFailure,
} from './legacy-credential-stamp-scan.ts'
import {
	resolvePublishedCredentialDepStamps,
	storePublishedCredentialStamp,
} from './credential-stamp-store.ts'
/** Max blockingFailures samples per unconvertible outcome (response budget). */
const credentialStampFleetFailureSampleMax = 3
/** Truncate each sampled failure message for execute response budgets. */
const credentialStampFleetFailureMessageMax = 120

/**
 * Sample blocking failures for fleet dry-run: at least one example per distinct
 * code (when possible), then fill remaining slots. Truncates messages so a
 * full unconvertible page stays within the execute result budget.
 */
function sampleFleetBlockingFailures(
	failures: ReadonlyArray<CredentialStampGateFailure>,
): Array<CredentialStampGateFailure> {
	const truncate = (
		failure: CredentialStampGateFailure,
	): CredentialStampGateFailure => ({
		code: failure.code,
		message:
			failure.message.length > credentialStampFleetFailureMessageMax
				? `${failure.message.slice(0, credentialStampFleetFailureMessageMax - 1)}…`
				: failure.message,
		...(failure.path ? { path: failure.path } : {}),
	})
	const byCode = new Map<string, CredentialStampGateFailure>()
	const extras: Array<CredentialStampGateFailure> = []
	for (const failure of failures) {
		const sampled = truncate(failure)
		if (!byCode.has(failure.code)) byCode.set(failure.code, sampled)
		else extras.push(sampled)
	}
	const out = [...byCode.values()]
	for (const failure of extras) {
		if (out.length >= credentialStampFleetFailureSampleMax) break
		out.push(failure)
	}
	return out.slice(0, credentialStampFleetFailureSampleMax)
}

type CredentialStampFleetOutcome =
	| {
			packageId: string
			ownerUserId: OwnerId
			packageName: string
			kodyId: string
			sourceId: string
			publishedCommit: string
			stampKeyCount: number
			outcome: 'stamped' | 'would_restamp' | 'restamped' | 'needs_manifest'
	  }
	| {
			packageId: string
			ownerUserId: OwnerId
			packageName: string
			kodyId: string
			sourceId: string
			publishedCommit: string
			stampKeyCount: number
			outcome: 'unconvertible'
			/** Distinct blocking gate codes for this package before sampling. */
			blockingFailureCodes: Array<CredentialStampGateFailure['code']>
			/** Cap of blocking failures (path + message) for FP sampling. */
			blockingFailures: Array<CredentialStampGateFailure>
	  }
	| {
			packageId: string
			ownerUserId: OwnerId
			packageName: string
			kodyId: string
			sourceId: string
			publishedCommit: null
			stampKeyCount: number
			outcome: 'skipped_unpublished'
	  }
	| {
			packageId: string
			ownerUserId: OwnerId
			packageName: string
			kodyId: string
			sourceId: string
			publishedCommit: string | null
			stampKeyCount: number
			outcome: 'deferred_scan_budget'
			error: string
	  }
	| {
			packageId: string
			ownerUserId: OwnerId
			packageName: string
			kodyId: string
			sourceId: string
			publishedCommit: string | null
			stampKeyCount: number
			outcome: 'failed'
			error: string
	  }

/**
 * True when a single error message is a known Durable Object CPU / isolate
 * reset (or BudgetLimitError name) from large-asset stamp seal. Walk the
 * cause chain via {@link isCredentialStampScanBudgetFailure}.
 */
function isCredentialStampScanBudgetMessage(message: string): boolean {
	if (isDurableObjectIsolateResetMessage(message)) return true
	return (
		/\bBudgetLimitError\b/.test(message) ||
		/\bDurable Object reset because of CPU time limit\b/i.test(message) ||
		/\bWorker exceeded CPU time limit\b/i.test(message) ||
		/\bscript exceeded CPU time limit\b/i.test(message)
	)
}

/**
 * True when the failure is the known Durable Object CPU blowup on large
 * prebuilt client assets (publish seal / fleet scan), not an unconvertible
 * credential pattern. Walks `error.cause` the same way load/store paths do.
 */
function isCredentialStampScanBudgetFailure(error: unknown): boolean {
	return errorCauseChainIncludes(error, isCredentialStampScanBudgetMessage)
}

function sortedKeyList(keys: ReadonlyArray<unknown>): Array<string> {
	return keys
		.filter((key): key is string => typeof key === 'string')
		.slice()
		.sort()
}

function stampKeysMatchPlan(
	stamp: CredentialStamp,
	planKeys: ReadonlyArray<string>,
): boolean {
	const left = sortedKeyList(stamp.keys)
	const right = sortedKeyList(planKeys)
	if (left.length !== right.length) return false
	return left.every((key, index) => key === right[index])
}

function depStampPinKey(dep: {
	packageId: string
	publishedCommit: string
	stampHash: string
}): string {
	return `${dep.packageId}\0${dep.publishedCommit}\0${dep.stampHash}`
}

function stampDepPinsMatch(
	stamp: CredentialStamp,
	liveDeps: ReadonlyArray<{
		packageId: string
		publishedCommit: string
		stampHash: string
	}>,
): boolean {
	const left = stamp.depStamps.map(depStampPinKey).sort()
	const right = liveDeps.map(depStampPinKey).sort()
	if (left.length !== right.length) return false
	return left.every((key, index) => key === right[index])
}

type CredentialStampFleetPackageIdentity = {
	packageId: string
	ownerUserId: OwnerId
	packageName: string
	kodyId: string
	sourceId: string
}

export type IsolatedCredentialStampFleetPackageRequest =
	CredentialStampFleetPackageIdentity & {
		baseUrl: string
		/** The commit the caller read; the scan fails if it has moved. */
		publishedCommit: string
		dryRun: boolean
	}

export type IsolatedCredentialStampFleetPackageResult = {
	outcome: CredentialStampFleetOutcome
	/** No complete stamp at the published commit, whatever happened next. */
	missingStamp: boolean
}

function failureOutcome(
	input: CredentialStampFleetPackageIdentity & {
		publishedCommit: string | null
	},
	error: unknown,
): CredentialStampFleetOutcome {
	return {
		...input,
		stampKeyCount: 0,
		outcome: isCredentialStampScanBudgetFailure(error)
			? 'deferred_scan_budget'
			: 'failed',
		error: getErrorMessage(error),
	}
}

/**
 * One package of the fleet scan: load its published source, plan the seal,
 * compare the stored stamp, and restamp when asked. Runs in a throwaway
 * `RepoSession` isolate. Whole package sources and the syntax walk over them
 * reset the shared API isolate, and every other request in it, when the fleet
 * loop did this inline (2026-11-16).
 * Remove after the previous origin can no longer call the fleet RPC.
 */
export async function runIsolatedCredentialStampFleetPackage(
	env: Env,
	request: IsolatedCredentialStampFleetPackageRequest,
): Promise<IsolatedCredentialStampFleetPackageResult> {
	const { dryRun, publishedCommit } = request
	const base = {
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
		packageName: request.packageName,
		kodyId: request.kodyId,
		sourceId: request.sourceId,
		publishedCommit,
	}
	let missingStamp = false
	try {
		const loaded = await loadPackageSourceBySourceId({
			env,
			baseUrl: request.baseUrl,
			userId: request.ownerUserId,
			sourceId: request.sourceId,
		})
		const loadedCommit = loaded.source.published_commit?.trim() || null
		if (loadedCommit !== publishedCommit) {
			throw new Error(
				`Published commit changed from "${publishedCommit}" to "${loadedCommit ?? 'unpublished'}" while scanning; retry this package.`,
			)
		}
		// Nested packages arrive keyed from the repo root; scope like
		// storePublishedCredentialStamp / packageSourceFiles before seal.
		const { files: packageFiles, manifestContent } = packageSourceFiles({
			source: loaded.source,
			files: loaded.files,
		})
		const manifest = parseAuthoredPackageJson({
			content: manifestContent ?? '',
			mode: 'published',
		})
		const plan = await planCredentialStampSeal(packageFiles)
		// Seal-plan scan size, not declared package.json slot count. A
		// package can be outcome "stamped" with stampKeyCount 0 when the
		// scan misses uses (e.g. cm.mcp?.['home'] before optional/bracket
		// detection) and the stored stamp is also empty, so they still match.
		const stampKeyCount = plan.keys.length
		if (plan.blockingFailures.length > 0) {
			return {
				outcome: {
					...base,
					stampKeyCount,
					outcome: 'unconvertible',
					blockingFailureCodes: [
						...new Set(plan.blockingFailures.map((failure) => failure.code)),
					].sort(),
					blockingFailures: sampleFleetBlockingFailures(plan.blockingFailures),
				},
				missingStamp,
			}
		}
		if (plan.uninferableKeys.length > 0 || plan.updates.length > 0) {
			return {
				outcome: { ...base, stampKeyCount, outcome: 'needs_manifest' },
				missingStamp,
			}
		}
		const existing = await readPublishedCredentialStamp({
			env,
			sourceId: loaded.source.id,
			publishedCommit,
		})
		const liveDepPins = isStoredCredentialStamp(existing)
			? await resolvePublishedCredentialDepStamps({
					env,
					userId: request.ownerUserId,
					manifest,
				})
			: []
		const stampCurrent =
			isStoredCredentialStamp(existing) &&
			stampKeysMatchPlan(
				existing,
				Object.keys(manifest.kody.credentials ?? {}),
			) &&
			stampDepPinsMatch(existing, liveDepPins)
		if (stampCurrent) {
			return {
				outcome: { ...base, stampKeyCount, outcome: 'stamped' },
				missingStamp,
			}
		}
		missingStamp = true
		if (dryRun) {
			return {
				outcome: { ...base, stampKeyCount, outcome: 'would_restamp' },
				missingStamp,
			}
		}
		const sourceAgain = await loadPackageSourceRowForUser({
			env,
			userId: request.ownerUserId,
			sourceId: request.sourceId,
		})
		const commitAgain = sourceAgain.published_commit?.trim() || null
		if (commitAgain !== publishedCommit) {
			throw new Error(
				`Published commit changed from "${publishedCommit}" to "${commitAgain ?? 'unpublished'}" before restamp; retry this package.`,
			)
		}
		const stored = await storePublishedCredentialStamp({
			env,
			source: sourceAgain,
			publishedCommit,
			files: loaded.files,
			manifestMode: 'published',
		})
		if (stored == null) {
			throw new Error(
				`Failed to store credential stamp for source "${loaded.source.id}" at commit "${publishedCommit}".`,
			)
		}
		return {
			outcome: { ...base, stampKeyCount, outcome: 'restamped' },
			missingStamp,
		}
	} catch (error) {
		// Error classes do not survive the RPC boundary; classify here.
		return { outcome: failureOutcome(base, error), missingStamp }
	}
}
