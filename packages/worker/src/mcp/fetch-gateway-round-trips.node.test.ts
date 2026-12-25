import type * as CloudflareWorkersModule from 'cloudflare:workers'
import {
	brandPersonKeyedOwner,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { executeGatewayFetch } from '#mcp/fetch-gateway.ts'
import { credentialClientHeaderName } from '#worker/credentials/credential-client-header.ts'
import { openCredentialClient } from '#worker/credentials/credential-client.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import {
	encryptUserOauthAccessToken,
	userIntegrationCredentialContext,
} from '#worker/secrets/crypto.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import {
	createCredentialClientFixtures,
	mockNeeds,
	now,
} from '#worker/test-support/credential-client-fixtures.ts'

const scheduled = vi.hoisted(() => [] as Array<Promise<unknown>>)

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<typeof CloudflareWorkersModule>()),
	waitUntil: (promise: Promise<unknown>) => {
		scheduled.push(promise)
	},
}))

const fixtures = createCredentialClientFixtures(scheduled)

type D1Call = { sql: string; release: () => void }

/**
 * Holds every D1 call until nothing else is starting one, then releases all
 * held calls together. Each release is one round trip deep, so the depth is a
 * count and not a timing.
 */
function gateD1(db: D1Database) {
	const rounds: Array<Array<string>> = []
	const real = new WeakMap<object, D1PreparedStatement>()
	let held: Array<D1Call> = []
	let releasing = false
	let fail: ((sql: string) => boolean) | null = null
	let edit: {
		after: (sql: string) => boolean
		run: () => Promise<unknown>
	} | null = null
	const settle = async () => {
		for (let turn = 0; turn < 20; turn += 1) {
			await new Promise((resolve) => setImmediate(resolve))
		}
	}
	const release = async () => {
		while (held.length > 0) {
			await settle()
			const round = held
			held = []
			rounds.push(round.map((call) => call.sql))
			// Armed before this round left, or it is not an edit in mid-fetch.
			const armed = edit
			const due = armed !== null && round.some((call) => armed.after(call.sql))
			if (due) edit = null
			for (const call of round) call.release()
			await settle()
			if (due) await armed.run()
		}
		releasing = false
	}
	const trip = async <T>(sql: string, run: () => Promise<T>) => {
		await new Promise<void>((resolve) => {
			held.push({ sql, release: resolve })
			if (!releasing) {
				releasing = true
				void release()
			}
		})
		if (fail?.(sql)) throw new Error('D1_ERROR: network connection lost')
		return await run()
	}
	const wrap = (statement: D1PreparedStatement, sql: string) => {
		const wrapped = {
			bind: (...values: Array<unknown>) => wrap(statement.bind(...values), sql),
			first: () => trip(sql, () => statement.first()),
			all: () => trip(sql, () => statement.all()),
			run: () => trip(sql, () => statement.run()),
		} as unknown as D1PreparedStatement
		real.set(wrapped, statement)
		return wrapped
	}
	const gated = {
		prepare: (sql: string) => {
			const text = sql.replace(/\s+/g, ' ').trim()
			const wrapped = wrap(db.prepare(sql), text)
			return wrapped
		},
		batch: (statements: Array<D1PreparedStatement>) =>
			trip(`BATCH of ${statements.length}`, () =>
				db.batch(statements.map((statement) => real.get(statement)!)),
			),
	} as unknown as D1Database
	return {
		db: gated,
		rounds,
		/** Lets a lookup that a refused fetch abandoned run out. */
		idle: async () => {
			do await settle()
			while (releasing)
		},
		failWhen: (match: ((sql: string) => boolean) | null) => {
			fail = match
		},
		/**
		 * Runs `run` once, when the round holding a call that `after` matches has
		 * returned and before the next round leaves: an edit by someone else that
		 * lands in the middle of a fetch.
		 */
		editAfter: (
			after: (sql: string) => boolean,
			run: () => Promise<unknown>,
		) => {
			edit = { after, run }
		},
	}
}

type Style = 'key' | 'oauth' | 'token-placeholder' | 'secret-placeholder'
type Who = 'owner' | 'member'

async function setup() {
	const t = await fixtures.setup()
	await t.db.prepare(`UPDATE orgs SET plan = 'max'`).run()
	const { ann, bea } = t.people
	const beaOrg = brandPersonKeyedOwner(bea.personId)
	await t.db
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, stable_user_id, personal_org_id)
			VALUES (1, 'bea', 'bea@example.com', 'x', ?, ?), (2, 'ann', 'ann@example.com', 'x', ?, ?)`,
		)
		.bind(bea.stableUserId, beaOrg, ann.stableUserId, ann.stableUserId)
		.run()
	const connect = async (owner: OwnerId, name: string) => {
		await t.db
			.prepare(
				`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
				VALUES (?, 'google', 'google', 'cid', 'https://oauth2.example.com/token', 'https://api.example.com', 'pkce')
				ON CONFLICT DO NOTHING`,
			)
			.bind(owner)
			.run()
		await t.db
			.prepare(
				`INSERT INTO user_integrations (user_id, name, app_slug, required_hosts_json, access_token_encrypted, connected_at)
				VALUES (?, ?, 'google', '["api.example.com","extra.example.com"]', ?, ?)`,
			)
			.bind(
				owner,
				name,
				await encryptUserOauthAccessToken(
					t.env,
					`token-of-${name}`,
					userIntegrationCredentialContext(owner, name),
				),
				now,
			)
			.run()
		// A trigger assigns the id, so RETURNING would not see it.
		const row = await t.db
			.prepare(
				`SELECT id FROM user_integrations WHERE user_id = ? AND name = ?`,
			)
			.bind(owner, name)
			.first<{ id: string }>()
		return row!.id
	}
	const grantToTeam = (credentialId: string) =>
		t.db
			.prepare(
				`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
				VALUES (?, ?, ?, ?)`,
			)
			.bind(credentialId, bea.personId, t.acmeId, now)
			.run()

	const teamKey = await t.storeKey({
		name: 'team-key',
		hosts: ['api.example.com'],
		placement: { headers: true },
	})
	await t.grantUse(teamKey, 'ann')
	const teamOauth = await connect(t.acmeId, 'team-google')
	await upsertGrant({
		db: t.db,
		orgId: t.acmeId,
		resourceType: 'credential',
		resourceId: teamOauth,
		family: 'integration',
		subject: { type: 'user', id: ann.stableUserId },
		preset: 'use',
		permissions: null,
		createdByUserId: bea.stableUserId,
		audit: createTestOrgAuditWriter(),
	})
	const ownOauth = await connect(beaOrg, 'own-google')
	await grantToTeam(ownOauth)
	const ownKey = await t.storeKey({
		ownerId: beaOrg,
		name: 'own-key',
		hosts: ['api.example.com'],
		placement: { headers: true },
	})
	await grantToTeam(ownKey)
	const packageId = await t.savePackage({
		ownerId: t.acmeId,
		name: '@acme/tool',
	})
	mockNeeds([
		{ key: 'team-key' },
		{ key: 'own-key' },
		{ key: 'team-google', kind: 'oauth' },
		{ key: 'own-google', kind: 'oauth' },
	])

	const gate = gateD1(t.db)
	const sent: Array<string | null> = []

	/** Opens the client once, as a run does, then fetches as often as asked. */
	const open = async (
		style: Style,
		who: Who,
		name: string,
		pkg = false,
		url = 'https://api.example.com/x',
	) => {
		const base =
			who === 'owner'
				? t.requestAs('bea', 'owner')
				: t.requestAs('ann', 'member')
		const placeholder =
			style === 'token-placeholder'
				? `{{integration-token:${name}}}`
				: style === 'secret-placeholder'
					? `{{secret:${name}}}`
					: null
		const handle =
			placeholder !== null
				? null
				: (
						await openCredentialClient(t.contextFor({ request: base }), {
							name,
						})
					).handle
		const headers: Record<string, string> = handle
			? { [credentialClientHeaderName]: handle }
			: url.includes('{{')
				? {}
				: { authorization: `Bearer ${placeholder}` }
		return async () => {
			await gate.idle()
			gate.rounds.length = 0
			const response = await executeGatewayFetch({
				env: { ...t.env, APP_DB: gate.db } as Env,
				props: {
					baseUrl: 'https://example.com',
					userId: t.acmeId,
					email: null,
					// The binding's props cross an RPC boundary on every fetch, so no
					// memo keyed by the request object can survive to the next one.
					request: structuredClone(base),
					storageContext: pkg
						? {
								sessionId: null,
								appId: packageId,
								packageId,
								storageId: packageId,
							}
						: null,
					...(pkg
						? {
								boundPackageId: packageId,
								grantedSecretAuthorityPackageIds: [packageId],
							}
						: {}),
					credentialClientBinding: 'run:test',
					executionId: 'execution',
				},
				request: new Request(url, { headers }),
				globalFetch: (async (request: Request) => {
					sent.push(
						request.headers.get('authorization') ??
							new URL(request.url).searchParams.get('key'),
					)
					depthAtSend = countReadRounds(gate.rounds)
					return new Response('ok')
				}) as unknown as typeof fetch,
				waitUntil: (promise) => void scheduled.push(promise),
			})
			await response.text()
			return depthAtSend
		}
	}
	let depthAtSend = 0
	return {
		...t,
		beaOrg,
		teamKey,
		teamOauth,
		ownOauth,
		connect,
		grantToTeam,
		gate,
		sent,
		open,
		/** The first fetch also fills the isolate's plan cache. */
		warm: async (send: () => Promise<number>) => {
			await send()
			await send()
			return sent.length
		},
	}
}

const isRead = (sql: string) => !/^(INSERT|UPDATE|DELETE)/.test(sql)

/** Rounds holding a read; a round of only background writes delays nothing. */
function countReadRounds(rounds: ReadonlyArray<ReadonlyArray<string>>) {
	return rounds.filter((round) => round.some(isRead)).length
}

const readsToken = (sql: string) =>
	sql.startsWith('SELECT id, access_token_encrypted')

// Depth of D1 round trips before the request leaves, the entitlement read
// included: ad hoc, then inside a package. Raise a number only with a reason:
// each one is latency on every credentialed fetch. The last trip of every
// OAuth path is the check that reads the connection again before its token is
// returned; do not win it back by dropping that check.
test.each<[string, Style, Who, string, number, number]>([
	['a Key, owner', 'key', 'owner', 'team-key', 3, 3],
	['a Key, member', 'key', 'member', 'team-key', 5, 5],
	['a Key, granted personal', 'key', 'owner', 'own-key', 9, 9],
	['OAuth, owner', 'oauth', 'owner', 'team-google', 5, 5],
	['OAuth, member', 'oauth', 'member', 'team-google', 6, 6],
	['OAuth, granted personal', 'oauth', 'owner', 'own-google', 10, 10],
	['a placeholder, owner', 'token-placeholder', 'owner', 'team-google', 6, 9],
	[
		'a placeholder, member',
		'token-placeholder',
		'member',
		'team-google',
		7,
		10,
	],
	[
		'a placeholder, granted personal',
		'token-placeholder',
		'owner',
		'own-google',
		11,
		14,
	],
	[
		'a secret placeholder, owner',
		'secret-placeholder',
		'owner',
		'team-key',
		4,
		10,
	],
])(
	'round-trip budget: %s',
	async (_label, style, who, name, adHoc, inPackage) => {
		const depths: Array<number> = []
		for (const pkg of [false, true]) {
			const t = await setup()
			const send = await t.open(style, who, name, pkg)
			await t.warm(send)
			depths.push(await send())
			expect(t.sent.at(-1)).toMatch(/^Bearer (token-of-|re_live_)/)
		}
		expect(depths[0]).toBeLessThanOrEqual(adHoc)
		expect(depths[1]).toBeLessThanOrEqual(inPackage)
	},
)

test('the depth of a granted personal connection does not grow with the number of grants', async () => {
	const t = await setup()
	const send = await t.open('oauth', 'owner', 'own-google')
	await t.warm(send)
	const few = await send()
	const fewReads = t.gate.rounds.flat().filter(isRead).length
	for (let index = 0; index < 150; index += 1) {
		await t.grantToTeam(await t.connect(t.beaOrg, `extra-${index}`))
	}
	expect(await send()).toBe(few)
	expect(t.gate.rounds.flat().filter(isRead)).toHaveLength(fewReads)
	expect(t.sent.at(-1)).toBe('Bearer token-of-own-google')
})

const revocations: Array<
	[
		string,
		Style,
		Who,
		string,
		(t: Awaited<ReturnType<typeof setup>>) => Promise<unknown>,
	]
> = [
	...(['key', 'oauth', 'token-placeholder'] as const).flatMap((style) => {
		const name = style === 'key' ? 'team-key' : 'team-google'
		return [
			[
				'a removed member',
				style,
				'member',
				name,
				(t) =>
					t.db.batch([
						t.db
							.prepare(`DELETE FROM org_memberships WHERE user_id = ?`)
							.bind(t.people.ann.stableUserId),
						t.db
							.prepare(`DELETE FROM grants WHERE subject_id = ?`)
							.bind(t.people.ann.stableUserId),
					]),
			],
			[
				'a suspended org',
				style,
				'owner',
				name,
				(t) =>
					t.db
						.prepare(`UPDATE orgs SET suspended_at = ? WHERE id = ?`)
						.bind(now, t.acmeId)
						.run(),
			],
			[
				'a deleted credential',
				style,
				'owner',
				name,
				(t) =>
					t.db
						.prepare(
							style === 'key'
								? `UPDATE secret_entries SET deleted_at = ? WHERE name = 'team-key'`
								: `UPDATE user_integrations SET deleted_at = ? WHERE name = 'team-google'`,
						)
						.bind(now)
						.run(),
			],
		] satisfies typeof revocations
	}),
	...(['oauth', 'token-placeholder'] as const).flatMap(
		(style) =>
			[
				[
					'a revoked personal grant',
					style,
					'owner',
					'own-google',
					(t) => t.db.prepare(`DELETE FROM credential_org_grants`).run(),
				],
				[
					'a suspended personal org',
					style,
					'owner',
					'own-google',
					(t) =>
						t.db
							.prepare(`UPDATE orgs SET suspended_at = ? WHERE id = ?`)
							.bind(now, t.beaOrg)
							.run(),
				],
				[
					'a disconnected personal connection',
					style,
					'owner',
					'own-google',
					(t) =>
						t.db
							.prepare(
								`UPDATE user_integrations SET connected_at = NULL WHERE name = 'own-google'`,
							)
							.run(),
				],
			] satisfies typeof revocations,
	),
]

test.each(revocations)(
	'%s stops the next %s fetch of the same run (%s, %s)',
	async (_label, style, who, name, revoke) => {
		const t = await setup()
		const send = await t.open(style, who, name)
		await send()
		expect(t.sent).toHaveLength(1)
		await revoke(t)
		await expect(send()).rejects.toThrow()
		expect(t.sent).toHaveLength(1)
		expect(t.gate.rounds.flat().filter(readsToken)).toEqual([])
		expect((await t.audits()).map((row) => row.result)).toEqual([
			'success',
			expect.stringMatching(/^(denied|failure)$/),
		])
	},
)

test.each<[Style, Who, string]>([
	['key', 'member', 'team-key'],
	['oauth', 'member', 'team-google'],
	['oauth', 'owner', 'own-google'],
	['token-placeholder', 'member', 'team-google'],
	['token-placeholder', 'owner', 'own-google'],
])(
	'a D1 read that fails at any point sends nothing (%s, %s, %s)',
	async (style, who, name) => {
		const t = await setup()
		const send = await t.open(style, who, name)
		const sent = await t.warm(send)
		const reads = t.gate.rounds.flat().filter(isRead).length
		expect(reads).toBeGreaterThan(3)
		for (let index = 0; index < reads; index += 1) {
			let seen = 0
			let failed = ''
			t.gate.failWhen((sql) => {
				if (!isRead(sql) || seen++ !== index) return false
				failed = sql
				return true
			})
			const outcome = await send().then(
				() => 'sent',
				() => 'refused',
			)
			expect([outcome, failed]).toEqual(['refused', expect.stringMatching(/./)])
			expect(t.sent).toHaveLength(sent)
		}
		t.gate.failWhen(null)
		await send()
		expect(t.sent).toHaveLength(sent + 1)
	},
)

test('a removed member gets the access denial even when the overlapping lookup fails', async () => {
	const t = await setup()
	const send = await t.open('oauth', 'member', 'team-google')
	await t.db
		.prepare(`DELETE FROM org_memberships WHERE user_id = ?`)
		.bind(t.people.ann.stableUserId)
		.run()
	await t.db
		.prepare(`DELETE FROM grants WHERE subject_id = ?`)
		.bind(t.people.ann.stableUserId)
		.run()
	// The abandoned lookup's rejection must stay handled: Vitest fails the run
	// on an unhandled one.
	t.gate.failWhen((sql) => sql.startsWith('BATCH'))
	await expect(send()).rejects.toThrow(
		'You no longer have access to this org, so its credentials cannot be used.',
	)
	await new Promise((resolve) => setImmediate(resolve))
	expect(t.sent).toEqual([])
})

const checksOrgAccess = (sql: string) =>
	sql.startsWith('SELECT o.id AS org_id, o.slug AS org_slug, m.role AS role')
const readsConnection = (sql: string) =>
	sql.startsWith('SELECT i.user_id AS user_id, a.user_id AS a_user_id')
/** The `count`th call that `match` matches, counted from now. */
const nth = (count: number, match: (sql: string) => boolean) => {
	let seen = 0
	return (sql: string) => match(sql) && ++seen === count
}
const queryFill =
	'https://api.example.com/x?key={{integration-token:team-google}}'
const extraHost = 'https://extra.example.com/x'

type T = Awaited<ReturnType<typeof setup>>
const allowQueryFill = async (t: T) => {
	await t.db
		.prepare(
			`UPDATE user_integrations SET placement_json = '{"headers":true,"query":true}'
			WHERE name = 'team-google'`,
		)
		.run()
	await t.db
		.prepare(
			`INSERT INTO credential_fill_placement_opt_ins (credential_id, query, path, body, source, updated_at)
			VALUES (?, 1, 0, 0, 'owner', ?)`,
		)
		.bind(t.teamOauth, now)
		.run()
}
const removeExtraHost = (t: T, name: string) =>
	t.db
		.prepare(
			`UPDATE user_integrations SET required_hosts_json = '["api.example.com"]'
			WHERE name = ?`,
		)
		.bind(name)
		.run()
const deleteConnection = (t: T, name: string) =>
	t.db
		.prepare(`UPDATE user_integrations SET deleted_at = ? WHERE name = ?`)
		.bind(now, name)
		.run()

// An edit that lands while a fetch is resolving its credential. Reads that
// overlap, or that are read once and used twice, must not let the fetch go
// out where reading them one after another would have refused it.
test.each<
	[
		string,
		Style,
		string,
		string,
		(sql: string) => boolean,
		(t: T) => Promise<unknown>,
		((t: T) => Promise<unknown>)?,
	]
>([
	[
		'a host removed after the package check',
		'token-placeholder',
		'team-google',
		extraHost,
		readsConnection,
		(t) => removeExtraHost(t, 'team-google'),
	],
	[
		'a placement narrowed during the package check',
		'token-placeholder',
		'team-google',
		queryFill,
		readsConnection,
		(t) =>
			t.db
				.prepare(
					`UPDATE user_integrations SET placement_json = '{"headers":true}'
					WHERE name = 'team-google'`,
				)
				.run(),
		allowQueryFill,
	],
	[
		'an opt-in withdrawn during the package check',
		'token-placeholder',
		'team-google',
		queryFill,
		readsConnection,
		(t) => t.db.prepare(`DELETE FROM credential_fill_placement_opt_ins`).run(),
		allowQueryFill,
	],
	[
		'a package allowlist turned on after the package check',
		'token-placeholder',
		'team-google',
		extraHost,
		readsConnection,
		(t) =>
			t.db
				.prepare(
					`UPDATE user_integrations SET usage_mode = 'packages'
					WHERE name = 'team-google'`,
				)
				.run(),
	],
	...(['oauth', 'token-placeholder'] as const).flatMap(
		(style) =>
			[
				[
					'a connection replaced after its token was read',
					style,
					'team-google',
					extraHost,
					readsToken,
					async (t) => {
						await t.db
							.prepare(
								`UPDATE user_integrations SET name = 'old-google' WHERE name = 'team-google'`,
							)
							.run()
						await t.connect(t.acmeId, 'team-google')
					},
				],
				[
					'a connection deleted after its token was read',
					style,
					'team-google',
					extraHost,
					readsToken,
					(t) => deleteConnection(t, 'team-google'),
				],
				[
					'a host removed after the token was read',
					style,
					'team-google',
					extraHost,
					readsToken,
					(t) => removeExtraHost(t, 'team-google'),
				],
				[
					'a host removed during the org access check',
					style,
					'team-google',
					extraHost,
					checksOrgAccess,
					(t) => removeExtraHost(t, 'team-google'),
				],
				[
					'a personal grant revoked during the binding check',
					style,
					'own-google',
					extraHost,
					nth(2, checksOrgAccess),
					(t) => t.db.prepare(`DELETE FROM credential_org_grants`).run(),
				],
			] satisfies Array<
				[
					string,
					Style,
					string,
					string,
					(sql: string) => boolean,
					(t: T) => Promise<unknown>,
				]
			>,
	),
	[
		'a Key deleted during the org access check',
		'key',
		'team-key',
		'https://api.example.com/x',
		checksOrgAccess,
		(t) =>
			t.db
				.prepare(
					`UPDATE secret_entries SET deleted_at = ? WHERE name = 'team-key'`,
				)
				.bind(now)
				.run(),
	],
])(
	'%s stops that fetch (%s, %s)',
	async (_label, style, name, url, after, edit, prepare) => {
		const t = await setup()
		await prepare?.(t)
		const send = await t.open(style, 'owner', name, false, url)
		const sent = await t.warm(send)
		expect(t.sent.at(-1)).toMatch(/^(Bearer )?(token-of-|re_live_)/)
		let edited = false
		t.gate.editAfter(after, async () => {
			edited = true
			await edit(t)
		})
		const outcome = await send().then(
			() => 'sent',
			() => 'refused',
		)
		expect([edited, outcome]).toEqual([true, 'refused'])
		expect(t.sent).toHaveLength(sent)
	},
)
