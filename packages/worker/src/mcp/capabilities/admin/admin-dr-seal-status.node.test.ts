import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	pacedD1BackupSchemaVersion,
	pacedD1SealedManifestKey,
	pacedD1StagingManifestKey,
	pacedD1StagingProgressKey,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	backupFullManifestSchemaVersion,
	backupFullManifestSignatureAlgorithm,
	type BackupFullManifest,
} from '@kody-internal/shared/backup-full-manifest.ts'
import { sealedFullManifestKey } from '@kody-internal/shared/backup-staging.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import type { DrBackupS3Client } from '#worker/dr/backup-s3.ts'
import { pacedD1SealProgressKey } from '#worker/dr/d1-paced-backup-seal.ts'
import { collectDrSealStatus } from '#worker/dr/d1-paced-status.ts'
import { auditEventSummaries } from '#worker/test-support/audit-log-spy.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { adminDrSealStatusCapability } from './admin-dr-seal-status.ts'

const day = '2026-12-10'
const dbId = '11111111-1111-4111-8111-111111111111'
const sampleSha = 'a'.repeat(64)

function createAppDb(): D1Database {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE dr_paced_restore_drill_runs (
			day TEXT PRIMARY KEY,
			status TEXT NOT NULL,
			sources_total INTEGER NOT NULL,
			sources_ok INTEGER NOT NULL,
			report_key TEXT,
			error TEXT,
			started_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			finished_at TEXT
		);
		CREATE TABLE dr_paced_restore_drill_sources (
			day TEXT NOT NULL,
			database_id TEXT NOT NULL,
			database_name TEXT NOT NULL,
			status TEXT NOT NULL,
			active_table TEXT,
			active_phase TEXT,
			interrupted_count INTEGER NOT NULL DEFAULT 0,
			last_interrupted_table TEXT,
			tables_json TEXT NOT NULL,
			result_json TEXT,
			error TEXT,
			started_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			finished_at TEXT,
			PRIMARY KEY (day, database_id)
		);
	`)
	return createD1FromSqlite(sqlite)
}

function createMemoryS3(
	objects: Map<string, string>,
	options?: { failKeys?: Record<string, Error> },
): DrBackupS3Client {
	return {
		async head(key) {
			return {
				exists: objects.has(key),
				status: objects.has(key) ? 200 : 404,
				etag: objects.has(key) ? '"etag"' : null,
			}
		},
		async getText(key) {
			const err = options?.failKeys?.[key]
			if (err) throw err
			const text = objects.get(key)
			return text === undefined ? null : { text, etag: '"etag"' }
		},
		async getBytes(key) {
			const text = objects.get(key)
			return text === undefined ? null : new TextEncoder().encode(text)
		},
		async put() {
			throw new Error('read-only test client')
		},
	}
}

function sampleFullManifest(): BackupFullManifest {
	const fileRef = (objectKey: string) => ({
		objectKey,
		bytes: 128,
		sha256: sampleSha,
	})
	return {
		schemaVersion: backupFullManifestSchemaVersion,
		payload: {
			schemaVersion: backupFullManifestSchemaVersion,
			day,
			storageIndex: fileRef(`daily/full/${day}/storage-index.json`),
			r2Indexes: {},
			artifactsIndex: fileRef(`daily/full/${day}/artifacts-index.json`),
			mailboxIndex: fileRef(`daily/full/${day}/mailbox-index.json`),
			runLogIndex: fileRef(`daily/full/${day}/run-log-index.json`),
			d1Paced: [
				{
					databaseId: dbId,
					databaseName: 'kody',
					manifestKey: pacedD1SealedManifestKey('daily', dbId, day),
					manifestSha256: sampleSha,
				},
			],
			sealedAt: '2026-12-10T06:15:00.000Z',
			buildCommit: 'deadbeef',
			signing: {
				algorithm: backupFullManifestSignatureAlgorithm,
				keyId: 'k1',
			},
		},
		signature: {
			algorithm: backupFullManifestSignatureAlgorithm,
			keyId: 'k1',
			value: 'c2lnbmF0dXJl',
		},
	}
}

function createConfiguredEnv(db: D1Database): Env {
	return {
		APP_DB: db,
		DR_BACKUP_ACCOUNT_ID: 'acct-test',
		DR_BACKUP_BUCKET_NAME: 'dr-bucket-test',
		DR_BACKUP_ACCESS_KEY_ID: 'key-id-test',
		DR_BACKUP_SECRET_ACCESS_KEY: 'key-secret-test',
		DR_D1_PACED_SOURCES: JSON.stringify([
			{ binding: 'APP_DB', name: 'kody', id: dbId },
		]),
	} as unknown as Env
}

function createContext(roles: Array<string>, env: Env) {
	return {
		env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored(
					testStableUserIdFromEmail('admin@example.com'),
				),
				email: 'admin@example.com',
				displayName: 'admin',
				roles,
			},
		}),
	}
}

test('collectDrSealStatus reports unconfigured DR cleanly', async () => {
	const status = await collectDrSealStatus({
		env: { APP_DB: createAppDb() } as unknown as Env,
		day,
	})
	expect(status).toEqual({
		ok: true,
		configured: false,
		day,
		tier: 'daily',
		sources: [],
		stagingPresentCount: 0,
		sealedPresentCount: 0,
		boundCount: 0,
		fullManifest: {
			key: sealedFullManifestKey(day),
			present: false,
			valid: false,
			sealedAt: null,
			buildCommit: null,
			d1PacedSourcesCount: null,
			error: null,
		},
		restoreDrill: null,
	})
})

test('collectDrSealStatus returns per-source seal state, cursor frontiers, and full manifest time', async () => {
	const objects = new Map<string, string>([
		[pacedD1StagingManifestKey(day, 'kody'), '{}'],
		[pacedD1SealedManifestKey('daily', dbId, day), '{}'],
		[
			pacedD1StagingProgressKey(day, 'kody'),
			JSON.stringify({
				schemaVersion: pacedD1BackupSchemaVersion,
				day,
				databaseName: 'kody',
				databaseId: dbId,
				retentionTier: 'daily',
				startedAt: '2026-12-10T01:00:00.000Z',
				prevDay: '2026-12-09',
				prevManifestSha256: sampleSha,
				schemaHash: sampleSha,
				completedTables: ['users', 'orgs'],
				sealedTables: ['users'],
				currentTable: 'packages',
				lastRowid: 4200,
				pageSize: 500,
				partialUpserts: 12,
				partialDeletes: 1,
				partialCount: 4200,
				partialChecksum: '0123456789abcdef',
				revision: 7,
				partCount: 2,
				prevIndexPart: 0,
			}),
		],
		[
			pacedD1SealProgressKey(day, 'kody'),
			JSON.stringify({
				manifestSha256: sampleSha,
				tableIndex: 1,
				phase: 'copy-parts',
				partIndex: 3,
				previousIndexLine: null,
			}),
		],
		[sealedFullManifestKey(day), JSON.stringify(sampleFullManifest())],
	])

	const status = await collectDrSealStatus({
		env: createConfiguredEnv(createAppDb()),
		day,
		s3: createMemoryS3(objects),
	})

	expect(status.configured).toBe(true)
	expect(status.stagingPresentCount).toBe(1)
	expect(status.sealedPresentCount).toBe(1)
	expect(status.boundCount).toBe(1)
	expect(status.sources[0]).toMatchObject({
		name: 'kody',
		bound: true,
		stagingPresent: true,
		sealedPresent: true,
		walkCursor: {
			startedAt: '2026-12-10T01:00:00.000Z',
			completedTablesCount: 2,
			sealedTablesCount: 1,
			currentTable: 'packages',
			lastRowid: 4200,
			partCount: 2,
			revision: 7,
			walkComplete: false,
		},
		sealCursor: {
			tableIndex: 1,
			phase: 'copy-parts',
			partIndex: 3,
		},
	})
	expect(status.fullManifest).toEqual({
		key: sealedFullManifestKey(day),
		present: true,
		valid: true,
		sealedAt: '2026-12-10T06:15:00.000Z',
		buildCommit: 'deadbeef',
		d1PacedSourcesCount: 1,
		error: null,
	})
})

test('collectDrSealStatus degrades full manifest read errors without failing paced status', async () => {
	const fullKey = sealedFullManifestKey(day)
	const objects = new Map<string, string>([
		[pacedD1StagingManifestKey(day, 'kody'), '{}'],
	])
	const status = await collectDrSealStatus({
		env: createConfiguredEnv(createAppDb()),
		day,
		s3: createMemoryS3(objects, {
			failKeys: { [fullKey]: new Error('HTTP 403 Forbidden') },
		}),
	})

	expect(status.stagingPresentCount).toBe(1)
	expect(status.sealedPresentCount).toBe(0)
	expect(status.fullManifest).toEqual({
		key: fullKey,
		present: false,
		valid: false,
		sealedAt: null,
		buildCommit: null,
		d1PacedSourcesCount: null,
		error: 'HTTP 403 Forbidden',
	})
})

test('adminDrSealStatus is admin-only and audited', async () => {
	const env = { APP_DB: createAppDb() } as unknown as Env
	await expect(
		adminDrSealStatusCapability.handler({ day }, createContext([], env)),
	).rejects.toThrow('lacks required role "admin"')

	const result = await adminDrSealStatusCapability.handler(
		{ day },
		createContext(['admin'], env),
	)
	expect(result).toMatchObject({
		configured: false,
		day,
		tier: 'daily',
		sources: [],
		fullManifest: { present: false, valid: false },
		restoreDrill: null,
	})
	expect(auditEventSummaries()).toContain('adminDrSealStatus:success')
})

test('adminDrSealStatus rejects impossible calendar dates and accepts leap days', async () => {
	const env = { APP_DB: createAppDb() } as unknown as Env
	await expect(
		adminDrSealStatusCapability.handler(
			{ day: '2026-02-30' },
			createContext(['admin'], env),
		),
	).rejects.toThrow('day must be a valid calendar date')
	await expect(
		adminDrSealStatusCapability.handler(
			{ day: '2024-02-29' },
			createContext(['admin'], env),
		),
	).resolves.toMatchObject({ day: '2024-02-29', configured: false })
	await expect(
		adminDrSealStatusCapability.handler({}, createContext(['admin'], env)),
	).resolves.toMatchObject({ configured: false })
})
