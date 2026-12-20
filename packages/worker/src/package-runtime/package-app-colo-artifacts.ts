import { readStoredCredentialNeeds } from '#worker/credentials/credential-needs.ts'
import {
	observeCredentialNeedsD1,
	reportCredentialNeedsD1Failure,
} from '#worker/credentials/credential-needs-d1-telemetry.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { deferWork } from '#worker/deferred-work.ts'
import {
	recordServerTimingPhase,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'

export type PackageAppArtifactProjection = {
	revision: string
	epoch: number
	hostname: string | null
}

type Identity = {
	ownerId: string
	packageId: string
	sourceId: string
	publishedCommit: string
}

export function createPackageAppColoArtifacts(
	identity: Identity,
	projection: PackageAppArtifactProjection,
) {
	const tuple = [
		identity.ownerId,
		identity.packageId,
		identity.sourceId,
		identity.publishedCommit,
	]
	const writes: Array<() => Promise<unknown>> = []
	let cache: Promise<Cache | null> | undefined
	function open() {
		return (cache ??= Promise.resolve()
			.then(() => caches.open('kody-package-app-artifacts-v1'))
			.catch((error: unknown) => {
				console.warn('package-app-artifact-cache-open-failed', error)
				return null
			}))
	}
	async function read<T>(
		kind: 'template' | 'credential-needs',
		decode: (payload: unknown) => T | null,
	) {
		const key = JSON.stringify([
			1,
			kind,
			...tuple,
			...(kind === 'credential-needs'
				? [projection.epoch, projection.revision]
				: []),
		])
		const url =
			'https://package-app-artifacts.invalid/' + encodeURIComponent(key)
		const store = await open()
		let value: T | null = null
		try {
			const response = await store?.match(url)
			const entry = (await response?.json()) as
				| { key?: unknown; payload?: unknown }
				| undefined
			if (entry?.key === key) value = decode(entry.payload)
		} catch (error) {
			console.warn('package-app-artifact-cache-read-failed', error)
		}
		return {
			value,
			remember(payload: unknown) {
				if (!store) return
				writes.push(() =>
					store.put(
						url,
						Response.json(
							{ key, payload },
							{
								headers: { 'Cache-Control': 'max-age=300' },
							},
						),
					),
				)
			},
		}
	}
	return {
		hostname: projection.hostname,
		read,
		async readCredentialNeeds(
			db: D1Database,
			timing?: Array<ServerTimingEntry>,
		) {
			const startedAt = Date.now()
			const resolved = (
				needs: NonNullable<ReturnType<typeof readStoredCredentialNeeds>>,
			) => {
				if (timing) {
					recordServerTimingPhase(timing, {
						name: 'credentialNeedsD1',
						startedAt,
						endedAt: Date.now(),
					})
				}
				return needs
			}
			const hit = await read('credential-needs', readStoredCredentialNeeds)
			if (hit.value !== null) return resolved(hit.value)
			const row = await observeCredentialNeedsD1('revision-read', () =>
				runOnD1Primary(() =>
					runD1WithRetry(() =>
						db
							.prepare(
								`SELECT n.payload_json FROM package_app_credential_needs n
				JOIN package_app_credential_needs_rollout r
					ON r.id = 1 AND r.enabled = 1 AND r.epoch = n.epoch
				WHERE n.org_id = ?1 AND n.package_id = ?2 AND n.source_id = ?3
					AND n.published_commit = ?4 AND n.epoch = ?5 AND n.revision = ?6
					AND n.complete = 1`,
							)
							.bind(...tuple, projection.epoch, projection.revision)
							.first<{ payload_json: string }>(),
					),
				),
			)
			if (!row) {
				const error = new Error(
					'The admitted credential-needs revision is unavailable.',
				)
				reportCredentialNeedsD1Failure('revision-unavailable', error)
				throw error
			}
			const { payload, needs } = await observeCredentialNeedsD1(
				'invalid-payload',
				async () => {
					const payload: unknown = JSON.parse(row.payload_json)
					const needs = readStoredCredentialNeeds(payload)
					if (needs === null)
						throw new Error(
							'The admitted credential-needs revision is invalid.',
						)
					return { payload, needs }
				},
			)
			hit.remember(payload)
			return resolved(needs)
		},
		commit() {
			for (const write of writes.splice(0))
				void deferWork('package-app-artifact-cache-write-failed', write)
		},
	}
}

export type PackageAppColoArtifacts = ReturnType<
	typeof createPackageAppColoArtifacts
>
