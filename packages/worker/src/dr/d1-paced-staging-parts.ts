import {
	sha256HexOfBytes,
	sha256HexOfText,
} from '@kody-internal/shared/backup-d1-paced-encode.ts'
import { parsePacedD1PartsPointer } from '@kody-internal/shared/backup-d1-paced-read.ts'
import type { PacedD1TableManifest } from '@kody-internal/shared/backup-d1-paced.ts'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
} from './backup-s3.ts'

// A part PUT can complete after the writer loses its lease. Never replace a
// part in place, even conditionally: the new holder can legitimately select
// the original bytes and their original ETag again. A conflicting part gets
// a digest-qualified key under the same staging lifecycle policy. The saved
// digest selects it without changing existing checkpoints or sealed keys.
export async function putStagingPart(
	s3: DrBackupS3Client,
	key: string,
	text: string,
	digest: string,
	options?: { contentType: string; version?: string },
) {
	const create = async (target: string) => {
		try {
			await s3.put(target, text, {
				contentType: options?.contentType ?? 'text/tab-separated-values',
				ifNoneMatch: '*',
			})
			return true
		} catch (error) {
			if (!(error instanceof DrBackupPreconditionFailedError)) throw error
			// A previous attempt, including a lost PUT response, can already
			// have staged the exact bytes we want.
			const bytes = await s3.getBytes(target)
			return bytes !== null && (await sha256HexOfBytes(bytes)) === digest
		}
	}
	if (await create(key)) return key
	const alternate = `${key}.${options?.version ?? digest}`
	if (!(await create(alternate))) {
		throw new Error(`paced D1 staging part conflicts with its digest: ${key}`)
	}
	return alternate
}

type TipDigests = Pick<PacedD1TableManifest, 'dataSha256' | 'indexSha256'>

// The manifest names both chains, not the serialized pointer's hash. Either
// chain can stay the same across attempts while the other one changes.
export function stagingTipVersion(expected: TipDigests) {
	return `${expected.dataSha256}.${expected.indexSha256}`
}

/** Resolve the immutable tip selected by the table manifest. A missing or
 * stale tip cannot stand in for an empty table, even for a delta's base. */
export async function readStagingTip(
	s3: DrBackupS3Client,
	key: string,
	kind: 'data' | 'index',
	expected: TipDigests,
) {
	for (const candidate of [key, `${key}.${stagingTipVersion(expected)}`]) {
		const raw = await s3.getText(candidate)
		if (!raw) continue
		const pointer = parsePacedD1PartsPointer(raw.text)
		if (pointer) {
			if (
				pointer.dataSha256 !== expected.dataSha256 ||
				pointer.indexSha256 !== expected.indexSha256
			)
				continue
		} else if (
			(await sha256HexOfText(raw.text)) !==
			(kind === 'data' ? expected.dataSha256 : expected.indexSha256)
		)
			continue
		return { key: candidate, text: raw.text, pointer }
	}
	throw new Error(`paced D1 missing or mismatched staging ${kind} tip: ${key}`)
}

export async function readStagingPart(
	s3: DrBackupS3Client,
	key: string,
	expected: string,
) {
	const first = await s3.getBytes(key)
	const actual = first && (await sha256HexOfBytes(first))
	if (first && actual === expected) return first
	const alternate = await s3.getBytes(`${key}.${expected}`)
	if (alternate && (await sha256HexOfBytes(alternate)) === expected)
		return alternate
	if (!first && !alternate) throw new Error(`paced D1 missing object: ${key}`)
	throw new Error(
		`paced D1 seal verify failed for ${key}: sha256 ${actual} vs ${expected}`,
	)
}
