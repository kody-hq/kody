import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	findPackageAppGrantCredentialMapping,
	findLivePackageAppOauthGrant,
	notePackageAppOauthGrantUse,
	hasCredentialMappingOutsidePackageAppRevoke,
	revokePackageAppOauthGrantsForPersonApp,
	revokePackageAppOauthGrantScope,
	upsertPackageAppOauthGrant,
	upsertPackageAppOauthGrantWithCredentialMappings,
	upsertPackageAppGrantCredentialMapping,
} from './package-app-oauth-grants.ts'
import { disconnectSelectedCredentials } from './package-app-credential-disconnect.ts'

function createGrantDatabase() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		`CREATE TABLE package_app_oauth_grants (
			id TEXT PRIMARY KEY NOT NULL,
			person_id TEXT NOT NULL,
			org_username TEXT NOT NULL,
			kody_id TEXT NOT NULL,
			scopes TEXT NOT NULL,
			created_at TEXT NOT NULL,
			revoked_at TEXT,
			last_used_at TEXT
		);
		CREATE UNIQUE INDEX package_app_oauth_grants_person_app_live_idx
			ON package_app_oauth_grants (person_id, org_username, kody_id)
			WHERE revoked_at IS NULL;
		CREATE TABLE package_app_grant_credential_mappings (
			grant_id TEXT NOT NULL,
			need_key TEXT NOT NULL,
			credential_ids_json TEXT NOT NULL,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			PRIMARY KEY (grant_id, need_key)
		);
		CREATE TABLE credential_mappings (
			id TEXT PRIMARY KEY NOT NULL,
			org_id TEXT NOT NULL,
			person_user_id TEXT NOT NULL,
			credential_ids_json TEXT NOT NULL
		)`,
	)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function raceFirstScopeUpdate(
	db: D1Database,
	beforeUpdate: () => void,
): D1Database {
	let pending = true
	return {
		prepare(query: string) {
			const statement = db.prepare(query)
			if (
				!query.includes('UPDATE package_app_oauth_grants') ||
				!query.includes('RETURNING id')
			) {
				return statement
			}
			return {
				...statement,
				bind(...values: Array<unknown>) {
					const bound = statement.bind(...values)
					return {
						...bound,
						async first<T>() {
							if (pending) {
								pending = false
								beforeUpdate()
							}
							return bound.first<T>()
						},
					}
				},
			}
		},
		batch: db.batch.bind(db),
		exec: db.exec.bind(db),
	} as unknown as D1Database
}

test('package app consent scopes merge and optional grants revoke independently', async () => {
	const { sqlite, db } = createGrantDatabase()
	const target = {
		db,
		personId: 'person-a',
		orgUsername: 'acme',
		kodyId: 'calendar',
	}

	const grantId = await runEdge(
		upsertPackageAppOauthGrant({
			...target,
			scopes: ['profile', 'email'],
		}),
	)
	await runEdge(
		upsertPackageAppGrantCredentialMapping({
			db,
			grantId,
			needKey: 'calendar',
			credentialIds: ['credential-a'],
		}),
	)
	await runEdge(
		upsertPackageAppOauthGrant({
			...target,
			scopes: ['profile', 'need:calendar'],
		}),
	)
	await expect(
		runEdge(findLivePackageAppOauthGrant(target)),
	).resolves.toMatchObject({
		scopes: ['email', 'need:calendar', 'profile'],
	})

	await expect(
		runEdge(revokePackageAppOauthGrantScope({ ...target, scope: 'email' })),
	).resolves.toBe(true)
	await expect(
		runEdge(revokePackageAppOauthGrantScope({ ...target, scope: 'profile' })),
	).resolves.toBe(false)
	await expect(
		runEdge(findLivePackageAppOauthGrant(target)),
	).resolves.toMatchObject({
		scopes: ['need:calendar', 'profile'],
	})
	await expect(
		runEdge(
			findPackageAppGrantCredentialMapping({
				db,
				grantId,
				needKey: 'calendar',
			}),
		),
	).resolves.toEqual(['credential-a'])
	sqlite.close()
})

test('package app consent batches grant scope and credential mapping updates', async () => {
	const { sqlite, db } = createGrantDatabase()
	const target = {
		db,
		personId: 'person-a',
		orgUsername: 'acme',
		kodyId: 'calendar',
	}

	await runEdge(
		upsertPackageAppOauthGrantWithCredentialMappings({
			...target,
			scopes: ['profile', 'need:calendar'],
			mappings: [{ needKey: 'calendar', credentialIds: ['credential-a'] }],
		}),
	)
	const grant = await runEdge(findLivePackageAppOauthGrant(target))
	expect(grant?.scopes).toEqual(['need:calendar', 'profile'])
	await expect(
		runEdge(
			findPackageAppGrantCredentialMapping({
				db,
				grantId: grant!.id,
				needKey: 'calendar',
			}),
		),
	).resolves.toEqual(['credential-a'])

	await runEdge(
		upsertPackageAppOauthGrantWithCredentialMappings({
			...target,
			scopes: ['profile', 'email'],
			mappings: [{ needKey: 'calendar', credentialIds: [] }],
		}),
	)
	await expect(
		runEdge(findLivePackageAppOauthGrant(target)),
	).resolves.toMatchObject({
		scopes: ['email', 'need:calendar', 'profile'],
	})
	await expect(
		runEdge(
			findPackageAppGrantCredentialMapping({
				db,
				grantId: grant!.id,
				needKey: 'calendar',
			}),
		),
	).resolves.toEqual([])
	sqlite.close()
})

test('grant scope upserts retry after concurrent revocation', async () => {
	const { sqlite, db } = createGrantDatabase()
	const target = {
		db,
		personId: 'person-a',
		orgUsername: 'acme',
		kodyId: 'calendar',
	}
	await runEdge(
		upsertPackageAppOauthGrant({
			...target,
			scopes: ['profile', 'email'],
		}),
	)
	const existing = await runEdge(findLivePackageAppOauthGrant(target))
	expect(existing).not.toBeNull()
	const racingDb = raceFirstScopeUpdate(db, () => {
		sqlite
			.prepare(`UPDATE package_app_oauth_grants SET scopes = ? WHERE id = ?`)
			.run('profile', existing!.id)
	})

	await runEdge(
		upsertPackageAppOauthGrant({
			...target,
			db: racingDb,
			scopes: ['profile', 'need:calendar'],
		}),
	)

	await expect(
		runEdge(findLivePackageAppOauthGrant(target)),
	).resolves.toMatchObject({
		scopes: ['need:calendar', 'profile'],
	})
	sqlite.close()
})

test('revoking a need scope or whole app grant deletes its credential mapping', async () => {
	const { sqlite, db } = createGrantDatabase()
	const target = {
		db,
		personId: 'person-a',
		orgUsername: 'acme',
		kodyId: 'calendar',
	}
	const grantId = await runEdge(
		upsertPackageAppOauthGrant({
			...target,
			scopes: ['profile', 'need:calendar'],
		}),
	)
	await runEdge(
		upsertPackageAppGrantCredentialMapping({
			db,
			grantId,
			needKey: 'calendar',
			credentialIds: ['credential-a'],
		}),
	)
	await runEdge(
		revokePackageAppOauthGrantScope({
			...target,
			scope: 'need:calendar',
		}),
	)
	await expect(
		runEdge(
			findPackageAppGrantCredentialMapping({
				db,
				grantId,
				needKey: 'calendar',
			}),
		),
	).resolves.toEqual([])
	const nextGrantId = await runEdge(
		upsertPackageAppOauthGrant({
			...target,
			scopes: ['profile', 'need:calendar'],
		}),
	)
	await runEdge(
		upsertPackageAppGrantCredentialMapping({
			db,
			grantId: nextGrantId,
			needKey: 'calendar',
			credentialIds: ['credential-b'],
		}),
	)
	await runEdge(revokePackageAppOauthGrantsForPersonApp(target))
	await expect(
		runEdge(
			findPackageAppGrantCredentialMapping({
				db,
				grantId: nextGrantId,
				needKey: 'calendar',
			}),
		),
	).resolves.toEqual([])
	sqlite.close()
})

test('disconnect candidates exclude credentials mapped elsewhere, including another need in the same grant', async () => {
	const { sqlite, db } = createGrantDatabase()
	const firstGrantId = await runEdge(
		upsertPackageAppOauthGrant({
			db,
			personId: 'person-a',
			orgUsername: 'publisher',
			kodyId: 'app-one',
			scopes: ['profile', 'need:calendar'],
		}),
	)
	await runEdge(
		upsertPackageAppGrantCredentialMapping({
			db,
			grantId: firstGrantId,
			needKey: 'calendar',
			credentialIds: [
				'unused-credential',
				'shared-credential',
				'same-grant-other-need',
			],
		}),
	)
	await runEdge(
		upsertPackageAppGrantCredentialMapping({
			db,
			grantId: firstGrantId,
			needKey: 'events',
			credentialIds: ['same-grant-other-need'],
		}),
	)
	const otherGrantId = await runEdge(
		upsertPackageAppOauthGrant({
			db,
			personId: 'person-a',
			orgUsername: 'publisher',
			kodyId: 'app-two',
			scopes: ['profile', 'need:calendar'],
		}),
	)
	await runEdge(
		upsertPackageAppGrantCredentialMapping({
			db,
			grantId: otherGrantId,
			needKey: 'calendar',
			credentialIds: ['shared-credential'],
		}),
	)
	const otherPersonGrantId = await runEdge(
		upsertPackageAppOauthGrant({
			db,
			personId: 'person-b',
			orgUsername: 'publisher',
			kodyId: 'app-three',
			scopes: ['profile', 'need:calendar'],
		}),
	)
	await runEdge(
		upsertPackageAppGrantCredentialMapping({
			db,
			grantId: otherPersonGrantId,
			needKey: 'calendar',
			credentialIds: ['other-person-credential'],
		}),
	)
	const insertCredentialMapping = sqlite.prepare(
		`INSERT INTO credential_mappings
		 (id, org_id, person_user_id, credential_ids_json)
		 VALUES (?, ?, ?, ?)`,
	)
	insertCredentialMapping.run(
		'mapping-a',
		'personal-org-a',
		'person-a',
		JSON.stringify(['org-mapped-credential']),
	)
	insertCredentialMapping.run(
		'mapping-b',
		'personal-org-b',
		'person-b',
		JSON.stringify(['other-person-mapped-credential']),
	)

	await expect(
		runEdge(
			hasCredentialMappingOutsidePackageAppRevoke({
				db,
				credentialId: 'unused-credential',
				grantId: firstGrantId,
				personId: 'person-a',
				personOrgId: 'personal-org-a',
			}),
		),
	).resolves.toBe(false)
	await expect(
		runEdge(
			hasCredentialMappingOutsidePackageAppRevoke({
				db,
				credentialId: 'shared-credential',
				grantId: firstGrantId,
				personId: 'person-a',
				personOrgId: 'personal-org-a',
			}),
		),
	).resolves.toBe(true)
	await expect(
		runEdge(
			hasCredentialMappingOutsidePackageAppRevoke({
				db,
				credentialId: 'same-grant-other-need',
				grantId: firstGrantId,
				personId: 'person-a',
				personOrgId: 'personal-org-a',
				needKey: 'calendar',
			}),
		),
	).resolves.toBe(true)
	await expect(
		runEdge(
			hasCredentialMappingOutsidePackageAppRevoke({
				db,
				credentialId: 'unused-credential',
				grantId: firstGrantId,
				personId: 'person-a',
				personOrgId: 'personal-org-a',
				needKey: 'calendar',
			}),
		),
	).resolves.toBe(false)
	await expect(
		runEdge(
			hasCredentialMappingOutsidePackageAppRevoke({
				db,
				credentialId: 'org-mapped-credential',
				grantId: firstGrantId,
				personId: 'person-a',
				personOrgId: 'personal-org-a',
			}),
		),
	).resolves.toBe(true)
	await expect(
		runEdge(
			hasCredentialMappingOutsidePackageAppRevoke({
				db,
				credentialId: 'other-person-credential',
				grantId: firstGrantId,
				personId: 'person-a',
				personOrgId: 'personal-org-a',
			}),
		),
	).resolves.toBe(false)
	await expect(
		runEdge(
			hasCredentialMappingOutsidePackageAppRevoke({
				db,
				credentialId: 'other-person-mapped-credential',
				grantId: firstGrantId,
				personId: 'person-a',
				personOrgId: 'personal-org-a',
			}),
		),
	).resolves.toBe(false)
	const deleted: Array<string> = []
	await runEdge(
		disconnectSelectedCredentials({
			selectedCredentialIds: ['same-grant-other-need'],
			mappedCredentialIds: new Set(['same-grant-other-need']),
			isReferenced: (credentialId) =>
				hasCredentialMappingOutsidePackageAppRevoke({
					db,
					credentialId,
					grantId: firstGrantId,
					personId: 'person-a',
					personOrgId: 'personal-org-a',
					needKey: 'calendar',
				}),
			deleteCredential: (credentialId) =>
				Effect.sync(() => {
					deleted.push(credentialId)
					return true
				}),
		}),
	)
	expect(deleted).toEqual([])
	sqlite.close()
})

test('scope revocation retries after concurrent consent', async () => {
	const { sqlite, db } = createGrantDatabase()
	const target = {
		db,
		personId: 'person-b',
		orgUsername: 'acme',
		kodyId: 'calendar',
	}
	await runEdge(
		upsertPackageAppOauthGrant({
			...target,
			scopes: ['profile', 'email'],
		}),
	)
	const existing = await runEdge(findLivePackageAppOauthGrant(target))
	expect(existing).not.toBeNull()
	const racingDb = raceFirstScopeUpdate(db, () => {
		sqlite
			.prepare(`UPDATE package_app_oauth_grants SET scopes = ? WHERE id = ?`)
			.run('email need:calendar profile', existing!.id)
	})

	await expect(
		runEdge(
			revokePackageAppOauthGrantScope({
				...target,
				db: racingDb,
				scope: 'email',
			}),
		),
	).resolves.toBe(true)

	await expect(
		runEdge(findLivePackageAppOauthGrant(target)),
	).resolves.toMatchObject({
		scopes: ['need:calendar', 'profile'],
	})
	sqlite.close()
})

test('a signed-in visit records last use at most once a minute', async () => {
	const { db } = createGrantDatabase()
	const grantOf = () =>
		runEdge(
			findLivePackageAppOauthGrant({
				db,
				personId: 'person-a',
				orgUsername: 'zeta',
				kodyId: 'demo',
			}),
		)
	await runEdge(
		upsertPackageAppOauthGrant({
			db,
			personId: 'person-a',
			orgUsername: 'zeta',
			kodyId: 'demo',
			scopes: ['profile'],
			now: new Date('2026-01-01T00:00:00.000Z'),
		}),
	)
	expect((await grantOf())?.lastUsedAt).toBeNull()
	await runEdge(
		notePackageAppOauthGrantUse({
			db,
			grant: (await grantOf())!,
			now: new Date('2026-01-01T00:05:00.000Z'),
		}),
	)
	expect((await grantOf())?.lastUsedAt).toBe('2026-01-01T00:05:00.000Z')
	await runEdge(
		notePackageAppOauthGrantUse({
			db,
			grant: (await grantOf())!,
			now: new Date('2026-01-01T00:05:30.000Z'),
		}),
	)
	expect((await grantOf())?.lastUsedAt).toBe('2026-01-01T00:05:00.000Z')
	await runEdge(
		notePackageAppOauthGrantUse({
			db,
			grant: (await grantOf())!,
			now: new Date('2026-01-01T00:07:00.000Z'),
		}),
	)
	expect((await grantOf())?.lastUsedAt).toBe('2026-01-01T00:07:00.000Z')
})
