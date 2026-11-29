import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { isPackageCredentialSuppliersEnabled } from '#worker/credentials/credential-suppliers-flag.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { loadCapabilityApprovalSummary } from '#worker/package-capabilities/capability-approval-service.ts'
import type { CapabilitySetEntry } from '#worker/package-capabilities/capability-set.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { loadPackageSourceRowForUser } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { loadPublishedEntityManifest } from '#worker/repo/published-source.ts'
import type {
	AccountPackageAnonymousVisitorExposure,
	AccountPackageAnonymousVisitorExposureItem,
} from '#universal/loader-data.ts'

/**
 * What an anonymous visitor would use as the owner once the app is
 * internet-visible: the published capability set's credentials (each runs
 * as the publisher unless its need is executor-supplied, which anonymous
 * visitors cannot fill) and the `mcp:` connector tools in
 * `kody.app.capabilities`. Names and hosts only, never secret values.
 */
export const loadAnonymousVisitorExposure = Effect.fn(
	'account-package-visitor-exposure.loadAnonymousVisitorExposure',
)(function* (input: {
	env: Env
	requestUrl: string
	record: SavedPackageRecord
}): Effect.fn.Return<AccountPackageAnonymousVisitorExposure, unknown> {
	return yield* Effect.gen(function* () {
		const [summary, executorNeedKeys, connectors] = yield* Effect.all(
			[
				legacy(
					'account-package-visitor-exposure.loadCapabilityApprovalSummary',
					() =>
						loadCapabilityApprovalSummary({
							env: input.env,
							ownerUserId: input.record.userId,
							savedPackage: input.record,
							requestUrl: input.requestUrl,
						}),
				),
				loadExecutorNeedKeys(input),
				loadAppConnectorCapabilities(input),
			],
			{ concurrency: 'unbounded' },
		)
		return {
			known: true as const,
			items: [
				...ownerCredentialItems(
					summary.capabilitySet.entries,
					executorNeedKeys,
				),
				...connectors.map(
					(name): AccountPackageAnonymousVisitorExposureItem => ({
						kind: 'connector',
						name,
						detail: null,
					}),
				),
			],
		}
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('package-anonymous-visitor-exposure-failed', error)
				return { known: false as const }
			}),
		),
	)
})

export function ownerCredentialItems(
	entries: ReadonlyArray<CapabilitySetEntry>,
	executorNeedKeys: ReadonlySet<string>,
): Array<AccountPackageAnonymousVisitorExposureItem> {
	const items = new Map<string, AccountPackageAnonymousVisitorExposureItem>()
	for (const entry of entries) {
		if (entry.kind !== 'credential') continue
		if (entry.needKey && executorNeedKeys.has(entry.needKey)) continue
		const name = entry.name?.trim() || entry.credentialId || entry.needKey
		if (!name) continue
		const key = entry.credentialId ?? `${entry.needKey ?? ''}:${name}`
		if (items.has(key)) continue
		items.set(key, {
			kind: 'credential',
			name,
			detail: entry.needKey
				? `credential("${entry.needKey}")`
				: entry.hosts.length > 0
					? entry.hosts.join(', ')
					: null,
		})
	}
	return [...items.values()]
}

const loadExecutorNeedKeys = Effect.fn(
	'account-package-visitor-exposure.loadExecutorNeedKeys',
)(function* (input: { env: Env; record: SavedPackageRecord }) {
	const suppliersEnabled = yield* legacy(
		'account-package-visitor-exposure.isPackageCredentialSuppliersEnabled',
		() =>
			isPackageCredentialSuppliersEnabled({
				db: input.env.APP_DB,
				orgId: input.record.userId,
			}),
	)
	if (!suppliersEnabled) return new Set<string>()
	const needs = yield* legacy(
		'account-package-visitor-exposure.loadPublishedCredentialNeeds',
		() =>
			loadPublishedCredentialNeeds({
				env: input.env,
				userId: input.record.userId,
				sourceId: input.record.sourceId,
				supplierSemanticsEnabled: true,
			}),
	)
	return new Set(
		needs.flatMap((need) =>
			need.supplier === 'executor' && need.ownerCredentialForVisitors !== true
				? [need.key]
				: [],
		),
	)
})

const loadAppConnectorCapabilities = Effect.fn(
	'account-package-visitor-exposure.loadAppConnectorCapabilities',
)(function* (input: { env: Env; record: SavedPackageRecord }) {
	const source = yield* legacy(
		'account-package-visitor-exposure.loadPackageSourceRowForUser',
		() =>
			loadPackageSourceRowForUser({
				env: input.env,
				userId: input.record.userId,
				sourceId: input.record.sourceId,
			}),
	)
	const published = yield* legacy(
		'account-package-visitor-exposure.loadPublishedEntityManifest',
		() =>
			loadPublishedEntityManifest({
				env: input.env,
				userId: input.record.userId,
				sourceId: input.record.sourceId,
				source,
			}),
	)
	const manifest = parseAuthoredPackageJson({
		content: published.content,
		manifestPath: source.manifest_path,
		mode: 'published',
	})
	return [
		...new Set(
			(manifest.kody.app?.capabilities ?? []).filter((name) =>
				name.startsWith('mcp:'),
			),
		),
	]
})
