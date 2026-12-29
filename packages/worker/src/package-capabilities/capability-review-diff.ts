import { describeCapabilityReviewAppAccess } from '#universal/capability-review-app-access.ts'
import { capabilityReviewRowKey } from '#universal/capability-review-row-key.ts'
import { isCredentialKind } from '#universal/credential-contracts.ts'
import type { AccountPackageCapabilityChange } from '#universal/loader-data.ts'
import { credentialKindLabel } from '#universal/credentials-list.ts'
import {
	capabilityEntrySignature,
	type CapabilitySetEntry,
} from './capability-set.ts'
import type { PackageCapabilityDeclarations } from './compute-package-capability-set.ts'
import type { PackageDependencySnapshot } from './dependency-snapshot.ts'

type ReviewRow = {
	key: string
	signature: string
	group: AccountPackageCapabilityChange['group']
	label: string
	description: string
	providerPackage?: string
	from?: string
	grantTarget?: AccountPackageCapabilityChange['grantTarget']
	hosts?: Array<string>
}

function entryRow(
	entry: CapabilitySetEntry,
	entries: ReadonlyArray<CapabilitySetEntry>,
	dependencies: PackageDependencySnapshot['dependencies'] | undefined,
): ReviewRow {
	const common = {
		key: capabilityReviewRowKey(entry),
		signature: capabilityEntrySignature(entry),
	}
	switch (entry.kind) {
		case 'credential': {
			const kind = entry.credentialKind ?? 'secret'
			return {
				...common,
				group: 'credential',
				label: entry.name ?? 'Credential',
				description: [
					isCredentialKind(kind) ? credentialKindLabel(kind) : kind,
					entry.placement,
					entry.ownerCredentialForVisitors
						? 'Publisher-supplied for visitors'
						: null,
					entry.hosts.length
						? `Allowed hosts: ${entry.hosts.join(', ')}`
						: 'No allowed hosts',
				]
					.filter(Boolean)
					.join(' · '),
				hosts: entry.hosts,
			}
		}
		case 'storage':
			return {
				...common,
				group: 'capability',
				label: 'Package storage',
				description:
					entry.storageAccess === 'read' ? 'Read only' : 'Read and write',
			}
		case 'profile-grant': {
			const grant = entry.profileGrant
			const name =
				grant?.resourceType === 'credential'
					? entries.find((item) => item.credentialId === grant.resourceId)?.name
					: grant?.resourceType === 'package'
						? dependencies
								?.find((item) => item.packageId === grant.resourceId)
								?.kodyId.replace(/[-_]+/g, ' ')
								.replace(/^./, (letter) => letter.toUpperCase())
						: undefined
			return {
				...common,
				group: 'app access grant',
				label: 'App access',
				description: describeCapabilityReviewAppAccess(
					entry.profileGrant,
					entry.name,
				),
				grantTarget: grant && {
					resourceType: grant.resourceType,
					resourceId: grant.resourceId,
					name,
				},
			}
		}
		case 'realtime':
			return {
				...common,
				group: 'app access grant',
				label: 'Anonymous realtime',
				description:
					entry.anonymousRealtime === 'two-way'
						? 'Send and receive messages'
						: 'Receive broadcasts only',
			}
	}
}

function declarationRows(
	declarations: PackageCapabilityDeclarations,
	includeNeeds: boolean,
): Array<ReviewRow> {
	return [
		...(includeNeeds ? (declarations.credentialNeeds ?? []) : []).map(
			(need): ReviewRow => ({
				key: `need:${need.needKey}`,
				signature: JSON.stringify([
					need.provider,
					need.secretProviderPackage,
					need.invalid,
				]),
				group: 'credential need',
				label: need.needKey,
				providerPackage: need.secretProviderPackage,
				from: need.from,
				description: [
					need.provider ? `${need.provider} credential` : 'Needs a credential',
					need.invalid ?? need.description,
				]
					.filter(Boolean)
					.join(' · '),
			}),
		),
		...declarations.manifestFields.map((item): ReviewRow => ({
			key: `field:${item.field}:${item.via.join('/')}`,
			signature: item.field,
			group: 'capability',
			label: 'Declared capability',
			description: item.field,
		})),
	]
}

export function readCapabilityReviewEntries(
	json: string,
): Array<CapabilitySetEntry> {
	const entries: unknown = JSON.parse(json)
	if (!Array.isArray(entries))
		throw new Error('Invalid capability approval snapshot')
	return entries as Array<CapabilitySetEntry>
}

export function diffCapabilityReview(input: {
	before: Array<CapabilitySetEntry>
	after: Array<CapabilitySetEntry>
	beforeDeclarations?: PackageCapabilityDeclarations
	afterDeclarations?: PackageCapabilityDeclarations
	beforeDependencies?: PackageDependencySnapshot['dependencies']
	afterDependencies?: PackageDependencySnapshot['dependencies']
}): Array<AccountPackageCapabilityChange> {
	const before = input.before.map((entry) =>
		entryRow(entry, input.before, input.beforeDependencies),
	)
	const after = input.after.map((entry) =>
		entryRow(entry, input.after, input.afterDependencies),
	)
	if (input.beforeDeclarations && input.afterDeclarations) {
		const includeNeeds =
			input.beforeDeclarations.credentialNeeds != null &&
			input.afterDeclarations.credentialNeeds != null
		before.push(...declarationRows(input.beforeDeclarations, includeNeeds))
		after.push(...declarationRows(input.afterDeclarations, includeNeeds))
	}
	const previous = new Map<string, Array<ReviewRow>>()
	for (const row of before) {
		const rows = previous.get(row.key) ?? []
		rows.push(row)
		previous.set(row.key, rows)
	}
	const changed: Array<AccountPackageCapabilityChange> = []
	const record = (
		prior: ReviewRow | undefined,
		next: ReviewRow | undefined,
	) => {
		const row = next ?? prior
		if (!row) return
		changed.push({
			group: row.group,
			label: row.label,
			change: !prior ? 'added' : next ? 'changed' : 'removed',
			before: prior?.description,
			after: next?.description,
			beforeProviderPackage: prior?.providerPackage,
			afterProviderPackage: next?.providerPackage,
			from: row.from,
			grantTarget: row.grantTarget,
			row: next?.key,
		})
		const oldHosts = new Set(prior?.hosts)
		const newHosts = new Set(next?.hosts)
		for (const host of newHosts) {
			if (!oldHosts.has(host))
				changed.push({
					group: 'host',
					label: host,
					change: 'added',
					after: row.label,
				})
		}
		for (const host of oldHosts) {
			if (!newHosts.has(host))
				changed.push({
					group: 'host',
					label: host,
					change: 'removed',
					before: row.label,
				})
		}
	}
	// Match unchanged rows before pairing changes for a credential with multiple grants.
	const unmatched = after.filter((row) => {
		const rows = previous.get(row.key)
		const index =
			rows?.findIndex((prior) => prior.signature === row.signature) ?? -1
		if (index < 0) return true
		rows?.splice(index, 1)
		return false
	})
	for (const row of unmatched) record(previous.get(row.key)?.shift(), row)
	for (const rows of previous.values())
		for (const row of rows) record(row, undefined)
	return changed
}
