import { expect, test } from 'vitest'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { planFilesTransfer } from './files-plan.ts'

type Input = Parameters<typeof planFilesTransfer>[0]

const folder = (id: string) => ({
	id,
	name: `Folder ${id}`,
	mediaType: workspaceDirectoryMediaType,
	publicLink: false,
	digest: `digest-${id}`,
})

const file = (id: string, parentId = 'parent') => ({
	id,
	name: `File ${id}`,
	parentId,
	mediaType: 'text/plain',
	publicLink: false,
	digest: `digest-${id}`,
})

const grant = (
	resourceId: string,
	subjectType = 'user',
	subjectId = 'member',
) => ({
	id: `grant-${resourceId}-${subjectType}-${subjectId}`,
	resourceId,
	subjectType,
	subjectId,
	active: true,
	digest: 'grant-digest',
})

const revision = (fileId: string, index: number) => ({
	fileId,
	revision: {
		id: `revision-${index}`,
		bytes: 98_167,
		sha256: `hash-${index}`,
		author: 'Writer',
		createdAt: '2026-01-01T00:00:00.000Z',
	},
})

function plan(overrides: Partial<Input> = {}) {
	return planFilesTransfer({
		fromOrgId: 'source',
		toOrgId: 'destination',
		selection: 'all',
		items: [folder('parent'), file('child')],
		revisions: [],
		grants: [],
		pendingInvites: [],
		activeTargetMemberIds: new Set(['member']),
		occupiedTargetIds: new Set(),
		targetAvailableBytes: 100_000_000,
		inventoryComplete: true,
		...overrides,
	})
}

test.each([
	{
		parent: { ...folder('parent'), accessMode: 'restricted' as const },
		grants: [],
	},
	{ parent: { ...folder('parent'), publicLink: true }, grants: [] },
	{ parent: folder('parent'), grants: [grant('parent')] },
])(
	'names the unselected ancestor needed to preserve access',
	async ({ parent, grants }) => {
		const result = await plan({
			selection: { rootIds: ['child'] },
			items: [parent, file('child')],
			grants,
		})
		expect(result.fingerprint).toBeNull()
		expect(result.report.refusals).toEqual([
			expect.objectContaining({
				code: 'files_ancestor_required',
				subject: 'parent',
				message: expect.stringContaining('Folder parent'),
			}),
		])
	},
)

test('reports shares, external revisions, collisions, quota and incomplete evidence as refusals', async () => {
	const stored = revision('child', 1)
	const result = await plan({
		grants: [
			grant('child'),
			grant('child', 'user', 'guest'),
			grant('child', 'team'),
			grant('child', 'profile'),
			grant('child', 'org'),
		],
		revisions: [
			{ ...stored, revision: { ...stored.revision, storageId: 'external' } },
		],
		pendingInvites: [{ id: 'invite', resourceId: 'child' }],
		occupiedTargetIds: new Set(['child']),
		targetAvailableBytes: 0,
		inventoryComplete: false,
	})
	expect(result.mappedGrantIds).toEqual(['grant-child-user-member'])
	expect(result.fingerprint).toBeNull()
	expect(result.report.pending_invites).toBe(1)
	expect(result.report.refusals.map(({ code }) => code).sort()).toEqual([
		'files_external_revision',
		'files_inventory_incomplete',
		'files_share_unmapped',
		'files_share_unmapped',
		'files_share_unmapped',
		'files_share_unmapped',
		'files_target_collision',
		'files_target_quota',
	])
})

test('does not issue a fingerprint if the current revision was not inventoried', async () => {
	const result = await plan({
		items: [folder('parent'), { ...file('child'), revisionId: 'head' }],
		revisions: [revision('child', 1)],
	})
	expect(result.fingerprint).toBeNull()
	expect(result.report.refusals).toEqual([
		expect.objectContaining({
			code: 'files_inventory_incomplete',
			subject: 'child',
		}),
	])
})

test('plans the full synthetic inventory and hashes revision evidence regardless of page order', async () => {
	const folders = Array.from({ length: 37 }, (_, index) =>
		folder(`folder-${index}`),
	)
	const files = Array.from({ length: 100 }, (_, index) => ({
		...file(`file-${index}`, `folder-${index % 37}`),
		...(index >= 98 ? { trashedAt: '2026-01-02T00:00:00.000Z' } : {}),
		...(index < 21 ? { accessMode: 'restricted' as const } : {}),
		publicLink: index === 21,
	}))
	const items = [...folders, ...files]
	const live = items.filter((item) => !('trashedAt' in item))
	expect(live).toHaveLength(135)
	expect(
		live.filter(({ mediaType }) => mediaType !== workspaceDirectoryMediaType),
	).toHaveLength(98)
	const revisions = Array.from({ length: 491 }, (_, index) =>
		revision(`file-${index % 100}`, index),
	)
	const grants = files.slice(0, 14).map(({ id }) => grant(id))
	const result = await plan({ items, revisions, grants })
	expect(result.report).toMatchObject({
		items: 137,
		folders: 37,
		trash: 2,
		revisions: 491,
		bytes: 48_199_997,
		shares_mapped: 14,
		restrictions: 21,
		links_aliased: 1,
		refusals: [],
	})
	expect(result.fingerprint).toMatch(/^[a-f\d]{64}$/u)
	expect(
		(
			await plan({
				items: items.toReversed(),
				revisions: revisions.toReversed(),
				grants: grants.toReversed(),
			})
		).fingerprint,
	).toBe(result.fingerprint)
	const first = revisions[0]!
	expect(
		(
			await plan({
				items,
				revisions: [
					{ ...first, revision: { ...first.revision, sha256: 'changed' } },
					...revisions.slice(1),
				],
				grants,
			})
		).fingerprint,
	).not.toBe(result.fingerprint)
})
