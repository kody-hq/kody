import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { listChat, loadChatWorkspace } from './service.ts'

const orgId = ownerIdFromStored('org')
const isRoomQuery = (sql: string) => sql.includes('FROM chat_rooms r')
const isFlagQuery = (sql: string) => sql.includes('f.rollout_percent')

type Caller = {
	person: string
	role: OrgRole | null
	scopes?: Array<OrgPermission>
	profileId?: string
}
const owner: Caller = { person: 'owner', role: 'owner' }

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const people = ['owner', 'admin', 'member', 'plain', 'guest', 'outsider']
	sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at)
			VALUES ('org', 'orbit', 'now', 'now'), ('elsewhere', 'other', 'now', 'now');
		${people
			.map(
				(id) => `INSERT INTO users
				(stable_user_id, username, email, password_hash, experiments_opt_in)
				VALUES ('${id}', '${id}', '${id}@example.com', 'x', 1);`,
			)
			.join('')}
		INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES
			('org', 'owner', 'owner', 'now'), ('org', 'admin', 'admin', 'now'),
			('org', 'member', 'member', 'now'), ('org', 'plain', 'member', 'now');
		INSERT INTO profiles
			(id, org_id, owner_kind, acting_user_id, name, depth, created_by_user_id, created_at, updated_at)
			VALUES ('prf', 'org', 'person', 'owner', 'Helper', 1, 'owner', 'now', 'now');
		INSERT INTO chat_rooms (org_id, id, kind, name, created_by, direct_user_id, created_at) VALUES
			('org', 'granted', 'room', 'Granted', 'owner', NULL, '1'),
			('org', 'private', 'room', 'Private', 'owner', NULL, '2'),
			('org', 'own-dm', 'direct', '', 'owner', 'guest', '3'),
			('org', 'others-dm', 'direct', '', 'member', 'guest', '4'),
			('elsewhere', 'foreign', 'room', 'Foreign', 'owner', NULL, '5');
		INSERT INTO chat_grants
			(id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
			VALUES
			('g1', 'org', 'chat', 'granted', 'user', 'member', 'owner', 'now', 'now'),
			('g2', 'org', 'chat', 'granted', 'user', 'guest', 'owner', 'now', 'now'),
			('g3', 'org', 'chat', 'granted', 'profile', 'prf', 'owner', 'now', 'now');
		INSERT INTO grant_permissions (grant_id, permission) VALUES
			('g1', 'chat:read'), ('g2', 'chat:read'), ('g3', 'chat:read');
	`)
	const real = createD1FromSqlite(sqlite)
	const sent: Array<string> = []
	const rooms: Array<string> = []
	const hooks: { before?: (sql: string) => unknown } = {}
	const statement = (inner: D1PreparedStatement, sql: string) => {
		const run =
			(method: 'all' | 'first' | 'run') =>
			async (...args: Array<never>) => {
				sent.push(sql)
				await hooks.before?.(sql)
				return (inner[method] as (...a: Array<never>) => unknown)(...args)
			}
		return {
			bind: (...values: Array<unknown>) =>
				statement(inner.bind(...values), sql),
			all: run('all'),
			first: run('first'),
			run: run('run'),
		} as unknown as D1PreparedStatement
	}
	const env = {
		APP_DB: {
			prepare: (sql: string) => statement(real.prepare(sql), sql),
		},
		CHAT_ROOM: {
			idFromName: (name: string) => name,
			get: (name: string) => {
				const call = async (value: unknown) => {
					rooms.push(name.split(':')[2]!)
					await hooks.before?.('room')
					return value
				}
				return {
					unread: () => call(3),
					read: () => call({ ok: true, value: { events: [] } }),
				}
			},
		},
	} as unknown as Env
	const as = ({ person, role, scopes, profileId }: Caller) =>
		({
			env,
			callerContext: createMcpCallerContext({
				baseUrl: 'https://kody.test',
				user: {
					userId: personIdFromStored(person),
					username: person,
					email: `${person}@example.com`,
					displayName: person,
				},
				source: scopes
					? { kind: 'api-token', tokenId: 'token' }
					: { kind: 'session' },
				scopes,
				profileId,
				orgBinding: { org: { id: orgId, slug: 'orbit' }, role },
			}),
		}) as CapabilityContext
	return {
		sqlite,
		as,
		sent,
		rooms,
		hooks,
		[Symbol.dispose]: () => sqlite.close(),
	}
}

test.each([
	['an owner', owner, ['own-dm', 'private', 'granted']],
	['an admin', { person: 'admin', role: 'admin' }, ['private', 'granted']],
	[
		'a member with one grant',
		{ person: 'member', role: 'member' },
		['granted'],
	],
	['a member with no grant', { person: 'plain', role: 'member' }, []],
	['a guest with one grant', { person: 'guest', role: null }, ['granted']],
	['an outsider', { person: 'outsider', role: null }, []],
	[
		'an owner token that reads rooms',
		{ ...owner, scopes: ['chat:read'] },
		['own-dm', 'private', 'granted'],
	],
	['an owner token without chat:read', { ...owner, scopes: ['org:read'] }, []],
	['an owner profile', { ...owner, profileId: 'prf' }, ['granted']],
] satisfies Array<[string, Caller, Array<string>]>)(
	'%s lists and contacts only the rooms they can read',
	async (_name, caller, expected) => {
		using data = setup()
		const listed = await listChat(data.as(caller), true)
		expect(listed.rooms.map((room) => room.id)).toEqual(expected)
		expect(data.rooms.toSorted()).toEqual(expected.toSorted())
		const page = await loadChatWorkspace(data.as(caller))
		expect(page.rooms.map((room) => room.id)).toEqual(expected)
	},
)

test.each([
	['room open', (ctx: CapabilityContext) => loadChatWorkspace(ctx, 'private')],
	['badge poll', (ctx: CapabilityContext) => listChat(ctx, true)],
])(
	'%s reads the rooms beside the Chat flag only for a caller who reads them all',
	async (_name, load) => {
		using data = setup()
		const flag = Promise.withResolvers<void>()
		data.hooks.before = (sql) => (isFlagQuery(sql) ? flag.promise : undefined)
		const pending = load(data.as(owner))
		const narrowed = listChat(data.as({ ...owner, profileId: 'prf' }))
		try {
			await vi.waitFor(() =>
				expect(data.sent.filter(isRoomQuery)).toHaveLength(1),
			)
			// No room is contacted until the flag and the permissions allow it.
			expect(data.rooms).toEqual([])
		} finally {
			flag.resolve()
			await Promise.all([pending, narrowed])
		}
		expect(data.sent.filter(isRoomQuery)).toHaveLength(2)
	},
)

test('Chat off wins over a failed room query, which is still reported when Chat is on', async () => {
	using data = setup()
	const unhandled = vi.fn()
	process.on('unhandledRejection', unhandled)
	data.hooks.before = (sql) => {
		if (isRoomQuery(sql)) throw new Error('rooms unavailable')
	}
	try {
		await expect(listChat(data.as(owner))).rejects.toThrow('rooms unavailable')
		await expect(loadChatWorkspace(data.as(owner))).rejects.toThrow(
			'rooms unavailable',
		)
		data.sqlite.exec('UPDATE users SET experiments_opt_in=0')
		await expect(listChat(data.as(owner))).rejects.toThrow(/experiment.*off/i)
		expect(await loadChatWorkspace(data.as(owner))).toMatchObject({
			enabled: false,
			rooms: [],
		})
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(unhandled).not.toHaveBeenCalled()
	} finally {
		process.off('unhandledRejection', unhandled)
	}
})
