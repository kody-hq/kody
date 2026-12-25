import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test, vi } from 'vitest'
import {
	buildOrgAvatarUrl,
	deleteOrgAvatar,
	saveOrgAvatar,
} from '#worker/orgs/org-avatar.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { deleteUserAvatar, saveUserAvatar } from './avatar.ts'
import { buildUserAvatarUrl } from './public-urls.ts'

function avatarFixture(owner: 'user' | 'org') {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	sqlite.exec(`
		CREATE TABLE users (
			id INTEGER PRIMARY KEY, stable_user_id TEXT, personal_org_id TEXT,
			avatar_key TEXT, updated_at TEXT, deleted_at TEXT, deleting_at TEXT
		);
		CREATE TABLE orgs (
			id TEXT PRIMARY KEY, avatar_key TEXT, updated_at TEXT,
			deleted_at TEXT, deleting_at TEXT
		);
		INSERT INTO users (id, stable_user_id, personal_org_id) VALUES (1, 'alice', 'alice');
		INSERT INTO orgs (id) VALUES ('team');
	`)
	const db = createD1FromSqlite(sqlite)
	const objects = new Map<string, R2PutOptions>()
	const during: { put?: () => Promise<void>; delete?: () => Promise<void> } = {}
	const env = {
		APP_DB: db,
		USER_METER: createInMemoryUserMeterEnv().env.USER_METER,
		COMMUNITY_ASSETS: {
			async put(key: string, _bytes: Uint8Array, options: R2PutOptions) {
				objects.set(key, options)
				await during.put?.()
				return { key }
			},
			async delete(key: string) {
				await during.delete?.()
				objects.delete(key)
			},
		} as unknown as R2Bucket,
	}
	const user = {
		env,
		numericUserId: 1,
		stableUserId: ownerIdFromStored('alice'),
	}
	const org = { env, orgId: 'team' }
	const save = (n: number) => {
		const image = {
			bytes: new Uint8Array([n]),
			contentType: 'image/png' as const,
		}
		return owner === 'user'
			? saveUserAvatar({ ...user, ...image })
			: saveOrgAvatar({ ...org, ...image })
	}
	return {
		sqlite,
		db,
		objects,
		during,
		save,
		remove: () =>
			owner === 'user' ? deleteUserAvatar(user) : deleteOrgAvatar(org),
		current: () =>
			sqlite.prepare(`SELECT avatar_key FROM ${owner}s`).get()![
				'avatar_key'
			] as string | null,
		url: (avatarKey: string) =>
			owner === 'user'
				? buildUserAvatarUrl({ username: 'alice', avatarKey })
				: buildOrgAvatarUrl({ slug: 'team', avatarKey }),
	}
}

for (const owner of ['user', 'org'] as const) {
	for (const operation of ['replace', 'remove'] as const) {
		test(`${owner} avatar survives a re-upload while ${operation} is cleaning up the old key`, async () => {
			const f = avatarFixture(owner)
			const first = await f.save(1)
			let restored = ''
			f.during.delete = async () => {
				delete f.during.delete
				restored = await f.save(1)
			}
			if (operation === 'replace') await f.save(2)
			else await f.remove()
			expect(f.current()).toBe(restored)
			expect(restored).not.toBe(first)
			expect([...f.objects.keys()]).toEqual([restored])
			const hash = await sha256Hex(new Uint8Array([1]))
			const legacy =
				owner === 'user'
					? `user-avatars/alice/${hash}.png`
					: `org-avatars/team/${hash}.png`
			// The previous Worker serves only one segment below the owner.
			// Its cache key and the new public URL must agree across rollback.
			expect(f.url(legacy)).toContain(`/avatar/${hash}.png`)
			for (const key of [first, restored]) {
				const parts = key.split('/')
				expect(parts).toHaveLength(3)
				expect(parts[2]).toMatch(new RegExp(`^[a-f0-9-]{36}-${hash}\\.png$`))
				expect(f.url(key)).toContain(`/avatar/${parts[2]}`)
			}
			expect(f.url(first)).not.toBe(f.url(restored))
			expect(f.objects.get(restored)).toMatchObject({
				customMetadata: { contentHash: hash },
				httpMetadata: {
					contentType: 'image/png',
					cacheControl: 'public, max-age=60',
				},
			})
		})
	}

	test(`${owner} avatar replaces the key current at commit even when another upload finished first`, async () => {
		const f = avatarFixture(owner)
		await f.save(1)
		f.during.put = async () => {
			delete f.during.put
			await f.save(3)
		}
		const current = await f.save(2)
		expect(f.current()).toBe(current)
		expect([...f.objects.keys()]).toEqual([current])
	})

	test(`${owner} avatar cleans a rejected upload without removing current identical content`, async () => {
		const f = avatarFixture(owner)
		const first = await f.save(1)
		f.sqlite
			.exec(`CREATE TRIGGER reject_avatar BEFORE UPDATE OF avatar_key ON ${owner}s
			BEGIN SELECT RAISE(IGNORE); END`)
		await expect(f.save(1)).rejects.toThrow('Avatar write was rejected')
		expect(f.current()).toBe(first)
		expect([...f.objects.keys()]).toEqual([first])
	})

	test(`${owner} avatar stays readable after a lost commit response`, async () => {
		const f = avatarFixture(owner)
		const commit = f.db.batch.bind(f.db)
		vi.spyOn(f.db, 'batch').mockImplementation(async (statements) => {
			const results = await commit<never>(statements)
			if (!f.current()) return results
			throw new Error('response lost')
		})
		await expect(f.save(1)).rejects.toThrow('response lost')
		expect([...f.objects.keys()]).toEqual([f.current()])
	})
}
