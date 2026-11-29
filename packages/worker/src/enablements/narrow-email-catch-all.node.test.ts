import * as Effect from 'effect/Effect'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	getEnablementById,
	insertEnablement,
	listNarrowableEmailCatchAlls,
} from './repo.ts'
import { enablementMatchesInboundSender } from './sender-match.ts'

vi.mock('#worker/jobs/toggle-audit.ts', () => ({
	planEnablementToggle: () => Effect.succeed({}),
	plannedEnablementToggleStatements: () => [],
	deliverPlannedEnablementToggle: () => Effect.void,
	toggleActorFromRequest: () => null,
}))

const { narrowEmailCatchAllForCaller, TriggerEnablementError } =
	await import('./service.ts')

const orgId = 'a'.repeat(64)
const viewerId = 'b'.repeat(64)
const otherId = 'c'.repeat(64)
const now = '2026-09-10T00:00:00.000Z'

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const request = deriveRequestContext({
		user: { userId: personIdFromStored(viewerId), username: 'viewer' },
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(orgId), slug: 'viewer' },
			role: 'owner',
		},
	})
	return { sqlite, db, env: { APP_DB: db } as Env, request }
}

function emailRule(input: {
	enablerUserId?: string
	origin: 'enabled' | 'migrated'
	senderKind: 'any_authenticated' | 'address' | 'domain'
	senderValue?: string
}) {
	return {
		orgId,
		packageId: 'pkg-1',
		triggerKind: 'subscription' as const,
		triggerName: 'email.message.received',
		instanceId: 'pkg-1',
		enablerUserId: input.enablerUserId ?? viewerId,
		origin: input.origin,
		senderKind: input.senderKind,
		senderValue: input.senderValue ?? null,
	}
}

test('a migrated catch-all narrows in place to one address and stops matching other senders', async () => {
	const { db, env, request } = setup()
	const catchAll = await Effect.runPromise(
		insertEnablement({
			db,
			enablement: emailRule({
				origin: 'migrated',
				senderKind: 'any_authenticated',
			}),
		}),
	)

	const narrowed = await Effect.runPromise(
		narrowEmailCatchAllForCaller({
			env,
			request,
			enablementId: catchAll.id,
			sender: { kind: 'address', value: 'Ada@Shop.Example' },
		}),
	)

	expect(narrowed).toMatchObject({
		id: catchAll.id,
		state: 'on',
		origin: 'enabled',
		senderKind: 'address',
		senderValue: 'ada@shop.example',
	})
	const from = (address: string) => ({
		authenticated: true,
		fromAddress: address,
		sender: { kind: 'inbox-owner' as const },
	})
	expect(
		enablementMatchesInboundSender({
			...narrowed,
			match: from('ada@shop.example') as never,
		}),
	).toBe(true)
	expect(
		enablementMatchesInboundSender({
			...narrowed,
			match: from('eve@elsewhere.example') as never,
		}),
	).toBe(false)

	// It is a normal sender rule now, so there is nothing left to narrow.
	await expect(
		Effect.runPromise(
			narrowEmailCatchAllForCaller({
				env,
				request,
				enablementId: catchAll.id,
				sender: { kind: 'domain', value: 'shop.example' },
			}),
		),
	).rejects.toBeInstanceOf(TriggerEnablementError)
})

test('a catch-all the person approved themselves is not offered for narrowing', async () => {
	const { db, env, request } = setup()
	const approved = await Effect.runPromise(
		insertEnablement({
			db,
			enablement: emailRule({
				origin: 'enabled',
				senderKind: 'any_authenticated',
			}),
		}),
	)

	await expect(
		Effect.runPromise(
			narrowEmailCatchAllForCaller({
				env,
				request,
				enablementId: approved.id,
				sender: { kind: 'domain', value: 'shop.example' },
			}),
		),
	).rejects.toMatchObject({ code: 'trigger_unknown' })
	expect(
		await Effect.runPromise(getEnablementById({ db, orgId, id: approved.id })),
	).toMatchObject({ senderKind: 'any_authenticated', origin: 'enabled' })
})

test('another person’s catch-all is not found', async () => {
	const { db, env, request } = setup()
	const theirs = await Effect.runPromise(
		insertEnablement({
			db,
			enablement: emailRule({
				enablerUserId: otherId,
				origin: 'migrated',
				senderKind: 'any_authenticated',
			}),
		}),
	)

	await expect(
		Effect.runPromise(
			narrowEmailCatchAllForCaller({
				env,
				request,
				enablementId: theirs.id,
				sender: { kind: 'domain', value: 'shop.example' },
			}),
		),
	).rejects.toMatchObject({ code: 'trigger_unknown' })
	expect(
		await Effect.runPromise(getEnablementById({ db, orgId, id: theirs.id })),
	).toMatchObject({
		senderKind: 'any_authenticated',
		origin: 'migrated',
	})
})

test('narrowing to a sender the person already has a rule for turns the catch-all off', async () => {
	const { db, env, request } = setup()
	const own = await Effect.runPromise(
		insertEnablement({
			db,
			enablement: emailRule({
				origin: 'enabled',
				senderKind: 'domain',
				senderValue: 'shop.example',
			}),
		}),
	)
	const catchAll = await Effect.runPromise(
		insertEnablement({
			db,
			enablement: emailRule({
				origin: 'migrated',
				senderKind: 'any_authenticated',
			}),
		}),
	)

	const result = await Effect.runPromise(
		narrowEmailCatchAllForCaller({
			env,
			request,
			enablementId: catchAll.id,
			sender: { kind: 'domain', value: 'shop.example' },
		}),
	)

	expect(result).toMatchObject({ id: catchAll.id, state: 'off' })
	expect(
		await Effect.runPromise(getEnablementById({ db, orgId, id: own.id })),
	).toMatchObject({
		state: 'on',
		senderKind: 'domain',
		senderValue: 'shop.example',
	})
})

test('the inbox lists only the person’s own live carried-over catch-alls on live packages', async () => {
	const { sqlite, db, env, request } = setup()
	sqlite
		.prepare(
			`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, source_id,
				created_at, updated_at, deleted_at
			) VALUES
				('pkg-1', ?, '@viewer/digest', 'digest', '', 'src-1', ?, ?, NULL),
				('pkg-3', ?, '@viewer/theirs', 'theirs', '', 'src-3', ?, ?, NULL),
				('pkg-2', ?, '@viewer/gone', 'gone', '', 'src-2', ?, ?, ?)`,
		)
		.run(orgId, now, now, orgId, now, now, orgId, now, now, now)
	const mine = await Effect.runPromise(
		insertEnablement({
			db,
			enablement: emailRule({
				origin: 'migrated',
				senderKind: 'any_authenticated',
			}),
		}),
	)
	await Effect.runPromise(
		insertEnablement({
			db,
			enablement: {
				...emailRule({ origin: 'migrated', senderKind: 'any_authenticated' }),
				packageId: 'pkg-2',
				instanceId: 'pkg-2',
			},
		}),
	)
	await Effect.runPromise(
		insertEnablement({
			db,
			enablement: {
				...emailRule({
					enablerUserId: otherId,
					origin: 'migrated',
					senderKind: 'any_authenticated',
				}),
				packageId: 'pkg-3',
				instanceId: 'pkg-3',
			},
		}),
	)
	const list = () =>
		Effect.runPromise(
			listNarrowableEmailCatchAlls({
				db,
				orgId,
				enablerUserId: viewerId,
				topic: 'email.message.received',
			}),
		)

	expect(await list()).toEqual([{ kody_id: 'digest', enablement_id: mine.id }])
	expect(
		await Effect.runPromise(
			listNarrowableEmailCatchAlls({
				db,
				orgId,
				enablerUserId: viewerId,
				topic: 'email.message.quarantined',
			}),
		),
	).toEqual([])

	await Effect.runPromise(
		narrowEmailCatchAllForCaller({
			env,
			request,
			enablementId: mine.id,
			sender: { kind: 'domain', value: 'shop.example' },
		}),
	)
	expect(await list()).toEqual([])
})
