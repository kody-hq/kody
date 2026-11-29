import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import type { PackageAppAnonymousRealtimeMode } from '#worker/package-registry/types.ts'

/**
 * Why a package reaches a credential. `need` fills a declared
 * `kody.credentials` key, `mount` a declared `kody.secretMounts` name,
 * `grant` is a credential the owner granted this package, and `package` is
 * the package's own package-scoped credential.
 */
export type CapabilityCredentialSource = 'need' | 'mount' | 'grant' | 'package'

/**
 * One reachable surface in a package's resolved capability set.
 * Fingerprints ignore `via` and display-only fields (`name`, `source`, and
 * `needKey` unless the need shares the credential with visitors).
 */
export type CapabilitySetEntry = {
	/**
	 * `realtime` is the app's `kody.app.realtime.anonymous` opt-in: sockets
	 * from visitors who are not signed in to the owning org. `profile-grant`
	 * is a grant this version's app profile needs (ADR 0104).
	 */
	kind: 'credential' | 'storage' | 'realtime' | 'profile-grant'
	/** Stable credential id (#3442). Required when kind is credential. */
	credentialId?: string
	/** Display name only; never part of the fingerprint. */
	name?: string
	/** Display only: how the package reaches this credential. */
	source?: CapabilityCredentialSource
	/**
	 * The declared `kody.credentials` key a `need` fills. Display only, except
	 * on an entry visitors may use, where it is part of the fingerprint.
	 */
	needKey?: string
	/**
	 * Deprecated no-op on the need. Still part of the fingerprint so existing
	 * approvals stay stable.
	 */
	ownerCredentialForVisitors?: true
	credentialKind?: string
	hosts: Array<string>
	placement?: string | null
	/** Package path that reaches this entry (root first). */
	via: Array<string>
	/** Storage grant package id when kind is storage. */
	storageId?: string
	/** Anonymous realtime mode when kind is realtime. */
	anonymousRealtime?: PackageAppAnonymousRealtimeMode
	/** The grant when kind is profile-grant. */
	profileGrant?: PackageAppProfileGrantEntry
}

export type PackageAppProfileGrantEntry = {
	resourceType: string
	resourceId: string
	permissions: Array<string>
}

export type CapabilitySet = {
	entries: Array<CapabilitySetEntry>
	fingerprint: string
}

type CanonicalFingerprintEntry = {
	kind: CapabilitySetEntry['kind']
	credentialId?: string
	credentialKind?: string
	hosts: Array<string>
	placement?: string | null
	needKey?: string
	ownerCredentialForVisitors?: true
	storageId?: string
	anonymousRealtime?: PackageAppAnonymousRealtimeMode
	profileGrant?: PackageAppProfileGrantEntry
}

function sortHosts(hosts: ReadonlyArray<string>) {
	return [...hosts].map((host) => host.trim().toLowerCase()).sort()
}

function toCanonicalEntry(
	entry: CapabilitySetEntry,
): CanonicalFingerprintEntry {
	if (entry.kind === 'credential') {
		return {
			kind: 'credential',
			credentialId: entry.credentialId,
			credentialKind: entry.credentialKind ?? 'secret',
			hosts: sortHosts(entry.hosts),
			placement: entry.placement ?? null,
			// Only opted-in entries carry these, so fingerprints of sets
			// without visitor sharing stay what they were.
			...(entry.ownerCredentialForVisitors
				? {
						needKey: entry.needKey ?? '',
						ownerCredentialForVisitors: true as const,
					}
				: {}),
		}
	}
	if (entry.kind === 'profile-grant') {
		return {
			kind: 'profile-grant',
			hosts: [],
			profileGrant: {
				resourceType: entry.profileGrant?.resourceType ?? '',
				resourceId: entry.profileGrant?.resourceId ?? '',
				permissions: [...(entry.profileGrant?.permissions ?? [])].sort(),
			},
		}
	}
	if (entry.kind === 'realtime') {
		return {
			kind: 'realtime',
			anonymousRealtime: entry.anonymousRealtime,
			hosts: [],
		}
	}
	return {
		kind: 'storage',
		storageId: entry.storageId,
		hosts: [],
	}
}

function canonicalKey(entry: CanonicalFingerprintEntry) {
	return JSON.stringify(entry)
}

/**
 * Deduplicate by fingerprint identity, prefer longer `via` paths when merging
 * display rows so the UI can show how a credential was reached.
 */
export function dedupeCapabilityEntries(
	entries: ReadonlyArray<CapabilitySetEntry>,
): Array<CapabilitySetEntry> {
	const byKey = new Map<string, CapabilitySetEntry>()
	for (const entry of entries) {
		const key = canonicalKey(toCanonicalEntry(entry))
		const existing = byKey.get(key)
		if (!existing || entry.via.length > existing.via.length) {
			byKey.set(key, {
				...entry,
				hosts: sortHosts(entry.hosts),
			})
		}
	}
	return Array.from(byKey.values()).sort((left, right) =>
		canonicalKey(toCanonicalEntry(left)).localeCompare(
			canonicalKey(toCanonicalEntry(right)),
		),
	)
}

/**
 * Whether `entries` asks for nothing beyond `approvedEntries`: the same set or
 * a narrower one, compared on the fields fingerprints cover.
 */
export function capabilityEntriesWithin(
	entries: ReadonlyArray<CapabilitySetEntry>,
	approvedEntries: ReadonlyArray<CapabilitySetEntry>,
): boolean {
	const approved = new Set(
		approvedEntries.map((entry) => canonicalKey(toCanonicalEntry(entry))),
	)
	return entries.every((entry) =>
		approved.has(canonicalKey(toCanonicalEntry(entry))),
	)
}

export const fingerprintCapabilityEntries = Effect.fn(
	'package-capabilities.capability-set.fingerprintCapabilityEntries',
)(function* (entries: ReadonlyArray<CapabilitySetEntry>) {
	const canonical = dedupeCapabilityEntries(entries).map(toCanonicalEntry)
	return yield* legacy('sha256.sha256Hex', () =>
		sha256Hex(JSON.stringify(canonical)),
	)
})

export const buildCapabilitySet = Effect.fn(
	'package-capabilities.capability-set.buildCapabilitySet',
)(function* (entries: ReadonlyArray<CapabilitySetEntry>) {
	const deduped = dedupeCapabilityEntries(entries)
	return {
		entries: deduped,
		fingerprint: yield* fingerprintCapabilityEntries(deduped),
	} satisfies CapabilitySet
})

export function capabilitySetsEqual(
	leftFingerprint: string,
	rightFingerprint: string,
) {
	return leftFingerprint === rightFingerprint
}

const decodeJsonUnknown = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Unknown),
)

/**
 * Credential ids an approved set lets visitors use, by need key. Reads the
 * stored `capability_set_json`; anything unreadable approves nothing.
 */
export function visitorCredentialIdsByNeedKey(
	capabilitySetJson: string,
): Map<string, Set<string>> {
	const byKey = new Map<string, Set<string>>()
	const decoded = decodeJsonUnknown(capabilitySetJson)
	if (Option.isNone(decoded)) return byKey
	const parsed = decoded.value
	if (!Array.isArray(parsed)) return byKey
	for (const entry of parsed as Array<Partial<CapabilitySetEntry> | null>) {
		if (
			entry?.kind !== 'credential' ||
			entry.ownerCredentialForVisitors !== true ||
			typeof entry.needKey !== 'string' ||
			typeof entry.credentialId !== 'string'
		) {
			continue
		}
		const ids = byKey.get(entry.needKey) ?? new Set<string>()
		ids.add(entry.credentialId)
		byKey.set(entry.needKey, ids)
	}
	return byKey
}
