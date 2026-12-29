import { expect, test } from 'vitest'
import { chatRoomPermissions } from '@kody-internal/shared/org-permissions.ts'
import {
	type ProfileItem,
	ancestorIds,
	buildProfileTree,
	canEditProfile,
	canRevokeProfile,
	descendantCount,
	expiryChangeProblem,
	filterProfileTree,
	findTreeNode,
	initialCollapsedProfiles,
	profileTreeExpandAllLimit,
	profileTokenScopes,
	subProfileBlock,
	subProfileGrantOptions,
	visibleTreeIds,
} from './profiles.ts'

function profile(
	id: string,
	parent: string | null,
	depth: number,
	overrides: Partial<ProfileItem> = {},
): ProfileItem {
	return {
		id,
		name: id,
		parentProfileId: parent,
		actingUserId: 'u_jane',
		actingHandle: 'jane',
		depth,
		status: 'active',
		expiresAt: null,
		effectiveExpiresAt: null,
		revokedAt: null,
		createdAt: '2026-10-31T00:00:00.000Z',
		chain: [{ id, name: id }],
		grants: [],
		...overrides,
	}
}

const jane = { userId: 'u_jane', username: 'jane', isOwner: false }

test.each(['chat:create', 'chat:dm'])(
	'%s tokens include read and offer every other room action as opt-in',
	(permission) => {
		const creation = {
			resourceType: 'org',
			resourceId: 'org-1',
			label: '@work',
			grantId: 'g-1',
			href: null,
			permissions: [permission],
		}
		const root = profile('root', null, 1, { grants: [creation] })
		const { selected, choices } = profileTokenScopes(root)
		expect(choices).toEqual(
			[permission, ...chatRoomPermissions, 'org:execute', 'org:read'].sort(),
		)
		expect([...selected].sort()).toEqual([
			permission,
			'chat:read',
			'org:execute',
			'org:read',
		])
	},
)

test('hidden rooms cannot pass to a sub-profile and room grants alone do not offer extra token scopes', () => {
	const room = {
		resourceType: 'chat',
		resourceId: 'room-1',
		label: 'Launch',
		permissions: ['chat:read'],
	}
	const reader = profile('reader', null, 1, {
		grants: [
			{ ...room, grantId: 'g-2', href: null },
			{
				...room,
				grantId: 'g-3',
				resourceId: 'private',
				href: null,
				label: null,
			},
		],
	})
	expect(subProfileGrantOptions(reader, [reader])).toEqual([room])
	expect(profileTokenScopes(reader).choices).toEqual([
		'chat:read',
		'org:execute',
		'org:read',
	])
})

test('nests sub-profiles under their parents down to depth 5', () => {
	const flat = [
		profile('l5', 'l4', 5),
		profile('l1', null, 1),
		profile('l3', 'l2', 3),
		profile('l2', 'l1', 2),
		profile('l4', 'l3', 4),
		profile('other-root', null, 1),
	]
	const tree = buildProfileTree(flat)
	expect(tree.map((node) => node.profile.id)).toEqual(['l1', 'other-root'])
	const deepest = findTreeNode(tree, 'l5')
	expect(deepest?.level).toBe(5)
	expect(descendantCount(tree[0]!)).toBe(4)
	expect(visibleTreeIds(tree, new Set())).toEqual([
		'l1',
		'l2',
		'l3',
		'l4',
		'l5',
		'other-root',
	])
	expect(visibleTreeIds(tree, new Set(['l2']))).toEqual([
		'l1',
		'l2',
		'other-root',
	])
	expect(subProfileBlock(deepest!.profile, jane)).toBe('depth')
	expect(subProfileBlock(findTreeNode(tree, 'l4')!.profile, jane)).toBeNull()
})

test('keeps parent_inactive descendants under a revoked parent, active first', () => {
	const tree = buildProfileTree([
		profile('root', null, 1, { status: 'revoked' }),
		profile('child-b', 'root', 2, { status: 'parent_inactive' }),
		profile('child-a', 'root', 2, { status: 'parent_inactive' }),
		profile('alive', null, 1),
	])
	expect(tree.map((node) => node.profile.id)).toEqual(['alive', 'root'])
	const root = findTreeNode(tree, 'root')!
	expect(root.children.map((node) => node.profile.status)).toEqual([
		'parent_inactive',
		'parent_inactive',
	])
	expect(root.children.map((node) => node.profile.id)).toEqual([
		'child-a',
		'child-b',
	])
	expect(subProfileBlock(root.children[0]!.profile, jane)).toBe('inactive')
	expect(canRevokeProfile(root.profile, jane)).toBe(false)
	expect(canRevokeProfile(root.children[0]!.profile, jane)).toBe(true)
})

test('a profile whose parent is not listed becomes a detached root', () => {
	const tree = buildProfileTree([profile('orphan', 'gone', 2)])
	expect(tree).toHaveLength(1)
	expect(tree[0]).toMatchObject({ level: 1, detached: true })
})

test('Owners revoke but never edit or nest under another member', () => {
	const owner = { userId: 'u_owner', username: 'owner', isOwner: true }
	const theirs = profile('theirs', null, 1)
	expect(canRevokeProfile(theirs, owner)).toBe(true)
	expect(canEditProfile(theirs, owner)).toBe(false)
	expect(subProfileBlock(theirs, owner)).toBe('not_yours')
	expect(canEditProfile(theirs, jane)).toBe(true)
})

test('expiry only moves earlier and never past the parents', () => {
	const now = new Date('2026-10-31T00:00:00.000Z')
	expect(
		expiryChangeProblem({
			current: '2026-11-10T00:00:00.000Z',
			next: '2026-11-20T00:00:00.000Z',
			now,
		}),
	).toMatch(/only move earlier/)
	expect(
		expiryChangeProblem({
			current: null,
			parentLimit: '2026-11-05T00:00:00.000Z',
			next: '2026-11-06T00:00:00.000Z',
			now,
		}),
	).toMatch(/outlive its parents/)
	expect(
		expiryChangeProblem({
			current: '2026-11-10T00:00:00.000Z',
			next: '2026-11-02T00:00:00.000Z',
			now,
		}),
	).toBeNull()
	expect(
		expiryChangeProblem({
			current: null,
			next: '2026-10-30T00:00:00.000Z',
			now,
		}),
	).toMatch(/future/)
})

test('sub-profile grant options only offer what the whole chain still holds', () => {
	const pkg = (permissions: Array<string>) => ({
		resourceType: 'package',
		resourceId: 'pkg_1',
		label: 'pkg-one',
		permissions,
	})
	const root = profile('root', null, 1, {
		grants: [pkg(['package:read'])] as ProfileItem['grants'],
	})
	const child = profile('child', 'root', 2, {
		chain: [
			{ id: 'root', name: 'root' },
			{ id: 'child', name: 'child' },
		],
		grants: [pkg(['package:read', 'package:write'])] as ProfileItem['grants'],
	})
	expect(subProfileGrantOptions(child, [root, child])).toEqual([
		{
			resourceType: 'package',
			resourceId: 'pkg_1',
			label: 'pkg-one',
			permissions: ['package:read'],
		},
	])
	expect(subProfileGrantOptions(child, [child])).toEqual([])
})

test('search keeps the ancestor path of a match and drops everything else', () => {
	const tree = buildProfileTree([
		profile('ops', null, 1),
		profile('ops-ci', 'ops', 2),
		profile('nightly', 'ops-ci', 3),
		profile('ops-docs', 'ops', 2),
		profile('other', null, 1),
	])
	const found = filterProfileTree(tree, ({ id }) => id === 'nightly')
	expect(visibleTreeIds(found, new Set())).toEqual(['ops', 'ops-ci', 'nightly'])
	expect(ancestorIds(tree, 'nightly')).toEqual(['ops', 'ops-ci'])
	expect(filterProfileTree(tree, () => false)).toEqual([])
})

test('a picker opens short lists fully and long lists only along the selected path', () => {
	const roots = Array.from({ length: profileTreeExpandAllLimit - 3 }, (_, i) =>
		profile(`root-${String(i).padStart(2, '0')}`, null, 1),
	)
	const branches = [
		profile('a', null, 1),
		profile('a-child', 'a', 2),
		profile('a-leaf', 'a-child', 3),
	]
	const short = buildProfileTree([...branches, ...roots])
	expect(initialCollapsedProfiles(short, '')).toEqual(new Set())

	const long = buildProfileTree([
		...branches,
		...roots,
		profile('b', null, 1),
		profile('b-child', 'b', 2),
	])
	expect(initialCollapsedProfiles(long, '')).toEqual(
		new Set(['a', 'a-child', 'b']),
	)
	expect(initialCollapsedProfiles(long, 'a-leaf')).toEqual(new Set(['b']))
})
