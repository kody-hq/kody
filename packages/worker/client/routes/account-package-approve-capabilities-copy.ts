import { isCredentialKind } from '#universal/credential-contracts.ts'
import { credentialKindLabel } from '#universal/credentials-list.ts'
import { describeCapabilityReviewAppAccess } from '#universal/capability-review-app-access.ts'
import type { AccountPackageApproveCapabilitiesLoaderData } from '#universal/loader-data.ts'

export type CapabilityEntry =
	AccountPackageApproveCapabilitiesLoaderData['entries'][number]

/**
 * The dependency on an entry's reach path, or null when only the package
 * itself reaches it. Deduped rows keep the longest path, so a dependency path
 * does not rule out the package also using the entry directly.
 */
export function reachingDependency(entry: CapabilityEntry) {
	return entry.via.length > 1 ? (entry.via.at(-1) ?? null) : null
}

function credentialKindText(kind: string | undefined) {
	if (kind === undefined) return credentialKindLabel('secret')
	return isCredentialKind(kind) ? credentialKindLabel(kind) : kind
}

function credentialReachText(entry: CapabilityEntry) {
	const dependency = reachingDependency(entry)
	if (dependency) return `reachable through its dependency ${dependency}`
	switch (entry.source) {
		case 'need':
			return entry.needKey
				? `fills its declared ${entry.needKey} credential`
				: 'fills a credential it declares'
		case 'mount':
			return 'declared by this package'
		case 'grant':
			return 'you granted this package access'
		case 'package':
			return 'saved for this package only'
		case undefined:
			return 'used by this package'
		default: {
			const exhaustive: never = entry.source
			throw new Error(`Unknown credential source: ${String(exhaustive)}`)
		}
	}
}

export function credentialSummary(entry: CapabilityEntry) {
	return `${credentialKindText(entry.credentialKind)} · ${credentialReachText(entry)}. ${
		entry.hosts.length > 0
			? `Can only be sent to ${entry.hosts.join(', ')}.`
			: 'No hosts approved yet.'
	}`
}

/**
 * Set when a need still declares the deprecated
 * `ownerCredentialForVisitors` flag, a legacy alias for supplier
 * `publisher`: apps already use the publisher's credentials for every visitor.
 * Remove when: no published package declares `ownerCredentialForVisitors`.
 */
export function credentialVisitorsNote(entry: CapabilityEntry) {
	if (!entry.ownerCredentialForVisitors) return null
	const need = entry.needKey ? `The ${entry.needKey} need` : 'A need'
	return `${need} sets ownerCredentialForVisitors, which is deprecated: it is a legacy alias for supplier “publisher”. The app already uses the publisher’s credentials for every visitor.`
}

export const noCapabilitiesMessage =
	'This package uses no credentials or other capabilities.'

export type UnboundNeed =
	AccountPackageApproveCapabilitiesLoaderData['unboundNeeds'][number]

function declaringDependency(item: { from?: string; via: Array<string> }) {
	if (item.from) return item.from
	return item.via.length > 1 ? (item.via.at(-1) ?? null) : null
}

export function unboundNeedSummary(need: UnboundNeed) {
	const what = need.secretProviderPackage
		? 'Secret provider'
		: need.provider
			? `${need.provider} credential`
			: 'Credential'
	const dependency = declaringDependency(need)
	return `${what} · ${dependency ? `declared by its dependency ${dependency}` : 'declared by this package'}`
}

export function unboundNeedState(need: UnboundNeed) {
	if (need.invalid) return `Invalid declaration: ${need.invalid}`
	if (need.secretProviderPackage) {
		return 'Filled by your secret provider binding, not a saved credential. See Details for the provider package'
	}
	return 'No credential bound yet'
}

const manifestFieldLabels: Record<string, string> = {
	secretMounts: 'Secret mounts',
	secretProvider: 'Secret provider',
	subscriptions: 'Event subscriptions',
	emits: 'Emitted events',
	jobs: 'Scheduled jobs',
	webhooks: 'Webhooks',
}

export function manifestFieldLabel(field: string) {
	return manifestFieldLabels[field] ?? field
}

export function declaredFieldSummary(item: {
	field: string
	via: Array<string>
}) {
	const dependency = declaringDependency(item)
	return dependency
		? `Its dependency ${dependency} declares kody.${item.field}.`
		: `This package declares kody.${item.field}.`
}

type SelfPublishReason = NonNullable<
	AccountPackageApproveCapabilitiesLoaderData['selfPublishBlocker']
>['reasons'][number]

function namedNeeds(needs: NonNullable<SelfPublishReason['needs']>) {
	return needs
		.map((need) =>
			need.description.trim()
				? `${need.key} (${need.description.trim().replace(/[.!?]$/, '')})`
				: need.key,
		)
		.join(', ')
}

/** Plain-language line for one reason self-publish does not apply. */
function selfPublishReasonText(
	reason: SelfPublishReason,
	rootSourceId: string,
) {
	const who =
		reason.sourceId && reason.sourceId !== rootSourceId
			? 'A dependency'
			: 'This package'
	switch (reason.kind) {
		case 'credential_needs': {
			const count = reason.needCount ?? reason.needs?.length ?? 1
			const needs =
				reason.needs && reason.needs.length > 0
					? `: ${namedNeeds(reason.needs)}`
					: ''
			const executor = reason.executorNeedCount ?? 0
			const visitors =
				executor > 0 && executor >= count
					? ' Visitors supply these, but going internet-visible still needs your approval.'
					: ''
			return `${who} declares ${count === 1 ? 'a credential need' : `${String(count)} credential needs`}${needs}.${visitors}`
		}
		case 'credential_entry': {
			const label = reason.name ?? 'a credential'
			const dependency =
				reason.via && reason.via.length > 1 ? reason.via.at(-1) : null
			return dependency
				? `Its dependency ${dependency} can use ${label}.`
				: `It can use ${label}.`
		}
		case 'storage_entry': {
			if (reason.assumed) {
				return 'It is assumed to use package storage because its published source could not be read.'
			}
			const matches = reason.matches ?? []
			if (matches.length === 0) return 'It can save and read its own data.'
			const shown = matches
				.slice(0, 3)
				.map(
					(match) => `${match.path}:${String(match.line)} (${match.pattern})`,
				)
				.join(', ')
			const more =
				matches.length > 3 ? ` and ${String(matches.length - 3)} more` : ''
			return `It uses package storage at ${shown}${more}.`
		}
		case 'profile_grant_entry':
			return `It requests app access${reason.permissions?.length ? ` (${reason.permissions.join(', ')})` : ''}.`
		case 'realtime_entry':
			return reason.anonymousRealtime === 'two-way'
				? 'Visitors who are not signed in can open live connections and send messages to its realtime code.'
				: 'Visitors who are not signed in can open live connections that receive its broadcasts.'
		case 'manifest_field':
			return reason.field
				? `${who} declares ${manifestFieldLabel(reason.field).toLowerCase()} (kody.${reason.field}).`
				: `${who} declares a capability.`
		case 'unpublished':
			return `${who} has no published version.`
		case 'stale_dependencies':
			return 'A dependency was published again since this package was. Publish this package again.'
		case 'not_audited':
			return 'No passing security audit is recorded for this version.'
		case 'audit_not_passed':
			return reason.verdict === 'do_not_approve'
				? 'The security audit for this version says do not approve.'
				: 'The security audit for this version says fix first.'
		case 'not_permitted':
			return 'You do not have permission to publish this package.'
		default:
			return 'Something in this package needs your approval.'
	}
}

/** Reason lines without repeats: several sources can share one sentence. */
export function uniqueReasonLines(
	reasons: ReadonlyArray<SelfPublishReason>,
	rootSourceId: string,
) {
	const seen = new Set<string>()
	const lines: Array<{ kind: SelfPublishReason['kind']; text: string }> = []
	for (const reason of reasons) {
		const text = selfPublishReasonText(reason, rootSourceId)
		if (seen.has(text)) continue
		seen.add(text)
		lines.push({ kind: reason.kind, text })
	}
	return lines
}

export function storageSummary(entry: CapabilityEntry) {
	const dependency = reachingDependency(entry)
	if (entry.storageAccess === 'read') {
		return dependency
			? `Its dependency ${dependency} can read its own data. The app cannot save or change it.`
			: 'This package can read its own data. The app cannot save or change it.'
	}
	return dependency
		? `Its dependency ${dependency} can save and read its own data.`
		: 'This package can save and read its own data.'
}

/** Approval card title for a storage entry. */
export function storageTitle(entry: CapabilityEntry) {
	return entry.storageAccess === 'read'
		? 'Package storage (read only)'
		: 'Package storage'
}

export function anonymousRealtimeSummary(entry: CapabilityEntry) {
	return entry.anonymousRealtime === 'two-way'
		? 'Visitors who are not signed in can open live connections and send messages to the app realtime code (kody.app.realtime.anonymous: "two-way").'
		: 'Visitors who are not signed in can open live connections that receive broadcasts. App code never runs for their messages (kody.app.realtime.anonymous: "receive").'
}

export function approvedCapabilitiesPrompt(
	payload: Pick<
		AccountPackageApproveCapabilitiesLoaderData,
		'package' | 'entries' | 'unboundNeeds' | 'declaredFields'
	>,
) {
	const capabilities = [
		...payload.entries.map((entry) => {
			switch (entry.kind) {
				case 'credential': {
					const visitorsNote = credentialVisitorsNote(entry)
					return `Credential ${entry.name ?? 'Unnamed credential'}: ${credentialSummary(entry)}${visitorsNote ? ` ${visitorsNote}` : ''}`
				}
				case 'storage':
					return `${storageTitle(entry)}: ${storageSummary(entry)}`
				case 'realtime':
					return `Anonymous realtime: ${anonymousRealtimeSummary(entry)}`
				case 'profile-grant':
					return `App access: ${describeCapabilityReviewAppAccess(entry.profileGrant)}.`
			}
		}),
		...payload.unboundNeeds.map(
			(need) =>
				`Credential need ${need.needKey}: ${unboundNeedSummary(need)}. ${unboundNeedState(need)}.`,
		),
		...payload.declaredFields.map(
			(item) =>
				`${manifestFieldLabel(item.field)}: ${declaredFieldSummary(item)}`,
		),
	]
	return capabilities.length > 0
		? `I approved the capability set for the Kody package ${payload.package.name}:\n${capabilities.map((capability) => `- ${capability}`).join('\n')}`
		: `I approved the capability set for the Kody package ${payload.package.name}. ${noCapabilitiesMessage}`
}

const credentialValuesNote = 'Credential values are never shown.'

/**
 * Title and introduction for the approvals on this page. Leave internet
 * visibility out of credential-only reviews; a folded `went_public` request
 * reads as the capability-set approval for internet-visible serving.
 */
export function approveCapabilitiesPageCopy(
	payload: AccountPackageApproveCapabilitiesLoaderData,
	alreadyApproved: boolean,
) {
	if (alreadyApproved) {
		return {
			title: 'Package capabilities',
			description: `Review what this package can use. ${credentialValuesNote}`,
			mentionInternet: true,
		}
	}
	const pending = payload.pendingApprovals
	const unfolded = pending.filter(
		(approval) => approval.id !== payload.goPublicRequestId,
	)
	const hasWentPublic = pending.some(
		(approval) => approval.reason === 'went_public',
	)
	const hasCredentialNeeds = pending.some(
		(approval) => approval.reason === 'credential_needs_changed',
	)
	if (
		unfolded.length > 0 &&
		hasCredentialNeeds &&
		!hasWentPublic &&
		!payload.review.isHeld
	) {
		return {
			title: 'Approve credential needs',
			description: `Review the credential needs before publishing the newer version. ${credentialValuesNote}`,
			mentionInternet: false,
		}
	}
	if (unfolded.length > 0 && hasWentPublic) {
		return {
			title: 'Approve package changes',
			description: hasCredentialNeeds
				? `Review the credential and internet-visibility changes, then approve each one. ${credentialValuesNote}`
				: `Approving turns on internet-visible serving for this package. ${credentialValuesNote}`,
			mentionInternet: true,
		}
	}
	if (payload.goPublicRequestId) {
		return {
			title: 'Approve internet-visible capabilities',
			description: payload.fingerprintMatchesApproval
				? `Check what this package can use, then approve once. That turns on internet-visible serving. ${credentialValuesNote}`
				: `Check what this package can use, then approve once. That records the capability set and turns on internet-visible serving. ${credentialValuesNote}`,
			mentionInternet: true,
		}
	}
	if (
		!payload.package.isInternetVisible &&
		payload.appAccessReview?.status === 'pending'
	) {
		const reasons = payload.appAccessReview.reasons.join(' ')
		return {
			title: 'Approve app access',
			description: `Kody could not check statically what this app calls${reasons ? `: ${reasons}` : '.'} The access it asks for beyond what it already has waits for you. Approving lets the app act for its publisher with this access. It does not make the app internet-visible. ${credentialValuesNote}`,
			mentionInternet: true,
		}
	}
	if (payload.package.isInternetVisible) {
		return {
			title: 'Approve internet-visible capabilities',
			description: payload.review.isHeld
				? `Review what the newer version would be able to use before you approve. ${credentialValuesNote}`
				: `This package is served on the public internet. Check what it can use before you approve. ${credentialValuesNote}`,
			mentionInternet: true,
		}
	}
	return {
		title: 'Approve internet-visible capabilities',
		description: `Check what this package can use, then approve once to record the capability set it may use on the public internet. ${credentialValuesNote}`,
		mentionInternet: true,
	}
}

export function capabilityReviewSummary(
	changes: AccountPackageApproveCapabilitiesLoaderData['review']['changes'],
) {
	const groups = new Map<
		string,
		{ count: number; group: string; change: string }
	>()
	for (const { group, change } of changes) {
		const key = `${group}:${change}`
		const item = groups.get(key)
		if (item) item.count++
		else groups.set(key, { count: 1, group, change })
	}
	return Array.from(groups.values(), ({ count, group, change }) => {
		const label =
			count === 1
				? group
				: group === 'capability'
					? 'capabilities'
					: `${group}s`
		return `${count} ${label} ${change}`
	}).join(', ')
}

export function capabilityReviewReason(
	payload: AccountPackageApproveCapabilitiesLoaderData,
) {
	const credentialApprovals = payload.pendingApprovals.filter(
		(approval) =>
			!payload.review.separatePausedChanges ||
			approval.pendingCommit === payload.publishedCommit,
	)
	if (
		credentialApprovals.some((approval) =>
			approval.credentialChanges?.some((change) => change.change === 'added'),
		)
	)
		return 'A newer version declared a credential since you last approved.'
	if (
		credentialApprovals.some(
			(approval) => approval.reason === 'credential_needs_changed',
		)
	)
		return 'A newer version changed which credentials it needs.'
	if (
		payload.review.isHeld &&
		payload.review.changes.some(
			(change) =>
				change.group === 'credential need' && change.change !== 'removed',
		)
	)
		return 'A newer version added or changed a credential need. The previous version keeps running until you approve.'
	if (payload.review.isHeld)
		return 'A newer version asks for access outside the last approved set. The previous version keeps running until you approve.'
	if (!payload.fingerprintMatchesApproval)
		return 'You need to approve because the current version’s capabilities do not match an approved set.'
	return null
}

/** Heading of the decision bar: how many approvals wait on the owner. */
export function decisionHeading(count: number) {
	if (count === 0) return 'Nothing waits for you'
	return count === 1 ? '1 decision waits' : `${String(count)} decisions wait`
}

/** Lede under "What this package may do". */
export function capabilityListLede(input: {
	isInternetVisible: boolean
	mentionInternet: boolean
	hasUnboundNeeds: boolean
	isHeld: boolean
}) {
	// A separate credential-needs pause leaves the list on the serving
	// version. A held capability review describes the newer version.
	const lede = !input.mentionInternet
		? 'The previously published version can use these.'
		: input.isHeld
			? 'The newer version will have this access if you approve.'
			: input.isInternetVisible
				? 'The published version has this access. It is internet-visible, so requests from anyone can run code that uses it.'
				: 'The published version will have this access.'
	return input.hasUnboundNeeds
		? `${lede} Approving does not connect the credentials it still needs.`
		: lede
}
