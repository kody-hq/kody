import type {
	PackageStorageMatch,
	PackageStorageDetectionPattern,
} from './package-storage-use.ts'
import type { PackageAppAnonymousRealtimeMode } from '#worker/package-registry/types.ts'
import type { CapabilitySetEntry } from './capability-set.ts'

export type SelfPublishBlocker =
	| 'unpublished'
	| 'stale_dependencies'
	| 'declares_credentials'
	| 'declares_capabilities'
	| 'not_audited'
	| 'audit_not_passed'
	| 'not_permitted'

/** Manifest fields that declare a capability beyond the package's storage. */
export const selfPublishCapabilityManifestFields = [
	'secretMounts',
	'secretProvider',
	'subscriptions',
	'emits',
	'jobs',
	'webhooks',
] as const

export type SelfPublishCapabilityManifestField =
	(typeof selfPublishCapabilityManifestFields)[number]

/** Whether a manifest field declares anything (non-empty object or array). */
export function declaresAny(value: unknown) {
	if (value == null) return false
	if (Array.isArray(value)) return value.length > 0
	if (typeof value === 'object') return Object.keys(value).length > 0
	return true
}

export type SelfPublishBlockerReason =
	| {
			kind: 'unpublished'
			sourceId: string
	  }
	| {
			kind: 'stale_dependencies'
			sourceId: string
			pinnedCommit: string
			livePublishedCommit: string | null
	  }
	| {
			kind: 'credential_entry'
			credentialId?: string
			name?: string
			via: Array<string>
	  }
	| {
			kind: 'storage_entry'
			storageId: string
			via: Array<string>
			/** Fail-closed: published source could not be read. */
			assumed?: true
			matches?: Array<PackageStorageMatch>
	  }
	| {
			kind: 'profile_grant_entry'
			permissions: Array<string>
	  }
	| {
			kind: 'realtime_entry'
			anonymousRealtime: PackageAppAnonymousRealtimeMode
	  }
	| {
			kind: 'manifest_field'
			field: SelfPublishCapabilityManifestField
			sourceId: string
	  }
	| {
			kind: 'credential_needs'
			sourceId: string
			needCount: number
			/** Needs each visitor supplies (`supplier: "executor"`). */
			executorNeedCount?: number
			verdict?: string
			/** The declared need keys and descriptions, for display. */
			needs?: Array<{ key: string; description: string }>
	  }
	| { kind: 'not_audited' }
	| { kind: 'audit_not_passed'; verdict: 'fix_first' | 'do_not_approve' }
	| { kind: 'not_permitted' }

export type SelfPublishBlockerDetail = {
	blocker: SelfPublishBlocker
	reasons: Array<SelfPublishBlockerReason>
	/**
	 * One or two sentences for agents and the approval page. No em dashes.
	 * Includes the approval URL when provided.
	 */
	message: string
}

function patternLabel(pattern: PackageStorageDetectionPattern) {
	switch (pattern) {
		case 'packageStorage':
			return 'packageStorage'
		case 'readOnlyPackageStorage':
			return 'readOnlyPackageStorage'
		case 'storageQuery':
			return 'storageQuery'
		case 'storageExport':
			return 'storageExport'
		case 'kodyBracket':
			return 'kody[...]'
		case 'bracketKey':
			return 'bracket key'
		default: {
			const exhaustive: never = pattern
			return String(exhaustive)
		}
	}
}

function formatMatch(match: PackageStorageMatch) {
	return `${match.path}:${String(match.line)} (${patternLabel(match.pattern)})`
}

function formatReason(reason: SelfPublishBlockerReason): string {
	switch (reason.kind) {
		case 'unpublished':
			return `Source ${reason.sourceId} has no published commit.`
		case 'stale_dependencies':
			return `Source ${reason.sourceId} is pinned to ${reason.pinnedCommit} but its live published commit is ${reason.livePublishedCommit ?? 'missing'}; publish this package again.`
		case 'credential_entry': {
			const label = reason.name ?? reason.credentialId ?? 'a credential'
			const via =
				reason.via.length > 1 ? ` (via ${reason.via.slice(1).join(' → ')})` : ''
			return `Capability set lists credential ${label}${via}.`
		}
		case 'storage_entry': {
			const via =
				reason.via.length > 1 ? ` via ${reason.via.slice(1).join(' → ')}` : ''
			if (reason.assumed) {
				return `Package storage is assumed for ${reason.storageId}${via} because the published source could not be read.`
			}
			const matches = reason.matches ?? []
			if (matches.length === 0) {
				return `Capability set lists package storage for ${reason.storageId}${via}.`
			}
			const shown = matches.slice(0, 3).map(formatMatch).join('; ')
			const more =
				matches.length > 3 ? ` (+${String(matches.length - 3)} more)` : ''
			return `Package storage detected${via} at ${shown}${more}.`
		}
		case 'profile_grant_entry':
			return `Capability set lists app access${reason.permissions.length ? ` (${reason.permissions.join(', ')})` : ''}.`
		case 'realtime_entry':
			return `Published manifest opts in to anonymous realtime (kody.app.realtime.anonymous: "${reason.anonymousRealtime}").`
		case 'manifest_field':
			return `Published manifest for source ${reason.sourceId} declares kody.${reason.field}.`
		case 'credential_needs': {
			const executor = reason.executorNeedCount ?? 0
			const keys =
				reason.needs && reason.needs.length > 0
					? ` (${reason.needs.map((need) => need.key).join(', ')})`
					: ''
			if (executor > 0 && executor >= reason.needCount) {
				return `Source ${reason.sourceId} has ${String(executor)} executor-supplied credential need(s)${keys}. Visitors bring these, but a self-published package resolves no credentials at all, so the owner approves going internet-visible.`
			}
			const executorNote =
				executor > 0 ? ` (${String(executor)} of them executor-supplied)` : ''
			return `Source ${reason.sourceId} has ${String(reason.needCount)} credential need(s)${keys} in its published closure${executorNote}. Publisher-supplied needs always need the owner's approval.`
		}
		case 'not_audited':
			return 'No security audit with verdict pass is recorded for the current published commit and capability fingerprint.'
		case 'audit_not_passed':
			return reason.verdict === 'do_not_approve'
				? 'The security audit for this version has verdict do_not_approve (a critical criterion failed).'
				: 'The security audit for this version has verdict fix_first (a high criterion failed or a critical or high criterion was not checked).'
		case 'not_permitted':
			return 'The caller does not have package:publish on this package.'
		default: {
			const exhaustive: never = reason
			return String(exhaustive)
		}
	}
}

/**
 * Build the agent/owner-facing detail for a self-publish blocker. Reasons are
 * already collected by evaluateSelfPublish; this only formats them.
 */
export function buildSelfPublishBlockerDetail(input: {
	blocker: SelfPublishBlocker
	reasons: Array<SelfPublishBlockerReason>
	approvalUrl?: string
}): SelfPublishBlockerDetail {
	const reasonText =
		input.reasons.length > 0
			? input.reasons.map(formatReason).join(' ')
			: defaultBlockerSentence(input.blocker)
	const approval = input.approvalUrl
		? ` Owner approves at ${input.approvalUrl}.`
		: ''
	return {
		blocker: input.blocker,
		reasons: input.reasons,
		message: `${reasonText}${approval}`.trim(),
	}
}

function defaultBlockerSentence(blocker: SelfPublishBlocker) {
	switch (blocker) {
		case 'unpublished':
			return 'A package in the tree is unpublished.'
		case 'stale_dependencies':
			return 'A dependency republished since this package was published.'
		case 'declares_credentials':
			return 'The package or its tree declares credentials.'
		case 'declares_capabilities':
			return 'The package or its tree declares capabilities other than credentials.'
		case 'not_audited':
			return 'No passing security audit is recorded for this version.'
		case 'audit_not_passed':
			return 'The security audit for this version did not pass.'
		case 'not_permitted':
			return 'The caller may not publish this package.'
		default: {
			const exhaustive: never = blocker
			return String(exhaustive)
		}
	}
}

export function credentialAndStorageReasonsFromEntries(
	entries: ReadonlyArray<CapabilitySetEntry>,
	storageMatchesByPackageId?: Map<
		string,
		Array<PackageStorageMatch> | 'assumed'
	>,
): {
	blocker: 'declares_credentials' | 'declares_capabilities'
	reasons: Array<SelfPublishBlockerReason>
} | null {
	if (entries.length === 0) return null
	const hasCredential = entries.some((entry) => entry.kind === 'credential')
	const reasons: Array<SelfPublishBlockerReason> = []
	for (const entry of entries) {
		if (entry.kind === 'credential') {
			reasons.push({
				kind: 'credential_entry',
				credentialId: entry.credentialId,
				name: entry.name,
				via: [...entry.via],
			})
			continue
		}
		if (entry.kind === 'realtime') {
			reasons.push({
				kind: 'realtime_entry',
				anonymousRealtime: entry.anonymousRealtime ?? 'receive',
			})
			continue
		}
		if (entry.kind === 'profile-grant') {
			reasons.push({
				kind: 'profile_grant_entry',
				permissions: [...(entry.profileGrant?.permissions ?? [])],
			})
			continue
		}
		const detection = entry.storageId
			? storageMatchesByPackageId?.get(entry.storageId)
			: undefined
		reasons.push({
			kind: 'storage_entry',
			storageId: entry.storageId ?? 'unknown',
			via: [...entry.via],
			...(detection === 'assumed'
				? { assumed: true as const }
				: detection && detection.length > 0
					? { matches: detection }
					: {}),
		})
	}
	return {
		blocker: hasCredential ? 'declares_credentials' : 'declares_capabilities',
		reasons,
	}
}
