import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import {
	executionContextListDefaultLimit,
	executionContextListMaxLimit,
} from '#universal/execution-contexts.ts'
import { ecpMaxChainContexts } from '@kody-internal/shared/execution-context-protocol/index.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { z } from 'zod'
import { ExecutionContextError } from '#worker/execution-contexts/errors.ts'
import {
	authorize,
	AuthorizationError,
} from '#worker/authorization/authorize.ts'
import {
	grantMachineAccess,
	listMachineAccess,
	type MachineAccessScope,
	maxMachineAccessPackages,
	packageLimitedMachineCapabilityKinds,
	revokeMachineAccess,
	setMachineAccessPackages,
	suggestShellNarrowing,
	shareableMachineCapabilityKinds,
} from '#worker/execution-contexts/machine-access.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	resolvePersonId,
	resolveTeamId,
} from '#mcp/capabilities/access/shared.ts'
import {
	attachContext,
	cancelContextRun,
	chainResponse,
	daemonConfig,
	daemonLogs,
	daemonRestart,
	daemonStatus,
	daemonUpdate,
	pauseContext,
	resumeContext,
	detachContext,
	deleteContext,
	getContextDetail,
	getSharing,
	listAudit,
	listContexts,
	listRuns,
	optIn,
	optOut,
	removeShare,
	requireExecutionContextsCaller,
	revokeContext,
	setChain,
	setSharing,
	updateContext,
} from '#worker/execution-contexts/service.ts'
import {
	dismissContextNotice,
	previewShare,
} from '#worker/execution-contexts/notices-service.ts'

const domain = capabilityDomainNames.executionContexts
const idSchema = z
	.string()
	.min(1)
	.describe('Execution context id (ec_...) or its name in this org.')

function caller(ctx: CapabilityContext) {
	return requireExecutionContextsCaller(ctx)
}

// Someone a machine is only shared with still gives their own profiles what
// they can use. Everything else on these tools needs manage_access.
const machineAccessSurface = [
	'execution_context:manage_access',
	'execution_context:execute',
] as const satisfies ReadonlyArray<OrgPermission>

const machineAccessScope: (
	ctx: CapabilityContext,
) => Effect.Effect<MachineAccessScope, unknown> = Effect.fn(
	'execution-contexts.capabilities.machineAccessScope',
)(function* (ctx: CapabilityContext) {
	{
		const tryExit = yield* Effect.exit(
			Effect.gen(function* () {
				yield* legacy('authorize', () =>
					authorize(
						{ env: ctx.env, request: ctx.callerContext.request ?? null },
						'execution_context:manage_access',
					),
				)
				return {}
			}),
		)
		if (Exit.isFailure(tryExit)) {
			if (Cause.hasInterrupts(tryExit.cause))
				return yield* Effect.failCause(tryExit.cause)
			const error = Cause.squash(tryExit.cause)

			if (!(error instanceof AuthorizationError))
				return yield* Effect.fail(error)
			return { withoutManageAccess: true }
		} else {
			return tryExit.value
		}
	}
})

const chainEntrySchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('context'), id: z.string().min(1) }),
	z.object({ kind: z.literal('cloud') }),
])

export const executionContextListCapability = defineDomainCapability(domain, {
	name: 'executionContextList',
	contextRuns: 'allow',
	orgPermission: 'execution_context:read',
	description:
		'List execution contexts (machines running `kody daemon`) visible in this org: yours, ones shared with you, and ones attached to this org. Each item says whether you can use it, why not (unusableReason), whether it is in your chain, and its grant summary. The response also lists usable contexts that are in none of your chain (unutilized). Results are ordered by name and paged: pass nextCursor back as cursor until it is null.',
	keywords: [
		'execution context',
		'machine',
		'daemon',
		'local',
		'build server',
		'runner',
	],
	readOnly: true,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({
		cursor: z
			.string()
			.min(1)
			.max(1024)
			.optional()
			.describe('nextCursor from a previous page. Omit for the first page.'),
		limit: z
			.number()
			.int()
			.min(1)
			.max(executionContextListMaxLimit)
			.optional()
			.describe(
				`Contexts per page, ${executionContextListDefaultLimit} by default and at most ${executionContextListMaxLimit}.`,
			),
	}),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('listContexts', () => listContexts(awaited1, args))
			})
		})
	},
})

export const executionContextGetCapability = defineDomainCapability(domain, {
	name: 'executionContextGet',
	contextRuns: 'allow',
	orgPermission: 'execution_context:read',
	description:
		'Get one execution context with status, grants, your access, chain usage, and (for its operator, Manage holders and org owners) sharing.',
	keywords: ['execution context', 'machine', 'status'],
	readOnly: true,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({ id: idSchema }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('getContextDetail', () =>
					getContextDetail(awaited1, args.id),
				)
			})
		})
	},
})

export const grantPatchSchema = z
	.object({
		fs: z
			.array(z.object({ path: z.string().min(1), mode: z.enum(['ro', 'rw']) }))
			.max(32)
			.optional(),
		egress: z
			.object({
				mode: z.enum(['public', 'public-and-lan', 'allowlist', 'none']),
				hosts: z.array(z.string().min(1)).max(64).optional(),
				ports: z.array(z.number().int().min(1).max(65535)).max(32).optional(),
			})
			.optional(),
		runtime: z
			.union([
				z.object({ mode: z.literal('all') }),
				z.object({
					mode: z.literal('allowlist'),
					paths: z.array(z.string().min(1)).max(256),
				}),
			])
			.optional(),
		limits: z
			.object({
				timeoutMs: z
					.number()
					.int()
					.min(1000)
					.max(15 * 60_000)
					.optional(),
				memoryMb: z.number().int().min(64).max(8192).optional(),
				maxConcurrent: z.number().int().min(1).max(16).optional(),
			})
			.optional(),
		commands: z
			.object({ enabled: z.boolean() })
			.optional()
			.describe(
				'Host commands (kody.command.*). Only `{ "enabled": false }` is accepted here: it turns commands off at once. Turning them on is a local action on the machine (`kody context commands on` or the desktop app), never an API call.',
			),
	})
	.loose()
	.refine((grant) => !('credentials' in grant), {
		message:
			"grant.credentials was removed: every run on a context uses its requester's credentials as it would in Kody cloud. Drop the credentials field.",
	})
	.describe(
		'Server-side grant. The daemon intersects it with the machine local policy (`kody context policy` on that machine), so it can only narrow what the machine allows. fs entries are absolute host folders with mode ro or rw; a folder is mounted at its real path only where both layers allow it, with the narrower mode, and the context offers `requires: ["fs"]` only while at least one folder is mounted.',
	)

export const executionContextUpdateCapability = defineDomainCapability(domain, {
	name: 'executionContextUpdate',
	contextRuns: 'deny',
	orgPermission: 'execution_context:write',
	description:
		"Rename an execution context or change its grant (files, egress, Kody API runtime allowlist, limits), or turn host commands off (`grant.commands.enabled: false`; turning them on happens only on the machine). Every run on a context uses its requester's credentials exactly as in Kody cloud (requests leave from Kody cloud, so values never reach the machine). Needs Contribute or Manage on it.",
	keywords: ['execution context', 'grant', 'rename'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({
		id: idSchema,
		name: z
			.string()
			.regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
			.optional(),
		grant: grantPatchSchema.optional(),
		team_slug: z
			.string()
			.min(1)
			.nullable()
			.optional()
			.describe(
				'The team this machine is for (null clears). Grants nothing: Kody flags the machine when its login is not an agent profile assigned to that team. Needs Manage.',
			),
	}),
	handler(args, ctx) {
		return Effect.gen(function* () {
			const resolved = yield* legacy('caller', () => caller(ctx))
			const teamId =
				args.team_slug === undefined
					? undefined
					: args.team_slug === null
						? null
						: yield* resolveTeamId(ctx.env.APP_DB, resolved.orgId, {
								teamId: null,
								teamSlug: args.team_slug,
							})
			return yield* legacy('updateContext', () =>
				updateContext(resolved, args.id, {
					...(args.name ? { name: args.name } : {}),
					...(args.grant ? { grant: args.grant as never } : {}),
					...(teamId !== undefined ? { teamId } : {}),
				}),
			)
		})
	},
})

export const executionContextRevokeCapability = defineDomainCapability(domain, {
	name: 'executionContextRevoke',
	contextRuns: 'deny',
	orgPermission: 'execution_context:delete',
	description:
		'Revoke an execution context: its key stops working, the daemon is disconnected, and in-flight runs are cancelled. In an attached org this detaches it instead.',
	keywords: ['execution context', 'revoke', 'delete'],
	readOnly: false,
	idempotent: true,
	destructive: true,
	inputSchema: z.object({ id: idSchema }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('revokeContext', () =>
					revokeContext(awaited1, args.id),
				)
			})
		})
	},
})

export const executionContextDeleteCapability = defineDomainCapability(domain, {
	name: 'executionContextDelete',
	contextRuns: 'deny',
	orgPermission: 'execution_context:delete',
	description:
		'Permanently delete a revoked execution context so it no longer appears in executionContextList. Only works after executionContextRevoke; a context that is not revoked is refused. Removes its shares, opt-ins, org attachments and chain entries. Past runs keep the machine name in their run history. Pass the ec_ id, or the name when one revoked context has it.',
	keywords: [
		'execution context',
		'delete',
		'remove',
		'permanently delete',
		'clean up revoked machine',
	],
	readOnly: false,
	idempotent: false,
	destructive: true,
	inputSchema: z.object({ id: idSchema }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('deleteContext', () =>
					deleteContext(awaited1, args.id),
				)
			})
		})
	},
})

export const executionContextOptInCapability = defineDomainCapability(domain, {
	name: 'executionContextOptIn',
	contextRuns: 'deny',
	orgPermission: 'execution_context:execute',
	description:
		"Join an execution context someone shared with you (to turn the execution contexts experiment on for your account, use experimentSet instead). Opting in is consent: the operator can see the code, inputs, logs and results of your runs, and while a run is active their machine can use your credentials (GitHub, email and others you've connected) and read the responses. Credential values stay in Kody cloud. Read the returned notice. Opting in does not add it to your chain.",
	keywords: ['execution context', 'opt in', 'join'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({ id: idSchema }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('optIn', () => optIn(awaited1, args.id))
			})
		})
	},
})

export const executionContextOptOutCapability = defineDomainCapability(domain, {
	name: 'executionContextOptOut',
	contextRuns: 'deny',
	orgPermission: 'execution_context:execute',
	description:
		'Leave an execution context: removes it from your chain and stops your runs on it. Returns your updated chain.',
	keywords: ['execution context', 'opt out', 'leave'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({ id: idSchema }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('optOut', () => optOut(awaited1, args.id))
			})
		})
	},
})

export const executionContextShareListCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextShareList',
		contextRuns: 'allow',
		orgPermission: 'execution_context:read',
		description:
			'List who an execution context is shared with in this org (people, teams, everyone in the org, attached orgs). For its operator, Manage holders and org owners.',
		keywords: ['execution context', 'sharing', 'collaborators'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({ id: idSchema }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('getSharing', () =>
						getSharing(awaited1, args.id),
					)
				})
			})
		},
	},
)

export const executionContextShareSetCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextShareSet',
		contextRuns: 'deny',
		orgPermission: 'execution_context:manage_access',
		description:
			'Share an execution context with a person (username or user_id, including outside collaborators), a team, or everyone in the org (all_members). People you share with run code on this machine after they opt in, with their own credentials; the operator sees their code, inputs, logs and results, including responses to their credentialed requests. Only the operator or a Manage holder may add.',
		keywords: ['execution context', 'share', 'grant'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			username: z.string().min(1).optional(),
			user_id: z.string().min(1).optional(),
			team_slug: z.string().min(1).optional(),
			team_id: z.string().min(1).optional(),
			preset: z.enum(['use', 'contribute', 'manage']).default('use'),
			commands: z
				.boolean()
				.optional()
				.describe(
					"Refused with commands_operator_only: host commands (kody.command.*) run only for the context's operator, so shares never include execution_context:command.",
				),
			all_members: z.boolean().optional(),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const resolved = yield* legacy('caller', () => caller(ctx))
				const add: Array<{
					subject: { type: 'user' | 'team'; id: string }
					preset: 'use' | 'contribute' | 'manage'
					commands?: boolean
				}> = []
				if (args.team_slug || args.team_id) {
					add.push({
						subject: {
							type: 'team',
							id: yield* resolveTeamId(ctx.env.APP_DB, resolved.orgId, {
								teamId: args.team_id ?? null,
								teamSlug: args.team_slug ?? null,
							}),
						},
						preset: args.preset,
						...(args.commands ? { commands: true } : {}),
					})
				} else if (args.username || args.user_id) {
					add.push({
						subject: {
							type: 'user',
							id: yield* resolvePersonId(ctx.env.APP_DB, {
								userId: args.user_id ?? null,
								username: args.username ?? null,
							}),
						},
						preset: args.preset,
						...(args.commands ? { commands: true } : {}),
					})
				}
				return yield* legacy('setSharing', () =>
					setSharing(resolved, args.id, {
						add,
						...(args.all_members === undefined
							? {}
							: { allMembers: args.all_members }),
					}),
				)
			})
		},
	},
)

export const executionContextShareRemoveCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextShareRemove',
		contextRuns: 'deny',
		orgPermission: 'execution_context:manage_access',
		description:
			'Stop sharing an execution context with one grant holder. Their runs on the machine stop now. Org owners may remove shares too.',
		keywords: ['execution context', 'unshare', 'revoke share'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: z.object({ id: idSchema, grant_id: z.string().min(1) }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('removeShare', () =>
						removeShare(awaited1, args.id, args.grant_id),
					)
				})
			})
		},
	},
)

export const executionContextMachineAccessListCapability =
	defineDomainCapability(domain, {
		name: 'executionContextMachineAccessList',
		contextRuns: 'deny',
		orgPermission: machineAccessSurface,
		description:
			'List the machine access an execution context offers (named commands, local network destinations, host folders) and who each is shared with. The machine defines them; host folders are never shared. The operator, Manage holders and org owners see every grant; anyone else sees only the grants on their own profiles.',
		keywords: ['execution context', 'machine access', 'named command', 'lan'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({ id: idSchema }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					const awaited2 = yield* machineAccessScope(ctx)
					return yield* legacy('listMachineAccess', () =>
						listMachineAccess(awaited1, args.id, awaited2),
					)
				})
			})
		},
	})

export const executionContextMachineAccessGrantCapability =
	defineDomainCapability(domain, {
		name: 'executionContextMachineAccessGrant',
		contextRuns: 'deny',
		orgPermission: machineAccessSurface,
		description:
			'Share one named command or local network destination of your execution context with a person (username or user_id), a team, or everyone in the org (everyone: true). Their runs on the machine can then use it; they also need the context shared with them. Operator only. The unrestricted shell and host folders are never shared. A run acting as a profile also needs the profile granted: pass profile_id to give one of your own profiles a command or destination you can use yourself (every parent profile must hold it first).',
		keywords: ['execution context', 'machine access', 'grant', 'share'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			kind: z.enum(shareableMachineCapabilityKinds),
			name: z.string().min(1).describe('The name the machine gave it.'),
			username: z.string().min(1).optional(),
			user_id: z.string().min(1).optional(),
			team_slug: z.string().min(1).optional(),
			team_id: z.string().min(1).optional(),
			everyone: z.literal(true).optional(),
			profile_id: z
				.string()
				.min(1)
				.optional()
				.describe('One of your own profiles (profileList).'),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const resolved = yield* legacy('caller', () => caller(ctx))
				const chosen = [
					args.everyone,
					args.team_slug ?? args.team_id,
					args.username ?? args.user_id,
					args.profile_id,
				].filter((value) => value !== undefined)
				if (chosen.length !== 1) {
					return yield* Effect.fail(
						new ExecutionContextError({
							status: 400,
							code: 'invalid_request',
							message:
								'Name exactly one of a person (username or user_id), a team (team_slug or team_id), everyone: true, or one of your profiles (profile_id).',
						}),
					)
				}
				const subject = args.profile_id
					? ({ type: 'profile', id: args.profile_id } as const)
					: args.everyone
						? ({ type: 'org', id: resolved.orgId } as const)
						: args.team_slug || args.team_id
							? ({
									type: 'team',
									id: yield* resolveTeamId(ctx.env.APP_DB, resolved.orgId, {
										teamId: args.team_id ?? null,
										teamSlug: args.team_slug ?? null,
									}),
								} as const)
							: ({
									type: 'user',
									id: yield* resolvePersonId(ctx.env.APP_DB, {
										userId: args.user_id ?? null,
										username: args.username ?? null,
									}),
								} as const)
				return yield* Effect.gen(function* () {
					const awaited1 = yield* machineAccessScope(ctx)
					return yield* legacy('grantMachineAccess', () =>
						grantMachineAccess(
							resolved,
							args.id,
							{ kind: args.kind, name: args.name, subject },
							awaited1,
						),
					)
				})
			})
		},
	})

export const executionContextMachineAccessRevokeCapability =
	defineDomainCapability(domain, {
		name: 'executionContextMachineAccessRevoke',
		contextRuns: 'deny',
		orgPermission: machineAccessSurface,
		description:
			'Take back one machine access grant (grant_id from executionContextMachineAccessList). The next use is refused. Operator, Manage holders and org owners; anyone can take back a grant on their own profile.',
		keywords: ['execution context', 'machine access', 'revoke'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: z.object({ id: idSchema, grant_id: z.string().min(1) }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					const awaited2 = yield* machineAccessScope(ctx)
					return yield* legacy('revokeMachineAccess', () =>
						revokeMachineAccess(awaited1, args.id, args.grant_id, awaited2),
					)
				})
			})
		},
	})

export const executionContextMachineAccessPackagesSetCapability =
	defineDomainCapability(domain, {
		name: 'executionContextMachineAccessPackagesSet',
		contextRuns: 'deny',
		orgPermission: 'execution_context:manage_access',
		description:
			'Choose which saved packages may use one named command, local network destination or host folder of your execution context. The unrestricted shell is kind "shell", name "shell"; the whole local network is kind "lan", name "*", which takes a package list only when the machine runs Kody CLI 3.44.0 or newer. Pass the full list of package ids; it replaces the old one. With packages listed, only runs whose loaded packages are all on the list may use the entry, and code that is not a saved package may not. An empty list lifts the limit: your own code and packages your org wrote or adopted pass again. Operator only. This never shares the entry with anyone; it narrows which code uses it.',
		keywords: ['execution context', 'machine access', 'packages', 'allow'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			kind: z.enum(packageLimitedMachineCapabilityKinds),
			name: z.string().min(1).describe('The name the machine gave it.'),
			package_ids: z
				.array(z.string().min(1))
				.max(maxMachineAccessPackages)
				.describe('Saved package ids (packageGet package_id). [] lifts it.'),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('setMachineAccessPackages', () =>
						setMachineAccessPackages(awaited1, args.id, {
							kind: args.kind,
							name: args.name,
							packageIds: args.package_ids,
						}),
					)
				})
			})
		},
	})

export const executionContextShellSuggestionsCapability =
	defineDomainCapability(domain, {
		name: 'executionContextShellSuggestions',
		contextRuns: 'deny',
		orgPermission: 'execution_context:manage_access',
		description:
			'What the unrestricted shell of your execution context was used for, from its audit log (the newest 1000 shell commands of the last 30 days in this org), as a starting point for narrowing it. `packages` are the saved packages whose runs used the shell: pass their ids to executionContextMachineAccessPackagesSet (kind "shell", name "shell") to limit the shell to them. `adHocCommands` counts commands from code that is not a saved package, which a package list refuses. `programs` are the programs those commands started with, most used first, with examples: each is a candidate for a named command defined on the machine with `kody context capability add command`. `needShell` counts the commands that used pipes, chaining, redirects, substitution or globs, which a named command cannot run as written. Operator only. Read only: it changes nothing.',
		keywords: ['execution context', 'shell', 'suggest', 'machine access'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({ id: idSchema }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('suggestShellNarrowing', () =>
						suggestShellNarrowing(awaited1, args.id),
					)
				})
			})
		},
	})

export const executionContextAttachCapability = defineDomainCapability(domain, {
	name: 'executionContextAttach',
	contextRuns: 'deny',
	orgPermission: 'execution_context:manage_access',
	description:
		'Attach your execution context to another org you belong to, so it can be shared there. Operator only.',
	keywords: ['execution context', 'attach', 'org'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({ id: idSchema, org_id: z.string().min(1) }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('attachContext', () =>
					attachContext(awaited1, args.id, args.org_id),
				)
			})
		})
	},
})

export const executionContextDetachCapability = defineDomainCapability(domain, {
	name: 'executionContextDetach',
	contextRuns: 'deny',
	orgPermission: 'execution_context:manage_access',
	description:
		'Detach an execution context from an org: its shares and opt-ins there are removed and runs bound to that org stop.',
	keywords: ['execution context', 'detach', 'org'],
	readOnly: false,
	idempotent: true,
	destructive: true,
	inputSchema: z.object({ id: idSchema, org_id: z.string().min(1) }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('detachContext', () =>
					detachContext(awaited1, args.id, args.org_id),
				)
			})
		})
	},
})

export const executionContextRunListCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextRunList',
		contextRuns: 'allow',
		orgPermission: 'execution_context:read',
		description:
			'Run history of an execution context (who, when, duration, outcome, fallback, ranOn: { kind, id, name } where it ran, matching execute ranOn), never results. Runs that started there and failed, were lost, or were cancelled keep failureReason (a code) and errorSummary (short error text). Managers see every requester in this org; others see their own runs. Kept 30 days.',
		keywords: ['execution context', 'runs', 'history'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			cursor: z.coerce.number().int().optional(),
			limit: z.coerce.number().int().min(1).max(100).optional(),
			requester: z.string().min(1).optional(),
			outcome: z.string().min(1).optional(),
			since: z.coerce.number().int().optional(),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const { id, ...rest } = args
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('listRuns', () => listRuns(awaited1, id, rest))
				})
			})
		},
	},
)

export const executionContextRunCancelCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextRunCancel',
		contextRuns: 'deny',
		orgPermission: 'execution_context:execute',
		description:
			'Cancel a run on an execution context (a machine): a running run is stopped there and a queued one is dropped before it runs. The run ends cancelled with cancelReason "user_cancelled" in executionContextRunList and runGet. Pass the context (ec_ id or name) and the runId from execute or executionContextRunList. You can cancel your own runs; people who manage the context can cancel any run on it. A run that already ended returns cancelled: false with its state, so retrying is safe. Cloud runs cannot be cancelled. Ending the CLI or MCP call does not cancel a context run; use this.',
		keywords: [
			'execution context',
			'cancel run',
			'stop run',
			'kill run',
			'abort',
		],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: z.object({
			id: idSchema,
			run_id: z
				.string()
				.min(1)
				.max(200)
				.describe(
					'The runId to cancel (from execute or executionContextRunList).',
				),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('cancelContextRun', () =>
						cancelContextRun(awaited1, args.id, args.run_id),
					)
				})
			})
		},
	},
)

export const executionContextAuditListCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextAuditList',
		contextRuns: 'allow',
		orgPermission: 'execution_context:read',
		description:
			'Management audit log of an execution context (registration, grant changes, shares, opt-ins, revoke). For the operator, managers and org owners.',
		keywords: ['execution context', 'audit'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			cursor: z.coerce.number().int().optional(),
			limit: z.coerce.number().int().min(1).max(100).optional(),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const { id, ...rest } = args
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('listAudit', () => listAudit(awaited1, id, rest))
				})
			})
		},
	},
)

export const executionChainGetCapability = defineDomainCapability(domain, {
	name: 'executionChainGet',
	contextRuns: 'allow',
	orgPermission: 'execution_context:read',
	description: `Your execution chain in this org: the order Kody tries execution contexts for execute runs that do not name one, up to ${ecpMaxChainContexts} contexts followed by Kody cloud (always last when present). Unusable entries stay listed with unusableReason and are skipped.`,
	keywords: ['execution chain', 'fallback', 'order'],
	readOnly: true,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({}),
	handler(_args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('chainResponse', () => chainResponse(awaited1))
			})
		})
	},
})

export const executionChainSetCapability = defineDomainCapability(domain, {
	name: 'executionChainSet',
	contextRuns: 'deny',
	orgPermission: 'execution_context:execute',
	description:
		'Replace your execution chain. Send every entry in order ({kind:"context",id} or {kind:"cloud"}) and ifMatch set to the updatedAt you read (null for a chain never changed). Kody cloud, when present, must be the last entry (it is always available, so nothing after it would run); anything else is a 400. Leaving out cloud makes the chain strict: runs fail instead of falling back. 409 chain_changed returns the current chain.',
	keywords: ['execution chain', 'fallback', 'order', 'strict'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({
		entries: z.array(chainEntrySchema).max(16),
		strict: z
			.boolean()
			.optional()
			.describe(
				'Informational; strict is derived from whether cloud is listed.',
			),
		ifMatch: z.string().nullable(),
	}),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('setChain', () =>
					setChain(awaited1, {
						entries: args.entries,
						ifMatch: args.ifMatch,
					}),
				)
			})
		})
	},
})

export const executionContextNoticeDismissCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextNoticeDismiss',
		contextRuns: 'deny',
		orgPermission: 'execution_context:execute',
		description:
			'Dismiss your own excess-access notice on an execution context (the machine can do more than you can personally). Pass the fingerprint you saw; it comes back when the machine gains access you lack or its login changes. As the operator, pass the fingerprint `open-shell` to keep the unrestricted shell of a machine as it is; that notice comes back if the shell is turned off and on again or a package list is set and lifted. Misconfiguration notices cannot be dismissed. Only the person the notice is about can dismiss it, signed in as themselves.',
		keywords: ['execution context', 'notice', 'dismiss', 'warning'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			fingerprint: z.string().min(1),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('dismissContextNotice', () =>
						dismissContextNotice(awaited1, args.id, args.fingerprint),
					)
				})
			})
		},
	},
)

export const executionContextSharePreviewCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextSharePreview',
		contextRuns: 'deny',
		orgPermission: 'execution_context:read',
		description:
			"Before sharing an execution context, see what its login (the machine's account or agent profile) can do that a person or each member of a team cannot do personally. Sharing is still allowed; this is the warning to review. Needs Manage on the context.",
		keywords: ['execution context', 'share', 'preview', 'excess access'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			username: z.string().min(1).optional(),
			user_id: z.string().min(1).optional(),
			team_slug: z.string().min(1).optional(),
			team_id: z.string().min(1).optional(),
			all_members: z
				.boolean()
				.optional()
				.describe('Preview sharing with everyone in the org.'),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const resolved = yield* legacy('caller', () => caller(ctx))
				const db = ctx.env.APP_DB
				let userIds: Array<string> = []
				if (args.all_members) {
					const members = yield* outbound(
						'execution-contexts.capabilities.all',
						() =>
							db
								.prepare(
									`SELECT user_id FROM org_memberships WHERE org_id = ? AND deleted_at IS NULL LIMIT 201`,
								)
								.bind(resolved.orgId)
								.all<{ user_id: string }>(),
						{ timeout: Duration.infinity },
					).pipe(Effect.mapError(outboundCause))
					userIds = members.results.map((row) => row.user_id)
				} else if (args.team_slug || args.team_id) {
					const teamId = yield* resolveTeamId(db, resolved.orgId, {
						teamId: args.team_id ?? null,
						teamSlug: args.team_slug ?? null,
					})
					const members = yield* outbound(
						'execution-contexts.capabilities.all',
						() =>
							db
								.prepare(
									`SELECT user_id FROM team_members WHERE team_id = ? AND deleted_at IS NULL`,
								)
								.bind(teamId)
								.all<{ user_id: string }>(),
						{ timeout: Duration.infinity },
					).pipe(Effect.mapError(outboundCause))
					userIds = members.results.map((row) => row.user_id)
				} else if (args.username || args.user_id) {
					userIds = [
						yield* resolvePersonId(db, {
							userId: args.user_id ?? null,
							username: args.username ?? null,
						}),
					]
				}
				return yield* legacy('previewShare', () =>
					previewShare(resolved, args.id, userIds),
				)
			})
		},
	},
)

const daemonContextRuns = 'deny' as const

export const executionContextPauseCapability = defineDomainCapability(domain, {
	name: 'executionContextPause',
	contextRuns: daemonContextRuns,
	orgPermission: 'execution_context:write',
	description:
		'Pause an execution context on the server (the remote "stop"): chains skip it ("was paused"), queued runs on it fail instead of waiting, and host commands are refused, until it is resumed. Holds while the machine is offline and across reboots; the daemon stays connected. Runs in flight finish unless cancel_runs is true. Needs the operator, Manage on it, or org owner/admin (a kill switch: admins can pause but not resume).',
	keywords: ['execution context', 'daemon', 'pause', 'stop', 'kill switch'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({
		id: idSchema,
		reason: z
			.string()
			.max(200)
			.optional()
			.describe('Shown to anyone who sees the context, e.g. "deploy freeze".'),
		cancel_runs: z
			.boolean()
			.optional()
			.describe('Also cancel runs in flight (default: they finish).'),
	}),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('pauseContext', () =>
					pauseContext(awaited1, args.id, {
						reason: args.reason ?? null,
						cancelRuns: args.cancel_runs === true,
					}),
				)
			})
		})
	},
})

export const executionContextResumeCapability = defineDomainCapability(domain, {
	name: 'executionContextResume',
	contextRuns: daemonContextRuns,
	orgPermission: 'execution_context:write',
	description:
		'Resume a paused execution context so routing sends it runs again. Needs the operator or Manage on it.',
	keywords: ['execution context', 'daemon', 'resume', 'unpause', 'start'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({ id: idSchema }),
	handler(args, ctx) {
		return Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const awaited1 = yield* legacy('caller', () => caller(ctx))
				return yield* legacy('resumeContext', () =>
					resumeContext(awaited1, args.id),
				)
			})
		})
	},
})

export const executionContextDaemonStatusCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextDaemonStatus',
		contextRuns: daemonContextRuns,
		orgPermission: 'execution_context:read',
		description:
			'Daemon status for an execution context: online / paused / offline / revoked, who paused it and why, and (for its operator, Manage holders and org owners/admins, when online) a live snapshot from the daemon: version, service manager, auto-update, concurrency, runs in flight and problems.',
		keywords: ['execution context', 'daemon', 'status', 'health', 'version'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({ id: idSchema }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('daemonStatus', () =>
						daemonStatus(awaited1, args.id),
					)
				})
			})
		},
	},
)

export const executionContextDaemonRestartCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextDaemonRestart',
		contextRuns: daemonContextRuns,
		orgPermission: 'execution_context:write',
		description:
			'Restart the daemon on an online execution context: it stops taking runs, lets runs in flight finish, and its service manager starts it again (it reconnects in a few seconds). Refused for a daemon run in a terminal, since nothing would start it again. Needs the operator or Manage on it.',
		keywords: ['execution context', 'daemon', 'restart'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({ id: idSchema }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('daemonRestart', () =>
						daemonRestart(awaited1, args.id),
					)
				})
			})
		},
	},
)

export const executionContextDaemonUpdateCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextDaemonUpdate',
		contextRuns: daemonContextRuns,
		orgPermission: 'execution_context:write',
		description:
			'Check now for a newer kody CLI on an online execution context and move the daemon onto it after runs in flight finish (the same verified path as auto-update). Reports the running and latest versions. Needs the operator or Manage on it.',
		keywords: ['execution context', 'daemon', 'update', 'version', 'upgrade'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({ id: idSchema }),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('daemonUpdate', () =>
						daemonUpdate(awaited1, args.id),
					)
				})
			})
		},
	},
)

export const executionContextDaemonConfigCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextDaemonConfig',
		contextRuns: daemonContextRuns,
		orgPermission: 'execution_context:write',
		description:
			'Change daemon config remotely: max_concurrent caps runs at once (a server limit, works while offline; the daemon uses the lower of it and its local setting) and auto_update turns automatic CLI updates on or off (needs the daemon online). Host folders and turning host commands on stay machine-side. Omit both to read the current values. Needs the operator or Manage on it.',
		keywords: [
			'execution context',
			'daemon',
			'config',
			'concurrency',
			'auto-update',
		],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			max_concurrent: z.number().int().min(1).max(8).optional(),
			auto_update: z.enum(['on', 'off']).optional(),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('daemonConfig', () =>
						daemonConfig(awaited1, args.id, {
							...(args.max_concurrent !== undefined
								? { maxConcurrent: args.max_concurrent }
								: {}),
							...(args.auto_update ? { autoUpdate: args.auto_update } : {}),
						}),
					)
				})
			})
		},
	},
)

export const executionContextDaemonLogsCapability = defineDomainCapability(
	domain,
	{
		name: 'executionContextDaemonLogs',
		contextRuns: daemonContextRuns,
		orgPermission: 'execution_context:command',
		description:
			"Read the last lines (default 100, at most 500) of an online execution context's daemon log. Operator only: the log can include host paths and command output. Every read is recorded in the context audit log.",
		keywords: ['execution context', 'daemon', 'logs', 'log', 'debug'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			id: idSchema,
			lines: z.number().int().min(1).max(500).optional(),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				return yield* Effect.gen(function* () {
					const awaited1 = yield* legacy('caller', () => caller(ctx))
					return yield* legacy('daemonLogs', () =>
						daemonLogs(
							awaited1,
							args.id,
							args.lines ? { lines: args.lines } : {},
						),
					)
				})
			})
		},
	},
)
