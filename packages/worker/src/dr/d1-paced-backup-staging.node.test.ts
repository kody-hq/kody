import { expect, test, vi } from 'vitest'
import {
	pacedD1RetentionTierForDay,
	pacedD1SealedManifestKey,
	pacedD1StagingDataKey,
	pacedD1StagingIndexKey,
	pacedD1StagingPrefix,
	pacedD1StagingProgressKey,
	parsePacedD1NightManifest,
	parsePacedD1ProgressCursor,
	type PacedD1TableManifest,
} from '@kody-internal/shared/backup-d1-paced.ts'
import { streamSealedPacedD1TableLines } from '@kody-internal/shared/backup-d1-paced-read.ts'
import type { DrBackupS3Client } from './backup-s3.ts'
import { D1PacedBackupLeaseLostError } from './d1-paced-backup-lease.ts'
import { runD1PacedBackupTick } from './d1-paced-backup.ts'
import {
	appId,
	at,
	createAppD1,
	createEnv,
	createMemoryS3,
	day,
	fastWalker,
	gate,
	seedSqlite,
} from './d1-paced-backup.test-support.ts'

const baseDay = '2026-10-23'
const marker = `${pacedD1StagingPrefix(baseDay, 'kody')}table-manifests/items.json`
const progress = pacedD1StagingProgressKey(baseDay, 'kody')
const manifestKey = (date: string) =>
	pacedD1SealedManifestKey(pacedD1RetentionTierForDay(date), appId, date)

async function sealedItem(
	client: DrBackupS3Client,
	tableManifest: PacedD1TableManifest,
) {
	const lines: Array<string> = []
	await streamSealedPacedD1TableLines({
		reader: client,
		source: { name: 'kody', id: appId },
		day: baseDay,
		table: 'items',
		tableManifest,
		onLine: (line) => {
			lines.push(line)
		},
	})
	expect(lines).toHaveLength(1)
	return lines[0]!
}

function setup() {
	const { client, objects } = createMemoryS3()
	const sqlite = seedSqlite(0)
	const env = createEnv({ APP_DB: createAppD1(sqlite) })
	const tick = (s3 = client, date = baseDay) =>
		runD1PacedBackupTick({
			env,
			now: new Date(),
			day: date,
			s3,
			walkerOpts: fastWalker,
		})
	const manifest = async (date: string) =>
		parsePacedD1NightManifest(
			JSON.parse((await client.getText(manifestKey(date)))!.text),
		)
	const stopAfterCheckpoint = (
		when: 'part' | 'completion',
	): DrBackupS3Client => ({
		...client,
		async put(key, body, options) {
			const result = await client.put(key, body, options)
			if (key === progress && typeof body === 'string') {
				const saved = JSON.parse(body)
				if (
					when === 'part'
						? saved.currentTable === 'items' && saved.partCount === 1
						: saved.completedTables?.includes('items')
				)
					throw new Error('interrupted after checkpoint')
			}
			return result
		},
	})
	return { client, objects, sqlite, tick, manifest, stopAfterCheckpoint }
}

test('a late empty-table manifest cannot replace newer parts across restarts or hide a subsequent delete', async () => {
	const { client, objects, sqlite, tick, manifest, stopAfterCheckpoint } =
		setup()
	const paused = gate()
	const resume = gate()
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(at('01:00'))
		const stale = tick({
			...client,
			async put(key, body, options) {
				if (key === marker) {
					paused.open()
					await resume.opened
				}
				return client.put(key, body, options)
			},
		})
		await paused.opened
		vi.setSystemTime(at('01:05'))
		sqlite.exec(`ALTER TABLE items ADD COLUMN tag TEXT;
			INSERT INTO items VALUES ('new', 'replacement', 'latest')`)
		await expect(tick(stopAfterCheckpoint('part'))).rejects.toThrow(
			'interrupted after checkpoint',
		)
		resume.open()
		await expect(stale).rejects.toBeInstanceOf(D1PacedBackupLeaseLostError)
		expect(JSON.parse((await client.getText(marker))!.text)).toMatchObject({
			count: 0,
		})

		// Restart both before and after committing the replacement manifest.
		vi.setSystemTime(at('01:10'))
		await expect(tick(stopAfterCheckpoint('completion'))).rejects.toThrow(
			'interrupted after checkpoint',
		)
		vi.setSystemTime(at('01:15'))
		expect((await tick()).nightsSealed).toBe(1)
		const tableManifest = (await manifest(baseDay)).tables.items!
		expect(tableManifest.count).toBe(1)
		expect(tableManifest.cols).toContain('tag')
		expect(await sealedItem(client, tableManifest)).toContain('replacement')

		// Force the previous-night staging fallback. Its canonical index is
		// still the empty walk's, so only the digest-selected tip sees the row.
		objects.delete(manifestKey(baseDay))
		sqlite.exec('DELETE FROM items')
		expect((await tick(client, day)).nightsSealed).toBe(1)
		expect((await manifest(day)).tables.items).toMatchObject({
			mode: 'delta',
			count: 0,
			deletes: 1,
			upserts: 0,
		})
	} finally {
		resume.open()
		vi.useRealTimers()
		sqlite.close()
	}
})

test.each([
	{ version: 2, change: 'items' },
	{ version: 2, change: 'unrelated' },
	{ version: 1, change: 'items' },
	{ version: 1, change: 'none' },
])(
	'a v$version rowid checkpoint resumes safely after a $change schema change',
	async ({ version, change }) => {
		const { client, sqlite, tick, manifest, stopAfterCheckpoint } = setup()
		try {
			sqlite.exec("INSERT INTO items VALUES ('one', 'original')")
			await expect(tick(stopAfterCheckpoint('part'))).rejects.toThrow(
				'interrupted after checkpoint',
			)
			const cursor = parsePacedD1ProgressCursor(
				JSON.parse((await client.getText(progress))!.text),
			)
			expect(cursor).toMatchObject({
				schemaVersion: 2,
				currentTable: 'items',
				currentTableSchemaHash: expect.stringMatching(/^[0-9a-f]{64}$/),
			})
			if (version === 1) {
				cursor.schemaVersion = 1
				delete cursor.currentTableSchemaHash
				await client.put(progress, JSON.stringify(cursor))
			}
			sqlite.exec("UPDATE items SET body = 'edited'")
			if (change === 'items')
				sqlite.exec(
					"ALTER TABLE items ADD COLUMN tag TEXT DEFAULT 'new-column'",
				)
			if (change === 'unrelated')
				sqlite.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY)')

			expect((await tick()).nightsSealed).toBe(1)
			const sealed = await manifest(baseDay)
			expect(sealed.schemaVersion).toBe(1)
			const line = await sealedItem(client, sealed.tables.items!)
			if (change === 'items') {
				expect(line).toContain('edited')
				expect(line).toContain('new-column')
			} else {
				// Already checkpointed bytes are still a valid snapshot.
				expect(line).toContain('original')
			}
		} finally {
			sqlite.close()
		}
	},
)

test('a delayed empty tip cannot overwrite a nonempty pointer when the original schema returns', async () => {
	const { client, sqlite, tick, manifest, stopAfterCheckpoint } = setup()
	const pointer = pacedD1StagingDataKey(baseDay, 'kody', 'items')
	const original = `DROP TABLE items;
		CREATE TABLE items (id TEXT PRIMARY KEY, body TEXT) WITHOUT ROWID;
		INSERT INTO items VALUES ('one', 'kept')`
	const paused = gate()
	const resume = gate()
	const delivered = gate()
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(at('01:00'))
		sqlite.exec(original)
		await expect(
			tick({
				...client,
				async put(key, body, options) {
					if (key === marker) throw new Error('interrupted after pointers')
					return client.put(key, body, options)
				},
			}),
		).rejects.toThrow('interrupted after pointers')
		const first = await client.getText(pointer)
		expect(first?.text).toContain('paced-d1-parts')

		vi.setSystemTime(at('01:05'))
		sqlite.exec(
			'DROP TABLE items; CREATE TABLE items (other TEXT PRIMARY KEY) WITHOUT ROWID',
		)
		const stale = tick({
			...client,
			async put(key, body, options) {
				if (
					(key === pointer && options?.ifMatch) ||
					key.startsWith(pointer + '.')
				) {
					paused.open()
					await resume.opened
					try {
						return await client.put(key, body, options)
					} finally {
						delivered.open()
					}
				}
				return client.put(key, body, options)
			},
		})
		const stopped = Promise.allSettled([stale])
		await paused.opened
		vi.setSystemTime(at('01:10'))
		sqlite.exec(original)
		await expect(tick(stopAfterCheckpoint('completion'))).rejects.toThrow(
			'interrupted after checkpoint',
		)
		resume.open()
		const [[outcome]] = await Promise.all([stopped, delivered.opened])
		expect(outcome).toEqual({
			status: 'rejected',
			reason: expect.any(D1PacedBackupLeaseLostError),
		})
		expect(await client.getText(pointer)).toEqual(first)
		vi.setSystemTime(at('01:15'))
		expect((await tick()).nightsSealed).toBe(1)
		expect((await manifest(baseDay)).tables.items).toMatchObject({
			pk: ['id'],
			count: 1,
		})
	} finally {
		resume.open()
		vi.useRealTimers()
		sqlite.close()
	}
})

test.each(['missing', 'wrong digest'])(
	'a %s previous staging index cannot silently omit deletions',
	async (problem) => {
		const { client, objects, sqlite, tick } = setup()
		try {
			sqlite.exec("INSERT INTO items VALUES ('one', 'original')")
			expect((await tick()).nightsSealed).toBe(1)
			objects.delete(manifestKey(baseDay))
			const key = pacedD1StagingIndexKey(baseDay, 'kody', 'items')
			const original = (await client.getText(key))!.text
			if (problem === 'missing') objects.delete(key)
			else {
				const pointer = JSON.parse(original)
				pointer.indexPartDigests[0] = '0'.repeat(64)
				await client.put(key, JSON.stringify(pointer))
			}
			sqlite.exec('DELETE FROM items')
			await expect(tick(client, day)).rejects.toThrow(
				/staging index tip|previous index digest/,
			)
			expect(objects.has(manifestKey(day))).toBe(false)
			await client.put(key, original)
			expect((await tick(client, day)).nightsSealed).toBe(1)
		} finally {
			sqlite.close()
		}
	},
)
