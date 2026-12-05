import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import {
	collaboratorPeople,
	type CollaboratorPerson,
	collaboratorsNow,
	insertCollaboratorGrant,
	type PackageCollaboratorsSeed,
	seedPackageCollaborators,
} from '#worker/test-support/package-collaborators-seed.ts'
import { collectMergeRequestSignals } from './derive-waiting.ts'

async function createSeed() {
	const seed = await seedPackageCollaborators()
	insertCollaboratorGrant(seed, {
		id: 'grant-ada-manage',
		packageId: 'pkg-1',
		subjectType: 'user',
		subjectId: collaboratorPeople.ada.personId,
		preset: 'manage',
	})
	seed.sqlite.exec(
		`CREATE TABLE package_merge_requests (
		   id TEXT PRIMARY KEY, package_id TEXT NOT NULL,
		   owner_user_id TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
		 )`,
	)
	return seed
}

function insertMergeRequest(
	seed: PackageCollaboratorsSeed,
	input: { id: string; packageId: string; status: string },
) {
	seed.sqlite
		.prepare(
			`INSERT INTO package_merge_requests (id, package_id, owner_user_id, status, created_at)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.run(input.id, input.packageId, seed.orgId, input.status, collaboratorsNow)
}

function signalsFor(
	seed: PackageCollaboratorsSeed,
	person: CollaboratorPerson,
) {
	return collectMergeRequestSignals({
		env: { APP_DB: seed.db } as Env,
		user: {
			stableUserId: ownerIdFromStored(seed.orgId),
			personId: personIdFromStored(collaboratorPeople[person].personId),
			username: person,
		},
		packages: seed.savedPackages,
	})
}

test('a protected package with no open merge request has no signal', async () => {
	const seed = await createSeed()
	expect(await signalsFor(seed, 'ada')).toEqual([])
})

test('one open merge request is one signal with count 1', async () => {
	const seed = await createSeed()
	insertMergeRequest(seed, { id: 'mr-1', packageId: 'pkg-1', status: 'open' })
	// Not in the listed packages (for example deleted), so no card.
	insertMergeRequest(seed, {
		id: 'mr-gone',
		packageId: 'pkg-gone',
		status: 'open',
	})
	expect(await signalsFor(seed, 'ada')).toEqual([
		{ id: 'pkg-1', name: 'demo-package', kodyId: 'demo-package', count: 1 },
	])
})

test('merged, closed, and rejected merge requests have no signal', async () => {
	const seed = await createSeed()
	for (const status of ['merged', 'closed', 'rejected']) {
		insertMergeRequest(seed, { id: `mr-${status}`, packageId: 'pkg-1', status })
	}
	expect(await signalsFor(seed, 'ada')).toEqual([])
})

test('only viewers who may merge (package:publish) get the signal', async () => {
	const seed = await createSeed()
	insertMergeRequest(seed, { id: 'mr-1', packageId: 'pkg-1', status: 'open' })
	insertMergeRequest(seed, { id: 'mr-2', packageId: 'pkg-2', status: 'open' })
	insertCollaboratorGrant(seed, {
		id: 'grant-bob-contribute',
		packageId: 'pkg-1',
		subjectType: 'user',
		subjectId: collaboratorPeople.bob.personId,
		preset: 'contribute',
	})
	insertCollaboratorGrant(seed, {
		id: 'grant-bob-manage',
		packageId: 'pkg-2',
		subjectType: 'user',
		subjectId: collaboratorPeople.bob.personId,
		preset: 'manage',
	})
	expect(await signalsFor(seed, 'bob')).toEqual([
		{ id: 'pkg-2', name: 'other-package', kodyId: 'other-package', count: 1 },
	])
	expect(await signalsFor(seed, 'dan')).toEqual([])
})
