import { expect, test } from 'vitest'
import {
	chatRoomActions,
	isResourceCreationPermission,
	orgPermissions,
} from './org-permissions.ts'
import {
	isGrantablePermission,
	orgWideManagePermissions,
	orgWideReadPermissions,
	permissionsForGrantPreset,
	resolveGrantPermissions,
} from './grant-presets.ts'

test('use / contribute / manage expand for packages', () => {
	expect(permissionsForGrantPreset('package', 'use')).toEqual([
		'package:read',
		'package:execute',
	])
	expect(permissionsForGrantPreset('package', 'contribute')).toEqual([
		'package:read',
		'package:execute',
		'package:write',
	])
	expect(permissionsForGrantPreset('package', 'manage')).toEqual([
		'package:read',
		'package:execute',
		'package:write',
		'package:delete',
		'package:manage_access',
		'package:publish',
	])
})

test('billing and secret:read are never grantable', () => {
	expect(isGrantablePermission('org', 'billing:write')).toBe(false)
	expect(isGrantablePermission('secret', 'secret:read')).toBe(false)
	expect(isGrantablePermission('package', 'package:read')).toBe(true)
	expect(isGrantablePermission('org', 'package:create')).toBe(true)
})

test('resolveGrantPermissions rejects a non-grantable advanced list', () => {
	expect(() =>
		resolveGrantPermissions({
			family: 'package',
			preset: null,
			permissions: ['billing:write'],
		}),
	).toThrow(/cannot be granted/)
})

test('org grants carry org-wide reads plus package and app manage, and nothing else that writes', () => {
	for (const permission of orgWideReadPermissions) {
		expect(permission.endsWith(':read')).toBe(true)
		expect(isGrantablePermission('org', permission)).toBe(true)
	}
	expect(isGrantablePermission('org', 'secret:read')).toBe(false)
	expect(isGrantablePermission('org', 'memory:read')).toBe(false)
	expect(isGrantablePermission('org', 'chat:read')).toBe(false)
	const grantableResourceActions = orgPermissions.filter(
		(permission) =>
			isGrantablePermission('org', permission) &&
			/^(chat|file|package|app|job|secret|integration|memory|email|execution_context):/.test(
				permission,
			) &&
			!isResourceCreationPermission(permission),
	)
	expect([...grantableResourceActions].sort()).toEqual(
		[...orgWideReadPermissions, ...orgWideManagePermissions].sort(),
	)
	expect([...orgWideManagePermissions].sort()).toEqual(
		[
			...permissionsForGrantPreset('package', 'manage'),
			...permissionsForGrantPreset('app', 'manage'),
		]
			.filter((permission) => !permission.endsWith(':read'))
			.sort(),
	)
})

test('read on a package grants package:read alone and does not apply to apps', () => {
	expect(permissionsForGrantPreset('package', 'read')).toEqual(['package:read'])
	expect(() => permissionsForGrantPreset('app', 'read')).toThrow(
		/Read preset does not apply/,
	)
})

test('chat presets build from reading through participation to full room management', () => {
	const read = ['chat:read', 'chat:read_stream', 'chat:download']
	const use = [
		...read,
		'chat:presence',
		'chat:subscribe',
		'chat:trust',
		'chat:events',
	]
	const contribute = [
		...use,
		'chat:activity',
		'chat:write',
		'chat:thread',
		'chat:react',
		'chat:mention',
		'chat:mention_team',
		'chat:ask',
		'chat:request_approval',
		'chat:answer',
		'chat:approve',
		'chat:upload',
		'chat:stream',
		'chat:transcribe',
		'chat:pause',
	]
	const manage = [
		...contribute,
		'chat:moderate',
		'chat:import',
		'chat:manage_access',
		'chat:delete',
	]
	for (const [preset, expected] of [
		['read', read],
		['use', use],
		['contribute', contribute],
		['manage', manage],
	] as const) {
		expect([...permissionsForGrantPreset('chat', preset)].sort()).toEqual(
			[...expected].sort(),
		)
	}
	expect(chatRoomActions.map((action) => `chat:${action}`).sort()).toEqual(
		manage.sort(),
	)
	expect(
		orgPermissions
			.filter((permission) => permission.startsWith('chat:'))
			.sort(),
	).toEqual([...manage, 'chat:create', 'chat:dm'].sort())
})

test('each room action can be granted alone, while creation belongs only to the org', () => {
	for (const action of chatRoomActions) {
		const permission = `chat:${action}` as const
		expect(
			resolveGrantPermissions({
				family: 'chat',
				preset: null,
				permissions: [permission],
			}),
		).toEqual([permission])
		expect(isGrantablePermission('org', permission)).toBe(false)
		expect(isGrantablePermission('package', permission)).toBe(false)
	}
	for (const permission of ['chat:create', 'chat:dm'] as const) {
		expect(isGrantablePermission('org', permission)).toBe(true)
		expect(isGrantablePermission('chat', permission)).toBe(false)
	}
})
