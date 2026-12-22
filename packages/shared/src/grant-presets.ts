/**
 * Grant presets map to concrete org permissions (Teams spec §5.2). Advanced
 * grants store `preset = NULL` and an explicit permission checklist instead.
 * `billing:*` and `secret:read` are never in a preset.
 *
 * Presets are keyed by permission family. A credential grant uses the family
 * of its credential's kind (`secret` or `integration`).
 */
import {
	chatCreationPermissions,
	isResourceCreationPermission,
	type ChatRoomPermission,
	type OrgPermission,
	type OrgResourceType,
} from './org-permissions.ts'

export const grantPresets = ['read', 'use', 'contribute', 'manage'] as const

export type GrantPreset = (typeof grantPresets)[number]

const chatRead = [
	'chat:read',
	'chat:read_stream',
	'chat:download',
] as const satisfies ReadonlyArray<ChatRoomPermission>

/**
 * Read allows reading a package without running it. Files and chat rooms
 * also accept Read as a read-only preset.
 */
const readByType: Partial<
	Record<OrgResourceType, ReadonlyArray<OrgPermission>>
> = {
	package: ['package:read'],
	file: ['file:read'],
	chat: chatRead,
}

const useByType: Record<OrgResourceType, ReadonlyArray<OrgPermission>> = {
	chat: [
		...chatRead,
		'chat:presence',
		'chat:subscribe',
		'chat:trust',
		'chat:events',
	],
	file: ['file:read'],
	package: ['package:read', 'package:execute'],
	app: ['app:read', 'app:execute'],
	job: ['job:read', 'job:execute'],
	secret: ['secret:use'],
	integration: ['integration:use', 'integration:read'],
	memory: ['memory:read'],
	email: ['email:read'],
	execution_context: ['execution_context:read', 'execution_context:execute'],
	machine_capability: ['machine_capability:use'],
}

const contributeExtraByType: Record<
	OrgResourceType,
	ReadonlyArray<OrgPermission>
> = {
	chat: [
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
	],
	file: ['file:write', 'file:comment'],
	package: ['package:write'],
	app: [],
	job: ['job:write'],
	secret: ['secret:write'],
	integration: ['integration:write'],
	memory: ['memory:write'],
	email: ['email:send', 'email:write'],
	execution_context: ['execution_context:write'],
	machine_capability: [],
}

const manageExtraByType: Record<
	OrgResourceType,
	ReadonlyArray<OrgPermission>
> = {
	chat: ['chat:moderate', 'chat:import', 'chat:manage_access', 'chat:delete'],
	file: ['file:delete', 'file:manage_access'],
	package: ['package:delete', 'package:manage_access', 'package:publish'],
	app: ['app:manage_access'],
	job: ['job:manage_access'],
	secret: ['secret:delete', 'secret:manage_access'],
	integration: ['integration:delete', 'integration:manage_access'],
	memory: ['memory:delete', 'memory:manage_access'],
	email: ['email:delete', 'email:manage_access'],
	execution_context: [
		'execution_context:delete',
		'execution_context:manage_access',
	],
	machine_capability: [],
}

/**
 * Read-only resource permissions an `org` grant may carry, so a Member can read
 * every resource of that type without Owner. None of them writes, runs, or
 * reveals a secret value. Left out: `secret:read` (reveals values),
 * `chat:read` (rooms are shared individually),
 * `memory:read` (memories are personal, ADR 0072), and `execution_context:read`
 * (machines are listed per share, not org-wide).
 */
export const orgWideReadPermissions = [
	'file:read',
	'package:read',
	'app:read',
	'job:read',
	'integration:read',
	'email:read',
] as const satisfies ReadonlyArray<OrgPermission>

export type OrgWideReadPermission = (typeof orgWideReadPermissions)[number]

export function isOrgWideReadPermission(
	value: unknown,
): value is OrgWideReadPermission {
	return (orgWideReadPermissions as ReadonlyArray<unknown>).includes(value)
}

/**
 * Manage permissions an `org` grant may carry for every package and package
 * app in the org, current and future. An Owner or Admin may add them. They stay
 * subject to unmappable-credential locks: `package:write` and
 * `package:publish` on a package with unmappable credentials need a grant on
 * that package that allows changes. No other family is grantable org-wide
 * beyond its reads.
 */
export const orgWideManagePermissions = [
	'package:execute',
	'package:write',
	'package:publish',
	'package:delete',
	'package:manage_access',
	'app:execute',
	'app:manage_access',
] as const satisfies ReadonlyArray<OrgPermission>

export type OrgWideManagePermission = (typeof orgWideManagePermissions)[number]

export function isOrgWideManagePermission(
	value: unknown,
): value is OrgWideManagePermission {
	return (orgWideManagePermissions as ReadonlyArray<unknown>).includes(value)
}

/** Org-level permissions that may appear on an `org` resource grant. */
const orgResourceGrantable: ReadonlyArray<OrgPermission> = [
	...orgWideReadPermissions,
	...orgWideManagePermissions,
	'org:read',
	'org:write',
	'org:delete',
	'org:execute',
	'package:create',
	...chatCreationPermissions,
	'file:create',
	'secret:create',
	'integration:create',
	'memory:create',
	'execution_context:create',
	'search:read',
	'member:read',
	'member:write',
	'member:delete',
	'team:read',
	'team:write',
	'team:delete',
	'audit:read',
	'token:read',
	'token:delete',
]

/**
 * Permissions a grant preset expands to for one resource type. `org` has no
 * presets; callers pass an explicit checklist.
 */
export function permissionsForGrantPreset(
	family: OrgResourceType | 'org',
	preset: GrantPreset,
): ReadonlyArray<OrgPermission> {
	if (family === 'org') {
		throw new Error(
			'Grant presets do not apply to the org resource. Pass an explicit permission list.',
		)
	}
	if (preset === 'read') {
		const read = readByType[family]
		if (!read) {
			throw new Error(
				`The Read preset does not apply to ${family}. Use the Use preset instead.`,
			)
		}
		return read
	}
	const use = useByType[family]
	if (preset === 'use') return use
	const contribute = [...use, ...contributeExtraByType[family]]
	if (preset === 'contribute') return contribute
	return [...contribute, ...manageExtraByType[family]]
}

/** True when a permission may be stored on a grant (never billing:*, secret:read). */
export function isGrantablePermission(
	family: OrgResourceType | 'org',
	permission: OrgPermission,
): boolean {
	if (permission === 'billing:read' || permission === 'billing:write') {
		return false
	}
	if (permission === 'secret:read') return false
	if (family === 'org') {
		return orgResourceGrantable.includes(permission)
	}
	return (
		permission.startsWith(`${family}:`) &&
		!isResourceCreationPermission(permission)
	)
}

export function resolveGrantPermissions(input: {
	family: OrgResourceType | 'org'
	preset: GrantPreset | null
	permissions: ReadonlyArray<OrgPermission> | null
}): ReadonlyArray<OrgPermission> {
	if (input.preset) {
		return permissionsForGrantPreset(input.family, input.preset)
	}
	const list = input.permissions ?? []
	for (const permission of list) {
		if (!isGrantablePermission(input.family, permission)) {
			throw new Error(
				`Permission ${permission} cannot be granted on ${input.family}.`,
			)
		}
	}
	return list
}
