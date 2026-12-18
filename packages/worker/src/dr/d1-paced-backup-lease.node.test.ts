import { expect, test, vi } from 'vitest'
import {
	pacedD1NightModeKey,
	pacedD1StagingDataPartKey,
	pacedD1StagingNightMetaKey,
	pacedD1ForceFullBaseRequestKey,
	pacedD1StagingProgressKey,
	pacedD1StagingManifestKey,
	parsePacedD1NightManifest,
} from '@kody-internal/shared/backup-d1-paced.ts'
import { DrBackupPreconditionFailedError } from './backup-s3.ts'
import {
	D1PacedBackupLeaseLostError,
	claimD1PacedBackupLease,
	guardDrBackupS3Writes,
} from './d1-paced-backup-lease.ts'
import { runD1PacedBackupTick } from './d1-paced-backup.ts'
import { handleD1PacedForceFullBaseRequest } from './d1-paced-status.ts'
import {
	appId,
	jobsId,
	sourcesJson,
	day,
	at,
	createMemoryS3,
	seedSqlite,
	createAppD1,
	createEnv,
	fastWalker,
	encode,
	etagFor,
	runNightToSeal,
	gate,
	applyDrillProgressMigration,
	drillItems,
} from './d1-paced-backup.test-support.ts'

test.each(['part', 'checkpoint'])(
	'a paced backup %s PUT already in flight cannot corrupt a replacement that dies before checkpointing',
	async (pausedObject) => {
		const { client, objects } = createMemoryS3()
		const sqlite = seedSqlite()
		const env = createEnv({ APP_DB: createAppD1(sqlite) })
		const part = pacedD1StagingDataPartKey(day, 'kody', 'items', 0)
		const cursor = pacedD1StagingProgressKey(day, 'kody')
		const checkpoint = (key: string, body: string | Uint8Array) =>
			key === cursor &&
			typeof body === 'string' &&
			JSON.parse(body).partCount === 1
		const paused = gate()
		const resume = gate()
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			vi.setSystemTime(at('01:00'))
			const stale = runD1PacedBackupTick({
				env,
				now: at('01:00'),
				walkerOpts: fastWalker,
				s3: {
					...client,
					async put(key, body, options) {
						if (
							pausedObject === 'part' ? key === part : checkpoint(key, body)
						) {
							paused.open()
							await resume.opened
						}
						return client.put(key, body, options)
					},
				},
			})
			await paused.opened
			vi.setSystemTime(at('01:05'))
			sqlite.exec("UPDATE items SET body = 'new version' WHERE id = 'i1'")
			await expect(
				runD1PacedBackupTick({
					env,
					now: at('01:05'),
					walkerOpts: fastWalker,
					s3: {
						...client,
						async put(key, body, options) {
							if (checkpoint(key, body))
								throw new Error('simulated interruption')
							return client.put(key, body, options)
						},
					},
				}),
			).rejects.toThrow('simulated interruption')
			// A checkpoint interruption leaves an older part at the base key.
			// New bytes are then written under their own digest.
			const key = [...objects.keys()].find((key) =>
				pausedObject === 'part' ? key === part : key.startsWith(part + '.'),
			)
			expect(key).toBeDefined()
			const replacement = await client.getText(key!)
			expect(replacement?.text).toContain('new version')
			const reserved = await client.getText(cursor)
			expect(JSON.parse(reserved!.text)).toMatchObject({ partCount: 0 })
			resume.open()
			await expect(stale).rejects.toBeInstanceOf(D1PacedBackupLeaseLostError)
			expect(await client.getText(key!)).toEqual(replacement)
			expect(await client.getText(cursor)).toEqual(reserved)

			vi.setSystemTime(at('01:10'))
			await runNightToSeal({ env, client, day })
			applyDrillProgressMigration(sqlite)
			expect(await drillItems({ env, client, day })).toMatchObject({
				manifestCount: 3,
				restoredCount: 3,
				ok: true,
			})
		} finally {
			resume.open()
			vi.useRealTimers()
		}
	},
)

test('paced backup reuses observed versions, accepts a lost response and preserves explicit create-only writes', async () => {
	const { client } = createMemoryS3()
	const head = vi.spyOn(client, 'head')
	const getText = vi.spyOn(client, 'getText')
	const put = vi.spyOn(client, 'put')
	const guarded = guardDrBackupS3Writes(client, { assertHeld: async () => {} })
	await guarded.put('part', 'data')
	await guarded.getText('cursor')
	const first = await guarded.put('cursor', 'one')
	await guarded.put('cursor', 'two')
	expect(put.mock.calls.map((call) => call[2])).toEqual([
		{ ifNoneMatch: '*' },
		{ ifNoneMatch: '*' },
		{ ifMatch: first.etag },
	])
	expect(head).not.toHaveBeenCalled()
	expect(getText).toHaveBeenCalledTimes(1)

	// Simulate a successful PUT whose response was lost. Its transport retry
	// observes the already-committed version and returns 412.
	const interrupted = guardDrBackupS3Writes(
		{
			...client,
			async put(key, body, options) {
				await client.put(key, body, options)
				return client.put(key, body, options)
			},
		},
		{ assertHeld: async () => {} },
	)
	await expect(interrupted.put('another', 'payload')).resolves.toEqual({
		etag: etagFor(encode('payload')),
	})
	await expect(
		guarded.put('another', 'overwrite', { ifNoneMatch: '*' }),
	).rejects.toBeInstanceOf(DrBackupPreconditionFailedError)
	expect((await client.getText('another'))?.text).toBe('payload')
})

test.each(['conflicting writer', 'lost replacement response'] as const)(
	'restore report recovers a %s on a conditional replacement',
	async (race) => {
		const { client } = createMemoryS3()
		await client.put('report', 'interrupted')
		let writes = 0
		const guarded = guardDrBackupS3Writes(
			{
				...client,
				async put(key, body, options) {
					writes++
					if (writes === 2) {
						expect(options?.ifMatch).toBeTruthy()
						// Either the previous holder arrives late or the replacement
						// commits and its transport retries with the first ETag.
						await client.put(
							key,
							race === 'conflicting writer' ? 'older' : body,
							options,
						)
					}
					return client.put(key, body, options)
				},
			},
			{ assertHeld: async () => {} },
		)
		const result = await guarded.put('report', 'current')
		const saved = await client.getText('report')
		expect(saved?.text).toBe('current')
		expect(result.etag).toBe(saved?.etag)
		expect(writes).toBe(race === 'conflicting writer' ? 3 : 2)
	},
)

test('replacement reports give up on continuing contention and never write after losing the lease', async () => {
	for (const loseLease of [false, true]) {
		const { client } = createMemoryS3()
		await client.put('report', 'original')
		let writes = 0
		const guarded = guardDrBackupS3Writes(
			{
				...client,
				async put(key, body, options) {
					writes++
					await client.put(key, 'racing-' + writes)
					return client.put(key, body, options)
				},
			},
			{
				assertHeld: async () => {
					if (loseLease && writes === 2) throw new D1PacedBackupLeaseLostError()
				},
			},
		)
		await expect(guarded.put('report', 'current')).rejects.toBeInstanceOf(
			loseLease ? D1PacedBackupLeaseLostError : DrBackupPreconditionFailedError,
		)
		expect(writes).toBe(loseLease ? 2 : 3)
	}
})

test('a legacy operator request made during rollback wins over an unstarted normal decision', async () => {
	const { client } = createMemoryS3()
	const env = createEnv({ DR_RESTORE_SECRET: 'restore-secret' })
	// Schema discovery failed after saving normal mode. A rollback accepted
	// a legacy force request before any source had started walking.
	await client.put(
		pacedD1NightModeKey(day),
		JSON.stringify({ day, forceFullBase: false }),
	)
	await client.put(
		pacedD1ForceFullBaseRequestKey(day),
		JSON.stringify({ day, requestedAt: at('01:01').toISOString() }),
	)
	await runD1PacedBackupTick({
		env,
		now: at('01:05'),
		s3: client,
		day,
		walkerOpts: fastWalker,
	})
	for (const key of [
		pacedD1NightModeKey(day),
		pacedD1StagingNightMetaKey(day, 'kody'),
	]) {
		expect(JSON.parse((await client.getText(key))!.text).forceFullBase).toBe(
			true,
		)
	}
})

function createEnvWithUnboundJobs() {
	return createEnv({
		DR_D1_PACED_SOURCES: sourcesJson([
			{ binding: 'APP_DB', name: 'kody', id: appId },
			{ binding: 'JOBS_DB', name: 'jobs', id: jobsId },
		]),
	})
}

test.each(['forced', 'checkpoint', 'manifest'] as const)(
	'a legacy marker respects a temporarily unbound source with %s evidence',
	async (evidence) => {
		const forceFullBase = evidence === 'forced'
		const { client } = createMemoryS3()
		const env = createEnvWithUnboundJobs()
		const modeKey = pacedD1NightModeKey(day)
		await client.put(modeKey, JSON.stringify({ day, forceFullBase: false }))
		const legacyKey = pacedD1ForceFullBaseRequestKey(day)
		// The old walker can start before the marker lands or after it.
		if (forceFullBase) await client.put(legacyKey, '{}')
		await client.put(
			pacedD1StagingNightMetaKey(day, 'jobs'),
			JSON.stringify({ day, forceFullBase }),
		)
		if (evidence === 'checkpoint')
			await client.put(pacedD1StagingProgressKey(day, 'jobs'), '{}')
		if (evidence === 'manifest')
			await client.put(pacedD1StagingManifestKey(day, 'jobs'), '{}')
		if (!forceFullBase) await client.put(legacyKey, '{}')
		await runD1PacedBackupTick({
			env,
			now: at('01:05'),
			s3: client,
			day,
			walkerOpts: fastWalker,
		})
		for (const key of [modeKey, pacedD1StagingNightMetaKey(day, 'kody')]) {
			expect(JSON.parse((await client.getText(key))!.text).forceFullBase).toBe(
				forceFullBase,
			)
		}
	},
)

test('a checkpoint without metadata blocks a legacy upgrade even for an unbound source', async () => {
	const { client } = createMemoryS3()
	await client.put(pacedD1ForceFullBaseRequestKey(day), '{}')
	await client.put(pacedD1StagingProgressKey(day, 'jobs'), '{}')
	await expect(
		runD1PacedBackupTick({
			env: createEnvWithUnboundJobs(),
			now: at('01:05'),
			s3: client,
			day,
			walkerOpts: fastWalker,
		}),
	).rejects.toThrow('Missing paced backup metadata')
	expect(await client.getText(pacedD1NightModeKey(day))).toBeNull()
})

test('conflicting source modes stop a legacy upgrade before choosing a mode', async () => {
	const { client } = createMemoryS3()
	await client.put(pacedD1StagingProgressKey(day, 'jobs'), '{}')
	await client.put(pacedD1ForceFullBaseRequestKey(day), '{}')
	await client.put(
		pacedD1StagingNightMetaKey(day, 'kody'),
		JSON.stringify({ day, forceFullBase: true }),
	)
	await client.put(
		pacedD1StagingNightMetaKey(day, 'jobs'),
		JSON.stringify({ day, forceFullBase: false }),
	)
	await expect(
		runD1PacedBackupTick({
			env: createEnvWithUnboundJobs(),
			now: at('01:05'),
			s3: client,
			day,
			walkerOpts: fastWalker,
		}),
	).rejects.toThrow('Conflicting paced backup modes')
	expect(await client.getText(pacedD1NightModeKey(day))).toBeNull()
})

test('a losing mode create rechecks the legacy request and the winning version', async () => {
	const { client } = createMemoryS3()
	const modeKey = pacedD1NightModeKey(day)
	await client.put(pacedD1ForceFullBaseRequestKey(day), '{}')
	const normal = JSON.stringify({ day, forceFullBase: false })
	const versions: Array<string | undefined> = []
	await runD1PacedBackupTick({
		env: createEnv(),
		now: at('01:05'),
		s3: {
			...client,
			async put(key, body, options) {
				if (key === modeKey) {
					versions.push(options?.ifNoneMatch ?? options?.ifMatch)
					if (versions.length === 1) await client.put(key, normal)
				}
				return client.put(key, body, options)
			},
		},
		day,
		walkerOpts: fastWalker,
	})
	expect(versions).toEqual(['*', etagFor(encode(normal))])
	for (const key of [modeKey, pacedD1StagingNightMetaKey(day, 'kody')]) {
		expect(JSON.parse((await client.getText(key))!.text).forceFullBase).toBe(
			true,
		)
	}
})

async function interruptNormalStart() {
	const { client } = createMemoryS3()
	const env = createEnv()
	const metaKey = pacedD1StagingNightMetaKey(day, 'kody')
	const modeKey = pacedD1NightModeKey(day)
	const tick = (s3: typeof client) =>
		runD1PacedBackupTick({
			env,
			now: at('01:05'),
			s3,
			day,
			walkerOpts: fastWalker,
		})
	// Deliver a PUT the previous holder sent before losing the lane.
	const delayWrite = async (target: string) => {
		let deliver!: () => ReturnType<typeof client.put>
		await expect(
			tick({
				...client,
				async put(key, body, options) {
					if (key === target) {
						if (key === metaKey) expect(options?.ifNoneMatch).toBe('*')
						else expect(options?.ifMatch).toBeTruthy()
						deliver = () => client.put(key, body, options)
						throw new Error('lost lane')
					}
					return client.put(key, body, options)
				},
			}),
		).rejects.toThrow('lost lane')
		return deliver
	}
	const deliverMeta = await delayWrite(metaKey)
	await client.put(pacedD1ForceFullBaseRequestKey(day), '{}')
	return { client, metaKey, modeKey, tick, deliverMeta, delayWrite }
}

test.each(['before', 'after'] as const)(
	'a normal metadata PUT arriving %s the forced write cannot change the walk',
	async (when) => {
		const { client, metaKey, modeKey, tick, deliverMeta } =
			await interruptNormalStart()
		let initialVersion: string | null = null
		let firstWrite = true
		await tick({
			...client,
			async put(key, body, options) {
				if (key === modeKey && when === 'before') {
					initialVersion = (await deliverMeta()).etag
				}
				if (key === metaKey && firstWrite) {
					firstWrite = false
					if (when === 'before') {
						expect(initialVersion).toBeTruthy()
						expect(options?.ifMatch).toBe(initialVersion)
					}
				}
				return client.put(key, body, options)
			},
		})
		expect(firstWrite).toBe(false)
		if (when === 'after')
			await expect(deliverMeta()).rejects.toBeInstanceOf(
				DrBackupPreconditionFailedError,
			)
		expect(
			JSON.parse((await client.getText(metaKey))!.text).forceFullBase,
		).toBe(true)
	},
)

test.each(['before', 'after'] as const)(
	'an upgrade arriving %s a concurrent decision honors a request accepted before a delayed normal metadata write',
	async (when) => {
		const { client, metaKey, modeKey, tick, deliverMeta, delayWrite } =
			await interruptNormalStart()
		// A second holder saw no metadata and sent its upgrade. A third
		// holder sees the delayed metadata but no cursor or manifest.
		const deliverUpgrade = await delayWrite(modeKey)
		await deliverMeta()
		const cursorKey = pacedD1StagingProgressKey(day, 'kody')
		let reserved = false
		await tick({
			...client,
			async put(key, body, options) {
				if (key === modeKey && when === 'before') await deliverUpgrade()
				if (key === cursorKey && !reserved) {
					reserved = true
					if (when === 'after') {
						await expect(deliverUpgrade()).rejects.toBeInstanceOf(
							DrBackupPreconditionFailedError,
						)
					}
				}
				return client.put(key, body, options)
			},
		})
		expect(reserved).toBe(true)
		for (const key of [modeKey, metaKey]) {
			expect(JSON.parse((await client.getText(key))!.text).forceFullBase).toBe(
				true,
			)
		}
	},
)

test('a late upgrade cannot displace a normal walk after a checkpoint', async () => {
	const { client, modeKey, tick, deliverMeta, delayWrite } =
		await interruptNormalStart()
	const deliverUpgrade = await delayWrite(modeKey)
	await deliverMeta()
	const cursorKey = pacedD1StagingProgressKey(day, 'kody')
	// A rollback worker can write a normal checkpoint without consulting
	// the mode file. Capture a real reservation from that path.
	await expect(
		tick({
			...client,
			async head(key) {
				if (key === pacedD1ForceFullBaseRequestKey(day))
					return { exists: false, status: 404, etag: null }
				return client.head(key)
			},
			async put(key, body, options) {
				const result = await client.put(key, body, options)
				if (key === cursorKey) throw new Error('checkpoint saved')
				return result
			},
		}),
	).rejects.toThrow('checkpoint saved')
	await tick(client)
	await expect(deliverUpgrade()).rejects.toBeInstanceOf(
		DrBackupPreconditionFailedError,
	)
	expect(JSON.parse((await client.getText(modeKey))!.text)).toMatchObject({
		forceFullBase: false,
		normalStarted: true,
	})
})

test('a delayed force decision cannot publish a ready normal manifest', async () => {
	const { client } = createMemoryS3()
	const env = createEnv()
	const manifestKey = pacedD1StagingManifestKey(day, 'kody')
	const tick = (s3: typeof client) =>
		runD1PacedBackupTick({
			env,
			now: at('01:05'),
			s3,
			day,
			walkerOpts: fastWalker,
		})
	await expect(
		tick({
			...client,
			async put(key, body, options) {
				if (key === manifestKey) throw new Error('ready to publish')
				return client.put(key, body, options)
			},
		}),
	).rejects.toThrow('ready to publish')
	await client.put(
		pacedD1NightModeKey(day),
		JSON.stringify({ day, forceFullBase: true }),
	)
	await expect(tick(client)).rejects.toThrow('Conflicting paced backup mode')
	expect(await client.getText(manifestKey)).toBeNull()
})

test('a conflicting force decision cannot reset an already checkpointed normal walk', async () => {
	const { client } = createMemoryS3()
	const env = createEnv()
	const cursorKey = pacedD1StagingProgressKey(day, 'kody')
	const metaKey = pacedD1StagingNightMetaKey(day, 'kody')
	const tick = (s3: typeof client) =>
		runD1PacedBackupTick({
			env,
			now: at('01:05'),
			s3,
			day,
			walkerOpts: fastWalker,
		})
	await expect(
		tick({
			...client,
			async put(key, body, options) {
				const result = await client.put(key, body, options)
				if (key === cursorKey) throw new Error('stopped after reservation')
				return result
			},
		}),
	).rejects.toThrow('stopped after reservation')
	const cursor = await client.getText(cursorKey)
	const meta = await client.getText(metaKey)
	await client.put(
		pacedD1NightModeKey(day),
		JSON.stringify({ day, forceFullBase: true }),
	)
	await expect(tick(client)).rejects.toThrow(
		'Cannot replace paced backup metadata',
	)
	expect(await client.getText(cursorKey)).toEqual(cursor)
	expect(await client.getText(metaKey)).toEqual(meta)
})

test.each(['before', 'after'] as const)(
	'a rollback checkpoint arriving %s the repaired reservation cannot resume under forced metadata',
	async (when) => {
		const { client } = createMemoryS3()
		const sqlite = seedSqlite()
		const env = createEnv({ APP_DB: createAppD1(sqlite) })
		const cursorKey = pacedD1StagingProgressKey(day, 'kody')
		const metaKey = pacedD1StagingNightMetaKey(day, 'kody')
		const modeKey = pacedD1NightModeKey(day)
		const tick = (s3: typeof client, date = day) =>
			runD1PacedBackupTick({
				env,
				now: at('01:05'),
				s3,
				day: date,
				walkerOpts: fastWalker,
			})
		await tick(client, '2026-10-23')
		sqlite.exec("UPDATE items SET body = 'changed' WHERE id = 'i1'")
		// A new operator chose forced mode but did not finish the legacy
		// marker. The rollback worker ignores the mode file and writes
		// its first checkpoint unconditionally after flushing a delta part.
		await client.put(modeKey, JSON.stringify({ day, forceFullBase: true }))
		let late!: string
		await expect(
			tick({
				...client,
				async getText(key) {
					return key === modeKey ? null : client.getText(key)
				},
				async put(key, body, options) {
					if (key === modeKey) return { etag: null }
					if (key === cursorKey && typeof body === 'string') {
						if (JSON.parse(body).partCount === 0) return { etag: null }
						late = body
						throw new Error('checkpoint in flight')
					}
					return client.put(key, body, options)
				},
			}),
		).rejects.toThrow('checkpoint in flight')
		const replacement = tick({
			...client,
			async put(key, body, options) {
				if (key === metaKey && when === 'before')
					await client.put(cursorKey, late)
				const result = await client.put(key, body, options)
				if (key === cursorKey && when === 'after') {
					await client.put(cursorKey, late)
					throw new Error('stopped after reservation')
				}
				return result
			},
		})
		if (when === 'before')
			await expect(replacement).rejects.toBeInstanceOf(
				DrBackupPreconditionFailedError,
			)
		else await expect(replacement).rejects.toThrow('stopped after reservation')
		await expect(tick(client)).rejects.toThrow(
			'checkpoint does not match repaired metadata',
		)
		expect(JSON.parse((await client.getText(metaKey))!.text)).toMatchObject({
			forceFullBase: true,
			repairId: expect.any(String),
		})
		expect((await client.getText(cursorKey))?.text).toBe(late)
		expect(
			await client.getText(pacedD1StagingManifestKey(day, 'kody')),
		).toBeNull()
	},
)

test('only a matching repaired walk can publish a ready manifest', async () => {
	const { client, metaKey, modeKey, tick, deliverMeta } =
		await interruptNormalStart()
	const cursorKey = pacedD1StagingProgressKey(day, 'kody')
	const manifestKey = pacedD1StagingManifestKey(day, 'kody')
	await deliverMeta()
	await client.put(modeKey, JSON.stringify({ day, forceFullBase: true }))
	// Resume the repair once after reservation and once before publication.
	for (const stopKey of [cursorKey, manifestKey]) {
		await expect(
			tick({
				...client,
				async put(key, body, options) {
					if (key !== stopKey) return client.put(key, body, options)
					if (key === cursorKey) await client.put(key, body, options)
					throw new Error('simulated interruption')
				},
			}),
		).rejects.toThrow('simulated interruption')
	}
	const ready = (await client.getText(cursorKey))!.text
	const { repairId } = JSON.parse((await client.getText(metaKey))!.text)
	await client.put(
		cursorKey,
		JSON.stringify({ ...JSON.parse(ready), repairId: 'different' }),
	)
	await expect(tick(client)).rejects.toThrow(
		'checkpoint does not match repaired metadata',
	)
	expect(await client.getText(manifestKey)).toBeNull()
	expect(repairId).toEqual(expect.any(String))
	expect(JSON.parse(ready)).toMatchObject({
		repairId,
		readyManifestText: expect.any(String),
	})
	await client.put(cursorKey, ready)
	await tick(client)
	expect(await client.getText(manifestKey)).not.toBeNull()
})

function forceFullBaseRequest(day: string, secret = 'restore-secret') {
	return new Request(
		`https://kody.codes/__maintenance/dr-paced-force-full-base?day=${day}`,
		{ method: 'POST', headers: { Authorization: `Bearer ${secret}` } },
	)
}

test('a force-full-base request cuts a full base on a weekday night', async () => {
	const { client } = createMemoryS3()
	const sqlite = seedSqlite(2)
	const env = createEnv({
		APP_DB: createAppD1(sqlite),
		DR_RESTORE_SECRET: 'restore-secret',
	})
	const baseDay = '2026-10-23' // Friday
	const nextDay = '2026-10-24' // Saturday, normally a delta night
	await runD1PacedBackupTick({
		env,
		now: new Date(`${baseDay}T01:00:00.000Z`),
		s3: client,
		walkerOpts: fastWalker,
	})
	const requestedAt = new Date(`${baseDay}T15:00:00.000Z`)
	expect(
		(
			await handleD1PacedForceFullBaseRequest(
				forceFullBaseRequest(nextDay, 'wrong'),
				env,
				client,
				requestedAt,
			)
		).status,
	).toBe(401)
	const tick = await claimD1PacedBackupLease(env.APP_DB)
	expect(
		(
			await handleD1PacedForceFullBaseRequest(
				forceFullBaseRequest(nextDay),
				env,
				client,
				requestedAt,
			)
		).status,
	).toBe(409)
	await tick!.release()
	const accepted = await handleD1PacedForceFullBaseRequest(
		forceFullBaseRequest(nextDay),
		env,
		client,
		requestedAt,
	)
	expect(accepted.status).toBe(200)
	await runD1PacedBackupTick({
		env,
		now: new Date(`${nextDay}T01:00:00.000Z`),
		s3: client,
		walkerOpts: fastWalker,
	})
	const raw = await client.getText(pacedD1StagingManifestKey(nextDay, 'kody'))
	const manifest = parsePacedD1NightManifest(JSON.parse(raw!.text))
	expect(manifest.retentionTier).toBe('daily')
	expect(manifest.tables.items?.mode).toBe('full')
	expect(manifest.tables.items?.count).toBe(2)
	const late = await handleD1PacedForceFullBaseRequest(
		forceFullBaseRequest(nextDay),
		env,
		client,
		new Date(`${nextDay}T02:00:00.000Z`),
	)
	expect(late.status).toBe(409)
})

test('a force-full-base request releases the backup lease on malformed source configuration', async () => {
	const { client } = createMemoryS3()
	const env = createEnv({
		DR_RESTORE_SECRET: 'restore-secret',
		DR_D1_PACED_SOURCES: '{}',
	})
	await expect(
		handleD1PacedForceFullBaseRequest(
			forceFullBaseRequest(day),
			env,
			client,
			at('00:00'),
		),
	).rejects.toThrow('must be a JSON array')
	const next = await claimD1PacedBackupLease(env.APP_DB)
	expect(next).not.toBeNull()
	await next?.release()
})

test('a force-full-base request only accepts today or tomorrow', async () => {
	const { client } = createMemoryS3()
	const env = createEnv({ DR_RESTORE_SECRET: 'restore-secret' })
	const response = await handleD1PacedForceFullBaseRequest(
		forceFullBaseRequest('2026-10-20'),
		env,
		client,
		new Date('2026-10-23T15:00:00.000Z'),
	)
	expect(response.status).toBe(400)
})

test('a delayed replacement cannot overwrite a part reused after the rows change back', async () => {
	const { client } = createMemoryS3()
	const sqlite = seedSqlite()
	const env = createEnv({ APP_DB: createAppD1(sqlite) })
	const part = pacedD1StagingDataPartKey(day, 'kody', 'items', 0)
	const cursor = pacedD1StagingProgressKey(day, 'kody')
	const paused = gate()
	const resume = gate()
	const delivered = gate()
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(at('01:00'))
		// An interrupted tick wrote part X without checkpointing it.
		await expect(
			runD1PacedBackupTick({
				env,
				now: at('01:00'),
				walkerOpts: fastWalker,
				s3: {
					...client,
					async put(key, body, options) {
						if (
							key === cursor &&
							typeof body === 'string' &&
							JSON.parse(body).partCount === 1
						)
							throw new Error('interrupted after part')
						return client.put(key, body, options)
					},
				},
			}),
		).rejects.toThrow('interrupted after part')
		const first = await client.getText(part)
		expect(first?.text).toContain('body-1')
		vi.setSystemTime(at('01:05'))
		sqlite.exec("UPDATE items SET body = 'changed' WHERE id = 'i1'")
		const stale = runD1PacedBackupTick({
			env,
			now: at('01:05'),
			walkerOpts: fastWalker,
			s3: {
				...client,
				async put(key, body, options) {
					if (
						(key === part && options?.ifMatch) ||
						key.startsWith(part + '.')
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
			},
		})
		// The parallel index PUT can notice the takeover before the data
		// request resumes. Observe that rejection immediately and wait for both.
		const stopped = Promise.allSettled([stale])
		await paused.opened
		// A new holder sees X again. Reusing the original ETag must not
		// allow the delayed PUT of Y to overwrite the committed bytes.
		vi.setSystemTime(at('01:10'))
		sqlite.exec("UPDATE items SET body = 'body-1' WHERE id = 'i1'")
		await runNightToSeal({ env, client, day })
		expect(await client.getText(part)).toEqual(first)
		resume.open()
		const [[outcome]] = await Promise.all([stopped, delivered.opened])
		expect(outcome).toEqual({
			status: 'rejected',
			reason: expect.any(D1PacedBackupLeaseLostError),
		})
		expect(await client.getText(part)).toEqual(first)
	} finally {
		resume.open()
		vi.useRealTimers()
	}
})

test.each(['tick', 'operator'] as const)(
	'a late %s write cannot change an acknowledged full-base decision',
	async (first) => {
		const { client } = createMemoryS3()
		const env = createEnv({ DR_RESTORE_SECRET: 'restore-secret' })
		const paused = gate()
		const resume = gate()
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			vi.setSystemTime(at('01:00'))
			const held = {
				...client,
				async put(...args: Parameters<typeof client.put>) {
					const [key] = args
					if (
						first === 'tick'
							? key === pacedD1StagingNightMetaKey(day, 'kody')
							: key.endsWith('/base-mode.json') ||
								key === pacedD1ForceFullBaseRequestKey(day)
					) {
						paused.open()
						await resume.opened
					}
					return client.put(...args)
				},
			}
			const tick = (s3: typeof client, now: Date) =>
				runD1PacedBackupTick({ env, now, s3, day, walkerOpts: fastWalker })
			const request = (s3: typeof client, now: Date) =>
				handleD1PacedForceFullBaseRequest(
					forceFullBaseRequest(day),
					env,
					s3,
					now,
				)
			if (first === 'tick') {
				const delayed = tick(held, at('01:00'))
				await paused.opened
				vi.setSystemTime(at('01:05'))
				const response = await request(client, at('01:05'))
				resume.open()
				await expect(delayed).rejects.toBeInstanceOf(
					D1PacedBackupLeaseLostError,
				)
				expect(response.status).toBe(409)
			} else {
				const delayed = request(held, at('01:00'))
				await paused.opened
				vi.setSystemTime(at('01:05'))
				await tick(client, at('01:05'))
				resume.open()
				expect((await delayed).status).toBe(409)
			}
			const meta = await client.getText(pacedD1StagingNightMetaKey(day, 'kody'))
			expect(JSON.parse(meta!.text).forceFullBase).toBe(false)
		} finally {
			resume.open()
			vi.useRealTimers()
		}
	},
)
