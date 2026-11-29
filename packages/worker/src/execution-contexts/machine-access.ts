import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outboundCause,
	durableObject,
} from '@kody-internal/shared/effect/outbound.ts'

import {
	type GrantSubjectChoices,
	grantSubjectMatchSql,
} from '#worker/authorization/grant-subjects.ts'
import {
	parseAllowedPackages,
	stringifyAllowedPackages,
} from '#worker/mcp/secrets/allowed-packages.ts'
import { softDeleteGrant, upsertGrant } from '#worker/orgs/access-writes.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import { grantResourceToProfile } from '#worker/profiles/package-grants.ts'
import { isOlderCliVersion } from '#universal/execution-contexts.ts'
import { refreshOpenShellNotice } from './box-notices.ts'
import { ExecutionContextError } from './errors.ts'
import {
	type MachineCapabilityRow,
	machineCapabilityUsePermission,
	networkCapabilityName,
} from './machine-capabilities.ts'
import {
	type ExecutionContextCaller,
	loadVisibleContext,
	recordContextAudit,
} from './service.ts'
import { readShellCommandUse, summarizeShellUse } from './shell-suggestions.ts'
import { canManageContext, parseGrant, sessionStub } from './store.ts'

/** The kinds that can be shared. The shell and host folders stay with the operator. */
export const shareableMachineCapabilityKinds = ['command', 'lan'] as const

type ShareableKind = (typeof shareableMachineCapabilityKinds)[number]

/** The kinds whose use the operator can limit to listed packages. */
export const packageLimitedMachineCapabilityKinds = [
	'shell',
	'command',
	'lan',
	'fs',
] as const

type PackageLimitedKind = (typeof packageLimitedMachineCapabilityKinds)[number]

export const maxMachineAccessPackages = 50

const kindWords = {
	shell: 'shell',
	command: 'command',
	lan: 'local network destination',
	fs: 'host folder',
} as const

/** A machine access grant reaches a person directly, through a team, or as a member of the org. */
// A profile's grant is checked as a layer of its chain (checkProfileChain), not here.
export const machineAccessGrantSubjects = {
	user: 'include',
	team: 'include',
	org: 'include',
	profile: {
		exclude:
			'Profile grants narrow a profile; they never grant the person behind it.',
	},
} as const satisfies GrantSubjectChoices

/** Whether a live grant in `orgId` gives `userId` Use of the capability. */
export const hasMachineAccessGrant = Effect.fn(
	'machine-access.hasMachineAccessGrant',
)(function* (
	db: D1Database,
	input: { capabilityId: string; userId: string; orgId: string },
) {
	const match = grantSubjectMatchSql({
		subjects: machineAccessGrantSubjects,
		personId: input.userId,
		boundOrgId: input.orgId,
	})
	const row = yield* d1('machine-access.hasMachineAccessGrant.first', () =>
		db
			.prepare(
				`SELECT 1 AS ok FROM grants g
			 WHERE g.resource_type = 'machine_capability' AND g.resource_id = ?
			   AND g.org_id = ? AND g.deleted_at IS NULL
			   AND EXISTS (
				SELECT 1 FROM grant_permissions gp
				WHERE gp.grant_id = g.id AND gp.permission = '${machineCapabilityUsePermission}'
			   )
			   AND ${match.sql}
			 LIMIT 1`,
			)
			.bind(input.capabilityId, input.orgId, ...match.binds)
			.first(),
	).pipe(Effect.mapError(outboundCause))
	return row !== null
})

type GrantRow = {
	id: string
	resource_id: string
	subject_type: 'user' | 'team' | 'org' | 'profile'
	subject_id: string
	username: string | null
	team_slug: string | null
	profile_name: string | null
	profile_acting_user_id: string | null
}

const loadMachineAccess = Effect.fn('machine-access.loadMachineAccess')(
	function* (
		caller: ExecutionContextCaller,
		contextId: string,
		manages: boolean,
	) {
		const db = caller.env.APP_DB
		const [capabilities, grants] = yield* Effect.all(
			[
				d1('machine-access.loadMachineAccess.all', () =>
					db
						.prepare(
							`SELECT * FROM machine_capabilities
				 WHERE context_id = ? AND removed_at IS NULL
				   AND (kind != 'shell' OR EXISTS (
					SELECT 1 FROM execution_contexts c
					WHERE c.id = machine_capabilities.context_id
					  AND json_extract(c.grant_json, '$.commands.enabled') = 1
				   ))
				   AND (kind != 'lan' OR name != '*' OR EXISTS (
					SELECT 1 FROM execution_contexts c
					WHERE c.id = machine_capabilities.context_id
					  AND json_extract(c.grant_json, '$.egress.mode') = 'public-and-lan'
				   ))
				 ORDER BY kind, name`,
						)
						.bind(contextId)
						.all<MachineCapabilityRow>(),
				).pipe(Effect.mapError(outboundCause)),
				d1('machine-access.loadMachineAccess.all', () =>
					db
						.prepare(
							`SELECT g.id, g.resource_id, g.subject_type, g.subject_id, u.username,
					t.slug AS team_slug, p.name AS profile_name,
					p.acting_user_id AS profile_acting_user_id
				 FROM grants g
				 LEFT JOIN users u ON g.subject_type = 'user' AND u.stable_user_id = g.subject_id
				 LEFT JOIN teams t ON g.subject_type = 'team' AND t.id = g.subject_id
					AND t.org_id = g.org_id AND t.deleted_at IS NULL
				 LEFT JOIN profiles p ON g.subject_type = 'profile' AND p.id = g.subject_id
					AND p.org_id = g.org_id AND p.revoked_at IS NULL
				 WHERE g.resource_type = 'machine_capability' AND g.org_id = ?
				   AND g.deleted_at IS NULL
				   AND (g.expires_at IS NULL OR g.expires_at > ?)
				   AND g.resource_id IN (
					SELECT id FROM machine_capabilities WHERE context_id = ?
				   )
				 ORDER BY g.created_at`,
						)
						.bind(
							caller.orgId,
							new Date(
								Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
							).toISOString(),
							contextId,
						)
						.all<GrantRow>(),
				).pipe(Effect.mapError(outboundCause)),
			],
			{ concurrency: 'unbounded' },
		)
		const packageNames = manages
			? yield* loadPackageNames(
					db,
					caller.orgId,
					capabilities.results.flatMap((capability) =>
						parseAllowedPackages(capability.allowed_packages_json),
					),
				)
			: new Map<string, string>()
		const entries = capabilities.results.map((capability) => ({
			id: capability.id,
			kind: capability.kind,
			name: capability.name,
			description: capability.description,
			shareable:
				isShareable(capability.kind) &&
				capability.name !== networkCapabilityName,
			// Empty: code that is not a saved package, and packages the operator's
			// org wrote or adopted. Otherwise only these, and no ad hoc code.
			...(manages
				? {
						allowedPackages: parseAllowedPackages(
							capability.allowed_packages_json,
						).map((id) => ({ id, name: packageNames.get(id) ?? id })),
					}
				: {}),
			grants: grants.results
				.filter(
					(grant) =>
						grant.resource_id === capability.id &&
						// Someone who does not manage the machine sees only what they
						// gave their own profiles.
						(manages || grant.profile_acting_user_id === caller.userId),
				)
				.flatMap((grant) => {
					const subject =
						grant.subject_type === 'org'
							? ({ kind: 'everyone' } as const)
							: grant.subject_type === 'team'
								? grant.team_slug
									? ({ kind: 'team', slug: grant.team_slug } as const)
									: null
								: grant.subject_type === 'profile'
									? grant.profile_name
										? ({
												kind: 'profile',
												id: grant.subject_id,
												name: grant.profile_name,
											} as const)
										: null
									: grant.username
										? ({ kind: 'user', handle: grant.username } as const)
										: null
					return subject ? [{ grantId: grant.id, subject }] : []
				}),
		}))
		// Without Manage, a person's view is their own profiles' grants, not
		// everything the machine defines.
		return manages
			? entries
			: entries.filter((entry) => entry.grants.length > 0)
	},
)

/**
 * Names for the listed packages the caller's org owns. A package from another
 * org stays an id: a list entry is not access to that package.
 */
const loadPackageNames = Effect.fn('machine-access.loadPackageNames')(
	function* (db: D1Database, orgId: string, ids: Array<string>) {
		const names = new Map<string, string>()
		yield* Effect.forEach(
			[...new Set(ids)],
			(id) =>
				Effect.gen(function* () {
					const saved = yield* legacy(
						'machine-access.loadPackageNames.getSavedPackageByIdInAnyOrg',
						() => getSavedPackageByIdInAnyOrg(db, id),
					)
					if (saved?.userId === orgId) names.set(id, saved.name)
				}),
			{ concurrency: 'unbounded' },
		)
		return names
	},
)

const missingPackages = Effect.fn('machine-access.missingPackages')(function* (
	db: D1Database,
	ids: Array<string>,
) {
	const found = yield* Effect.forEach(
		ids,
		(id) =>
			legacy('machine-access.missingPackages.getSavedPackageByIdInAnyOrg', () =>
				getSavedPackageByIdInAnyOrg(db, id),
			),
		{ concurrency: 'unbounded' },
	)
	return ids.filter((_, index) => found[index] === null)
})

function isShareable(kind: string): kind is ShareableKind {
	return (shareableMachineCapabilityKinds as ReadonlyArray<string>).includes(
		kind,
	)
}

/**
 * What a caller whose credential lacks `execution_context:manage_access`
 * may still do: give their own profiles what they can use, and take it back.
 */
export type MachineAccessScope = { withoutManageAccess?: true }

/**
 * The context plus whether the caller manages its machine access. Someone
 * who neither manages it nor has it shared with them learns nothing about
 * what the machine defines.
 */
const loadMachineAccessContext = Effect.fn(
	'machine-access.loadMachineAccessContext',
)(function* (
	caller: ExecutionContextCaller,
	ref: string,
	scope: MachineAccessScope,
) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	const role = caller.request.membership?.role
	const manages =
		!scope.withoutManageAccess &&
		(canManageContext(access) || role === 'owner' || role === 'admin')
	if (!manages && !access.granted) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: `${row.name} is not shared with you.`,
			}),
		)
	}
	return { row, access, manages }
})

/**
 * The operator, Manage holders and org owners see every grant. Anyone else
 * who can see the context sees only the grants on their own profiles.
 */
export const listMachineAccess = Effect.fn('machine-access.listMachineAccess')(
	function* (
		caller: ExecutionContextCaller,
		ref: string,
		scope: MachineAccessScope = {},
	) {
		const { row, access, manages } = yield* loadMachineAccessContext(
			caller,
			ref,
			scope,
		)
		return {
			id: row.id,
			canGrant: manages && access.isOperator,
			capabilities: yield* loadMachineAccess(caller, row.id, manages),
		}
	},
)

/**
 * Share one named command or local network destination. Only the operator
 * grants: the machine is theirs, and a grant lets someone else's run act on
 * it. The person still needs the context shared with them to run there.
 */
export const grantMachineAccess = Effect.fn(
	'machine-access.grantMachineAccess',
)(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: {
		kind: ShareableKind
		name: string
		subject:
			| { type: 'user' | 'team' | 'org'; id: string }
			| { type: 'profile'; id: string }
	},
	scope: MachineAccessScope = {},
) {
	const { row, access, manages } = yield* loadMachineAccessContext(
		caller,
		ref,
		scope,
	)
	const { subject } = input
	if (!isShareable(input.kind) || input.name === networkCapabilityName) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'invalid_request',
				message:
					'Only named commands and local network destinations can be shared. The unrestricted shell, the whole local network and host folders cannot.',
			}),
		)
	}
	if (subject.type !== 'profile' && !(manages && access.isOperator)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: `Only ${row.name}'s operator can share its named commands and local network destinations.`,
			}),
		)
	}
	if (subject.type === 'user' && subject.id === caller.userId) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'invalid_request',
				message: `You operate ${row.name}, so you already have its machine access.`,
			}),
		)
	}
	const db = caller.env.APP_DB
	const capability = yield* d1('machine-access.grantMachineAccess.first', () =>
		db
			.prepare(
				`SELECT * FROM machine_capabilities
			 WHERE context_id = ? AND kind = ? AND name = ? AND removed_at IS NULL`,
			)
			.bind(row.id, input.kind, input.name)
			.first<MachineCapabilityRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (!capability) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 404,
				code: 'machine_capability_off',
				message: `${row.name} defines no ${input.kind === 'lan' ? 'local network destination' : 'command'} named "${input.name}". \`kody context capability list\` on that machine shows what it defines.`,
			}),
		)
	}
	if (subject.type === 'profile') {
		// A profile only narrows the person it acts for, so that person gives
		// it what they hold themselves: the operator's own access, or a grant.
		if (
			!access.isOperator &&
			!(yield* hasMachineAccessGrant(db, {
				capabilityId: capability.id,
				userId: caller.userId,
				orgId: caller.orgId,
			}))
		) {
			return yield* Effect.fail(
				new ExecutionContextError({
					status: 403,
					code: 'machine_capability_not_granted',
					message: `You are not granted "${capability.name}" on ${row.name}, so your profile cannot get it. The machine's operator can share it with you first.`,
				}),
			)
		}
		yield* legacy(
			'machine-access.grantMachineAccess.grantResourceToProfile',
			() =>
				grantResourceToProfile({
					env: caller.env,
					request: caller.request,
					profileId: subject.id,
					resource: {
						type: 'machine_capability',
						id: capability.id,
						label: `"${capability.name}" on ${row.name}`,
					},
					preset: null,
					permissions: [machineCapabilityUsePermission],
					ifParentLacks: 'Give the parent profile this machine access first.',
				}),
		)
	} else {
		yield* legacy('machine-access.grantMachineAccess.upsertGrant', () =>
			upsertGrant({
				db,
				orgId: caller.orgId,
				resourceType: 'machine_capability',
				resourceId: capability.id,
				subject,
				preset: null,
				permissions: [machineCapabilityUsePermission],
				createdByUserId: caller.userId,
				audit: orgAuditWriterFromCaller(caller.env, caller.callerContext),
			}),
		)
	}
	yield* recordContextAudit(caller, row.id, 'machine_access_granted', {
		capability: capability.name,
		capabilityId: capability.id,
		kind: capability.kind,
		subject,
	})
	return {
		id: row.id,
		canGrant: manages && access.isOperator,
		capabilities: yield* loadMachineAccess(caller, row.id, manages),
	}
})

/** Take a grant back. Each use is checked, so it stops on the next call. */
export const revokeMachineAccess = Effect.fn(
	'machine-access.revokeMachineAccess',
)(function* (
	caller: ExecutionContextCaller,
	ref: string,
	grantId: string,
	scope: MachineAccessScope = {},
) {
	const { row, access, manages } = yield* loadMachineAccessContext(
		caller,
		ref,
		scope,
	)
	const db = caller.env.APP_DB
	const grant = yield* d1('machine-access.revokeMachineAccess.first', () =>
		db
			.prepare(
				`SELECT g.id, c.id AS capability_id, c.name, c.kind,
				p.acting_user_id AS profile_acting_user_id
			 FROM grants g
			 INNER JOIN machine_capabilities c ON c.id = g.resource_id AND c.context_id = ?
			 LEFT JOIN profiles p ON g.subject_type = 'profile' AND p.id = g.subject_id
				AND p.org_id = g.org_id
			 WHERE g.id = ? AND g.org_id = ? AND g.resource_type = 'machine_capability'
			   AND g.deleted_at IS NULL`,
			)
			.bind(row.id, grantId, caller.orgId)
			.first<{
				id: string
				capability_id: string
				name: string
				kind: string
				profile_acting_user_id: string | null
			}>(),
	).pipe(Effect.mapError(outboundCause))
	// A person takes back what they gave their own profile; everything else
	// needs the operator, Manage, or an org owner.
	if (!grant || (!manages && grant.profile_acting_user_id !== caller.userId)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 404,
				code: 'not_found',
				message: `${row.name} has no machine access grant with that id in this org.`,
			}),
		)
	}
	yield* legacy('machine-access.revokeMachineAccess.softDeleteGrant', () =>
		softDeleteGrant({
			db,
			orgId: caller.orgId,
			grantId,
			audit: orgAuditWriterFromCaller(caller.env, caller.callerContext),
		}),
	)
	yield* recordContextAudit(caller, row.id, 'machine_access_revoked', {
		capability: grant.name,
		capabilityId: grant.capability_id,
		kind: grant.kind,
		grantId,
	})
	return {
		id: row.id,
		canGrant: manages && access.isOperator,
		capabilities: yield* loadMachineAccess(caller, row.id, manages),
	}
})

/** First Kody CLI whose machines ask Kody before a run uses the whole local network. */
export const wholeNetworkAskCliVersion = '3.44.0'

function asksBeforeWholeNetwork(row: {
	client_name: string | null
	client_version: string | null
}) {
	return (
		(row.client_name === 'kody-cli' || row.client_name === '@kodycodes/cli') &&
		Boolean(row.client_version) &&
		!isOlderCliVersion(row.client_version!, wholeNetworkAskCliVersion)
	)
}

/**
 * Limit one named command, local network destination or host folder to
 * listed packages, or lift the limit with an empty list. Operator only: the
 * list decides which code may act on their machine.
 */
export const setMachineAccessPackages = Effect.fn(
	'machine-access.setMachineAccessPackages',
)(function* (
	caller: ExecutionContextCaller,
	ref: string,
	input: { kind: PackageLimitedKind; name: string; packageIds: Array<string> },
) {
	const { row, access, manages } = yield* loadMachineAccessContext(
		caller,
		ref,
		{},
	)
	if (!(manages && access.isOperator)) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: `Only ${row.name}'s operator can choose which packages use its machine access.`,
			}),
		)
	}
	const db = caller.env.APP_DB
	const capability = yield* d1(
		'machine-access.setMachineAccessPackages.first',
		() =>
			db
				.prepare(
					`SELECT * FROM machine_capabilities
			 WHERE context_id = ? AND kind = ? AND name = ? AND removed_at IS NULL`,
				)
				.bind(row.id, input.kind, input.name)
				.first<MachineCapabilityRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (
		capability?.kind === 'shell' &&
		parseGrant(row).commands?.enabled !== true
	) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'execution_context_commands_off',
				message: `Host commands are off on ${row.name}, so there is no shell to limit. Its owner turns them on from that machine with \`kody context commands on\`.`,
			}),
		)
	}
	if (
		input.kind === 'lan' &&
		input.name === networkCapabilityName &&
		(!capability || parseGrant(row).egress.mode !== 'public-and-lan')
	) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: capability ? 403 : 404,
				code: 'machine_capability_off',
				message: `The local network is off on ${row.name}, so there is nothing to limit. Its owner turns it on from that machine with \`kody context grant lan on\`. The entry is kind "lan", name "*".`,
			}),
		)
	}
	if (
		input.kind === 'lan' &&
		input.name === networkCapabilityName &&
		input.packageIds.length > 0 &&
		!asksBeforeWholeNetwork(row)
	) {
		// An older machine does not ask Kody before using the whole local
		// network, so a list here would look like a limit and limit nothing.
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 409,
				code: 'daemon_outdated',
				message: `${row.name} runs ${row.client_version ? `Kody CLI ${row.client_version}` : 'a Kody CLI that has not reported its version'}, which does not check a package list for the whole local network, so Kody will not save one. Update the machine to Kody CLI ${wholeNetworkAskCliVersion} or newer with \`kody update\` and let it reconnect, or limit a named local network destination instead.`,
			}),
		)
	}
	if (!capability && input.kind === 'shell') {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 404,
				code: 'machine_capability_off',
				message: `${row.name} has never had host commands turned on, so it has no shell to limit. The shell's name is "shell".`,
			}),
		)
	}
	if (!capability) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 404,
				code: 'machine_capability_off',
				message: `${row.name} defines no ${kindWords[input.kind]} named "${input.name}". executionContextMachineAccessList shows what it defines.`,
			}),
		)
	}
	if (input.packageIds.some((id) => id.trim() === '')) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'invalid_request',
				message:
					'A package id cannot be blank. Pass [] to lift the package limit.',
			}),
		)
	}
	const before = parseAllowedPackages(capability.allowed_packages_json)
	const after = parseAllowedPackages(stringifyAllowedPackages(input.packageIds))
	if (after.length > maxMachineAccessPackages) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'invalid_request',
				message: `A machine access entry lists at most ${maxMachineAccessPackages} packages.`,
			}),
		)
	}
	const added = after.filter((id) => !before.includes(id))
	const unknown = yield* missingPackages(db, added)
	if (unknown.length > 0) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 400,
				code: 'invalid_request',
				message: `No saved package has the id ${unknown.join(', ')}. Pass package ids (packageGet returns one as package_id).`,
			}),
		)
	}
	const removed = before.filter((id) => !after.includes(id))
	if (added.length > 0 || removed.length > 0) {
		yield* d1('machine-access.setMachineAccessPackages.run', () =>
			db
				.prepare(
					`UPDATE machine_capabilities SET allowed_packages_json = ?, updated_at = ?
				 WHERE id = ? AND removed_at IS NULL`,
				)
				.bind(
					JSON.stringify(after),
					new Date(
						Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
					).toISOString(),
					capability.id,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		yield* recordContextAudit(
			caller,
			row.id,
			'machine_access_packages_changed',
			{
				capability: capability.name,
				capabilityId: capability.id,
				kind: capability.kind,
				added,
				removed,
			},
		)
		if (capability.kind === 'shell') yield* refreshOpenShellNotice(db, row)
	}
	return {
		id: row.id,
		canGrant: true,
		capabilities: yield* loadMachineAccess(caller, row.id, manages),
	}
})

/** How many of the newest shell commands a suggestion is built from. */
const shellSuggestionCommands = 1000

/**
 * What the unrestricted shell was used for in this org, from the audit log
 * (kept 30 days), as a starting point for narrowing it. Operator only: it
 * quotes command text, and only the operator can act on it.
 */
export const suggestShellNarrowing = Effect.fn(
	'machine-access.suggestShellNarrowing',
)(function* (caller: ExecutionContextCaller, ref: string) {
	const { row, access } = yield* loadVisibleContext(caller, ref)
	if (!access.isOperator) {
		return yield* Effect.fail(
			new ExecutionContextError({
				status: 403,
				code: 'not_granted',
				message: `Only ${row.name}'s operator can see what its shell was used for.`,
			}),
		)
	}
	const page = yield* durableObject(
		'machine-access.suggestShellNarrowing.listShellCommands',
		() =>
			sessionStub(caller.env, row.id).listShellCommands({
				orgId: caller.orgId,
				limit: shellSuggestionCommands,
			}),
	).pipe(Effect.mapError(outboundCause))
	const uses = page.rows.flatMap((use) => readShellCommandUse(use) ?? [])
	const summary = summarizeShellUse(uses)
	const names = yield* loadPackageNames(
		caller.env.APP_DB,
		caller.orgId,
		summary.packages.map((entry) => entry.packageId),
	)
	const named = (id: string) => ({ id, name: names.get(id) ?? id })
	return {
		id: row.id,
		shellOn: parseGrant(row).commands?.enabled === true,
		commands: uses.length,
		from: uses.at(-1)?.at ?? null,
		to: uses[0]?.at ?? null,
		/** Older commands exist beyond the ones counted here. */
		more: page.more,
		adHocCommands: summary.adHocCommands,
		packages: summary.packages.map(({ packageId, ...seen }) => ({
			...named(packageId),
			...seen,
		})),
		programs: summary.programs.map(({ packageIds, ...seen }) => ({
			...seen,
			packages: packageIds.map(named),
		})),
		morePrograms: summary.morePrograms,
	}
})
