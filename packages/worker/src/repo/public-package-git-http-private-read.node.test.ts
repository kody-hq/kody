import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { http, HttpResponse } from 'msw'
import { expect, test, vi } from 'vitest'
import { mintApiToken } from '#worker/api-tokens/service.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { insertSavedPackage } from '#worker/package-registry/repo.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { encodeGitFlushPkt, encodeGitPktLine } from './git-pkt-line.ts'
import { handlePublicPackageGitHttpRequest } from './public-package-git-http.ts'

const publishedCommit = '1'.repeat(40)
const liveCommit = '2'.repeat(40)
const remote = 'https://artifacts.example.test/git/default/notes.git'
const tokenSecret = 'art_v1_minted_secret'
const mintFailure = 'Failed to mint a write token for the artifact repository.'

const isTransferCheck = (sql: string) =>
	sql.includes('FROM package_transfer_staged_releases')
const isHandleLookup = (sql: string) => sql.includes('FROM handles h')

/** The person owns an unlisted, published package and fetches it over Git. */
async function seed() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const run = (sql: string, ...params: Array<string | null>) =>
		sqlite.prepare(sql).run(...params)

	const userId = testStableUserIdFromEmail('git-owner@example.com')
	const otherOrgId = testStableUserIdFromEmail('git-other@example.com')
	run(
		`INSERT INTO users (username, email, stable_user_id, password_hash, email_verified_at)
		 VALUES ('git-owner', 'git-owner@example.com', ?, 'hash', '2026-01-01T00:00:00.000Z')`,
		userId,
	)
	await provisionPersonalOrg(db, {
		stableUserId: userId,
		username: 'git-owner',
	})
	await provisionPersonalOrg(db, {
		stableUserId: otherOrgId,
		username: 'git-other',
	})
	run(
		`INSERT INTO org_memberships (org_id, user_id, role, created_at)
		 VALUES (?, ?, 'owner', '2026-01-01T00:00:00.000Z')`,
		otherOrgId,
		userId,
	)
	await insertSavedPackage(db, {
		id: 'pkg-notes',
		user_id: ownerIdFromStored(userId),
		name: '@git-owner/notes',
		kody_id: 'notes',
		description: 'notes',
		tags_json: '[]',
		search_text: null,
		source_id: 'source-notes',
		has_app: 0,
		has_skills: 0,
		hidden: 0,
		is_private: 1,
	})
	run(
		`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id,
		 published_commit, created_at, updated_at)
		 VALUES ('source-notes', ?, 'package', 'pkg-notes', 'repo-notes', ?,
		 '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
		userId,
		publishedCommit,
	)
	const { token } = await mintApiToken({
		db,
		userId: personIdFromStored(userId),
		orgBinding: 'user',
		name: 'git',
		scopes: ['package:read', 'package:write'],
		idleTtlSeconds: 86_400,
		maxLifetimeSeconds: 86_400,
		createdVia: 'api',
	})

	const reads: Array<string> = []
	const onRead = vi.fn(async (_sql: string) => {})
	const createToken = vi.fn(async () => ({
		id: 'tok-1',
		plaintext: `${tokenSecret}?expires=9999999999`,
		scope: 'write',
		expiresAt: '2099-01-01T00:00:00.000Z',
	}))
	const env = {
		APP_DB: observeReads(db, async (sql) => {
			reads.push(sql)
			await onRead(sql)
		}),
		ARTIFACTS: {
			create: vi.fn(),
			get: async () => ({
				info: async () => ({ remote, defaultBranch: 'main' }),
				createToken,
			}),
		},
	} as unknown as Env

	return {
		userId,
		otherOrgId,
		run,
		reads,
		onRead,
		createToken,
		advertise: (owner = 'git-owner') =>
			handlePublicPackageGitHttpRequest(
				new Request(
					`https://kody.codes/@${owner}/notes.git/info/refs?service=git-upload-pack`,
					{ headers: { Authorization: `Basic ${btoa(`git:${token}`)}` } },
				),
				env,
			),
	}
}

function observeReads(
	db: D1Database,
	beforeRead: (sql: string) => Promise<void>,
): D1Database {
	return {
		...db,
		prepare(sql: string) {
			const statement = db.prepare(sql)
			const bind = statement.bind.bind(statement)
			statement.bind = (...params) => {
				const bound = bind(...params)
				const first = bound.first.bind(bound)
				bound.first = (async () => {
					await beforeRead(sql)
					return first()
				}) as typeof bound.first
				return bound
			}
			return statement
		},
	} as D1Database
}

/** Artifacts advertising live HEAD; `requests` counts what reached it. */
function liveArtifacts() {
	const requests: Array<string | null> = []
	const server = createMswNodeServer([
		http.get(`${remote}/info/refs`, ({ request }) => {
			requests.push(request.headers.get('Authorization'))
			return new HttpResponse(
				encodeGitPktLine('# service=git-upload-pack\n') +
					encodeGitFlushPkt() +
					encodeGitPktLine(
						`${liveCommit} HEAD\0side-band-64k symref=HEAD:refs/heads/main agent=gitty/1.0\n`,
					) +
					encodeGitPktLine(`${liveCommit} refs/heads/main\n`) +
					encodeGitFlushPkt(),
			)
		}),
	])
	return { requests, [Symbol.dispose]: () => server.close() }
}

test('an owner fetch looks the handle up once and advertises live HEAD', async () => {
	const { advertise, reads } = await seed()
	using artifacts = liveArtifacts()

	const response = await advertise()

	expect(response?.status).toBe(200)
	expect(await response?.text()).toContain(`${liveCommit} refs/heads/main`)
	expect(artifacts.requests).toHaveLength(1)
	expect(reads.filter(isHandleLookup)).toHaveLength(1)
})

test('the old remote of a package moved to another org still fetches it', async () => {
	const { advertise, otherOrgId, run, userId } = await seed()
	run(
		`UPDATE saved_packages SET user_id = ?, name = '@git-other/notes' WHERE id = 'pkg-notes'`,
		otherOrgId,
	)
	run(`UPDATE entity_sources SET user_id = ?`, otherOrgId)
	run(
		`INSERT INTO package_owner_redirects
		 (old_owner_id, old_slug, package_id, transfer_id, created_at)
		 VALUES (?, 'notes', 'pkg-notes', 'transfer-1', '2026-01-01T00:00:00.000Z')`,
		userId,
	)
	using _artifacts = liveArtifacts()

	const response = await advertise()
	expect(response?.status).toBe(200)
	expect(await response?.text()).toContain(`${liveCommit} refs/heads/main`)

	// The redirect must not outlive the person's access to the new owner.
	run(`DELETE FROM org_memberships WHERE org_id = ?`, otherOrgId)
	expect((await advertise())?.status).toBe(404)
})

test('an unreconciled transfer pins the fetch to the published commit even when its check beats the mint', async () => {
	const { advertise, createToken, reads, run } = await seed()
	run(
		`INSERT INTO package_transfer_staged_releases
		 (repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at, state)
		 VALUES ('repo-notes', 'refs/kody/staged/x', 'source-notes', 'main', 'previous', ?, 0, 'pending')`,
		publishedCommit,
	)
	const minted = await createToken()
	const mint = Promise.withResolvers<typeof minted>()
	createToken.mockReturnValueOnce(mint.promise)
	using _artifacts = liveArtifacts()

	const pending = advertise()
	// The check reaches D1 while the mint is still open.
	await vi.waitFor(() => expect(reads.filter(isTransferCheck)).toHaveLength(1))
	mint.resolve(minted)

	const body = await (await pending)?.text()
	expect(body).toContain(publishedCommit)
	expect(body).not.toContain(liveCommit)
})

test('a failed transfer check discards the minted token and is not reported as a mint failure', async () => {
	const { advertise, createToken, onRead } = await seed()
	const d1Error = new Error('D1_ERROR: transfer read failed')
	onRead.mockImplementation(async (sql) => {
		if (isTransferCheck(sql)) throw d1Error
	})
	using artifacts = liveArtifacts()

	await expect(advertise()).rejects.toBe(d1Error)

	expect(createToken).toHaveBeenCalledOnce()
	expect(artifacts.requests).toEqual([])
})

test.each(['before', 'after'] as const)(
	'a mint failure is the reported error when the transfer check fails %s it',
	async (order) => {
		const { advertise, createToken, onRead } = await seed()
		const transferCheck = Promise.withResolvers<void>()
		onRead.mockImplementation((sql) =>
			isTransferCheck(sql) ? transferCheck.promise : Promise.resolve(),
		)
		const mint = Promise.withResolvers<never>()
		createToken.mockReturnValueOnce(mint.promise)
		const unhandled: Array<unknown> = []
		const onUnhandled = (reason: unknown) => unhandled.push(reason)
		const macrotask = () => new Promise((resolve) => setImmediate(resolve))
		process.on('unhandledRejection', onUnhandled)
		try {
			const pending = advertise()
			await vi.waitFor(() => {
				expect(onRead.mock.calls.some(([sql]) => isTransferCheck(sql))).toBe(
					true,
				)
				expect(createToken).toHaveBeenCalledOnce()
			})
			const failTransferCheck = () =>
				transferCheck.reject(new Error('D1_ERROR: transfer read failed'))
			if (order === 'before') {
				failTransferCheck()
				await macrotask()
			}
			mint.reject(new Error('artifacts unavailable'))
			const body = await (await pending)?.text()
			if (order === 'after') failTransferCheck()
			await macrotask()

			expect(body).toContain(mintFailure)
			expect(body).not.toContain('D1_ERROR')
			expect(unhandled).toEqual([])
		} finally {
			process.off('unhandledRejection', onUnhandled)
		}
	},
)
