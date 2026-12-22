/**
 * Org RBAC vocabulary: `resource-type:action` strings. There is no implied
 * hierarchy (`package:execute` without `package:read` is valid). Site-admin
 * roles (`universal/permissions.ts`) are a separate system and never appear
 * here. See docs/contributing/architecture/authorization.md.
 */

/** Actions grantable on one room. Starting a room or DM belongs to the org. */
export const chatRoomActions = [
	'read',
	'presence',
	'activity',
	'subscribe',
	'events',
	'write',
	'thread',
	'react',
	'mention',
	'mention_team',
	'ask',
	'request_approval',
	'answer',
	'approve',
	'upload',
	'download',
	'stream',
	'transcribe',
	'read_stream',
	'trust',
	'pause',
	'moderate',
	'import',
	'manage_access',
	'delete',
] as const

export type ChatRoomPermission = `chat:${(typeof chatRoomActions)[number]}`
export const chatRoomPermissions: ReadonlyArray<ChatRoomPermission> =
	chatRoomActions.map((action): ChatRoomPermission => `chat:${action}`)

export const chatCreationPermissions = ['chat:create', 'chat:dm'] as const

const resourceActions = {
	chat: chatRoomActions,
	file: ['read', 'comment', 'write', 'delete', 'manage_access'],
	package: ['read', 'execute', 'write', 'delete', 'publish', 'manage_access'],
	app: ['read', 'execute', 'write', 'delete', 'manage_access'],
	job: ['read', 'execute', 'write', 'manage_access'],
	// `secret:read` reveals a value on the website secrets page. It is never
	// grantable, so only Owners and Admins hold it.
	// `secret:read_local` lets a CLI token or profile read a secret's value
	// on the person's own machine, only while that secret allows local reads
	// (ADR 0096).
	secret: ['use', 'read', 'read_local', 'write', 'delete', 'manage_access'],
	integration: ['use', 'read', 'write', 'delete', 'manage_access'],
	memory: ['read', 'write', 'delete', 'manage_access'],
	email: ['read', 'send', 'write', 'delete', 'manage_access'],
	// A registered machine that runs execute. Org roles and org-wide grants
	// confer read, write, delete and manage_access only; `execute` comes from
	// a grant on the context itself (canExecuteOnContext), never from a role.
	// `command` (run host commands, ADR 0093) is never in a preset or role:
	// the operator has it, anyone else needs it granted on the context.
	execution_context: [
		'read',
		'execute',
		'command',
		'write',
		'delete',
		'manage_access',
	],
	// One power a machine offers (the shell, a named command, local network
	// destinations, a host folder). Like `execution_context:execute`, `use`
	// counts only as a grant on the capability itself, never from a role, so
	// checks read the grant directly. Who may grant it is decided on its
	// context (`execution_context:manage_access`).
	machine_capability: ['use'],
} as const

/** A permission family: the `resource-type` half of a permission string. */
export type OrgResourceType = keyof typeof resourceActions

/** Permission families that belong to credentials rather than to a resource type of their own. */
export type CredentialPermissionFamily = Extract<
	OrgResourceType,
	'secret' | 'integration'
>

/**
 * What a grant or per-resource check targets. Secrets, OAuth integrations,
 * MCP servers, and vault bindings are one `credential` type keyed by a
 * stable credential id; their permissions keep the `secret:*` and
 * `integration:*` families.
 */
export type OrgGrantResourceType =
	| Exclude<OrgResourceType, CredentialPermissionFamily>
	| 'credential'

const orgResourceTypes = Object.keys(resourceActions) as Array<OrgResourceType>

export function isOrgResourceType(value: unknown): value is OrgResourceType {
	return (
		typeof value === 'string' &&
		(orgResourceTypes as ReadonlyArray<string>).includes(value)
	)
}

export function isOrgGrantResourceType(
	value: unknown,
): value is OrgGrantResourceType {
	if (value === 'credential') return true
	return (
		isOrgResourceType(value) && value !== 'secret' && value !== 'integration'
	)
}

type ResourcePermission = {
	[Type in OrgResourceType]: `${Type}:${(typeof resourceActions)[Type][number]}`
}[OrgResourceType]

/**
 * Resource types whose creation has its own permission. Jobs and apps come
 * from a package manifest (`package:create` / `package:publish`) and inboxes
 * are made at signup, so they have none.
 */
const creatableResourceTypes = [
	'chat',
	'file',
	'package',
	'secret',
	'integration',
	'memory',
	'execution_context',
] as const satisfies ReadonlyArray<OrgResourceType>

type CreatePermission =
	| `${(typeof creatableResourceTypes)[number]}:create`
	| 'chat:dm'

export function isResourceCreationPermission(
	permission: OrgPermission,
): permission is CreatePermission {
	return permission.endsWith(':create') || permission === 'chat:dm'
}

const orgLevelPermissionList = [
	'org:read',
	'org:write',
	'org:delete',
	'org:execute',
	'search:read',
	'member:read',
	'member:write',
	'member:delete',
	'team:read',
	'team:write',
	'team:delete',
	'billing:read',
	'billing:write',
	'audit:read',
	'token:read',
	'token:delete',
	'profile:manage',
] as const

export type OrgPermission =
	| ResourcePermission
	| CreatePermission
	| (typeof orgLevelPermissionList)[number]

export const orgPermissions: ReadonlyArray<OrgPermission> = [
	...orgResourceTypes.flatMap((type) =>
		resourceActions[type].map(
			(action) => `${type}:${action}` as ResourcePermission,
		),
	),
	...creatableResourceTypes.map((type) => `${type}:create` as CreatePermission),
	'chat:dm',
	...orgLevelPermissionList,
]

const orgPermissionSet: ReadonlySet<string> = new Set(orgPermissions)

export function isOrgPermission(value: unknown): value is OrgPermission {
	return typeof value === 'string' && orgPermissionSet.has(value)
}

/**
 * Removed permissions that stored credentials, lineages, and tickets may still
 * carry. They never gated anything, so readers drop them instead of rejecting
 * the whole list.
 */
export const retiredOrgPermissionNames = [
	'app:create',
	'email:create',
	'job:create',
	'job:delete',
] as const

const retiredOrgPermissions: ReadonlySet<string> = new Set(
	retiredOrgPermissionNames,
)

export function rollbackReadableOrgPermission<T>(value: T) {
	if (value === 'integration:view') return 'integration:read'
	if (value === 'secret:read') return 'secret:read_local'
	return value
}

export function readStoredOrgPermissions(
	values: ReadonlyArray<unknown>,
): Array<OrgPermission> {
	return [
		...new Set(
			values.map(rollbackReadableOrgPermission).filter(isOrgPermission),
		),
	]
}

export function withoutRetiredOrgPermissions<T>(
	values: ReadonlyArray<T>,
): Array<T> {
	return values.filter(
		(value) => typeof value !== 'string' || !retiredOrgPermissions.has(value),
	)
}
