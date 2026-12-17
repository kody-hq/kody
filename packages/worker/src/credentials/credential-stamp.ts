import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'

const credentialStampVersion = 1 as const

export type CredentialDepStamp = {
	packageId: string
	publishedCommit: string
	stampHash: string
}

export type CredentialStamp = {
	version: typeof credentialStampVersion
	keys: Array<string>
	depStamps: Array<CredentialDepStamp>
	stampHash: string
}

/** Checks the stored stamp's schema version and shape, not its hash. */
export function isStoredCredentialStamp(
	value: unknown,
): value is CredentialStamp {
	if (value == null || typeof value !== 'object' || Array.isArray(value)) {
		return false
	}
	const record = value as Record<string, unknown>
	return (
		record.version === credentialStampVersion &&
		typeof record.stampHash === 'string' &&
		Array.isArray(record.keys) &&
		record.keys.every((key) => typeof key === 'string') &&
		Array.isArray(record.depStamps) &&
		record.depStamps.every(isCredentialDepStamp)
	)
}

function isCredentialDepStamp(value: unknown): value is CredentialDepStamp {
	if (value == null || typeof value !== 'object' || Array.isArray(value)) {
		return false
	}
	const record = value as Record<string, unknown>
	return (
		typeof record.packageId === 'string' &&
		typeof record.publishedCommit === 'string' &&
		typeof record.stampHash === 'string'
	)
}

/** Content hash over sorted keys and dependency stamp pins. */
async function computeCredentialStampHash(input: {
	keys: ReadonlyArray<string>
	depStamps: ReadonlyArray<CredentialDepStamp>
}): Promise<string> {
	const payload = {
		keys: [...input.keys].sort(),
		depStamps: [...input.depStamps]
			.map((dep) => ({
				packageId: dep.packageId,
				publishedCommit: dep.publishedCommit,
				stampHash: dep.stampHash,
			}))
			.sort((left, right) => left.packageId.localeCompare(right.packageId)),
	}
	return sha256Hex(canonicalJsonStringify(payload))
}

export async function sealCredentialStamp(input: {
	keys: ReadonlyArray<string>
	depStamps?: ReadonlyArray<CredentialDepStamp>
}): Promise<CredentialStamp> {
	const keys = [...input.keys].sort()
	const depStamps = [...(input.depStamps ?? [])].sort((left, right) =>
		left.packageId.localeCompare(right.packageId),
	)
	const stampHash = await computeCredentialStampHash({ keys, depStamps })
	return {
		version: credentialStampVersion,
		keys,
		depStamps,
		stampHash,
	}
}
