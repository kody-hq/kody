import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { parseStripePlanName, type PlanName } from '#universal/plans.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export {
	readOfficialDiscordGuildMembership,
	readOfficialDiscordMembershipForUser,
	type DiscordGuildMembershipResult,
	type DiscordGuildMembershipSkipReason,
} from './guild-membership.ts'

export const DISCORD_MEMBER_ROLE_REQUEST_TIMEOUT_MS = 8_000

export const discordPlanRoles = ['standard', 'pro'] as const

export type DiscordPlanRole = (typeof discordPlanRoles)[number]

export type DiscordGuildRoleEnv = {
	DISCORD_BOT_TOKEN?: string | undefined
	DISCORD_GUILD_ID?: string | undefined
	DISCORD_MEMBER_ROLE_ID?: string | undefined
	DISCORD_STANDARD_ROLE_ID?: string | undefined
	DISCORD_PRO_ROLE_ID?: string | undefined
}

export type DiscordMemberRoleEnv = DiscordGuildRoleEnv

export type DiscordMemberRoleSkipReason = 'not-configured' | 'invalid-user-id'

export type DiscordGuildJoinSkipReason =
	| 'not-configured'
	| 'invalid-user-id'
	| 'missing-access-token'

export type DiscordGuildJoinResult =
	| { status: 'skipped'; reason: DiscordGuildJoinSkipReason }
	| { status: 'joined' }
	| { status: 'already-member' }
	| { status: 'forbidden' }
	| { status: 'error'; message: string }

export type DiscordMemberRoleSyncResult =
	| { status: 'skipped'; reason: DiscordMemberRoleSkipReason }
	| { status: 'assigned' }
	| { status: 'removed' }
	| { status: 'not-in-guild' }
	| { status: 'forbidden' }
	| { status: 'error'; message: string }

export type DiscordGuildRoleSyncSummary = {
	member: DiscordMemberRoleSyncResult
	plan: DiscordMemberRoleSyncResult
}

const discordApiBaseUrl = 'https://discord.com/api/v10'
const discordSnowflakePattern = /^\d{5,20}$/

function readTrimmedEnv(
	env: DiscordGuildRoleEnv,
	key: keyof DiscordGuildRoleEnv,
) {
	const trimmed = env[key]?.trim()
	return trimmed && trimmed.length > 0 ? trimmed : null
}

function readRoleId(env: DiscordGuildRoleEnv, key: keyof DiscordGuildRoleEnv) {
	const value = readTrimmedEnv(env, key)
	if (!value || !isDiscordSnowflake(value)) return null
	return value
}

export function isDiscordSnowflake(value: string) {
	return discordSnowflakePattern.test(value)
}

export function getDiscordGuildBotConfig(env: DiscordGuildRoleEnv) {
	const botToken = readTrimmedEnv(env, 'DISCORD_BOT_TOKEN')
	const guildId = readTrimmedEnv(env, 'DISCORD_GUILD_ID')
	if (!botToken || !guildId || !isDiscordSnowflake(guildId)) return null
	return {
		botToken,
		guildId,
		memberRoleId: readRoleId(env, 'DISCORD_MEMBER_ROLE_ID'),
		standardRoleId: readRoleId(env, 'DISCORD_STANDARD_ROLE_ID'),
		proRoleId: readRoleId(env, 'DISCORD_PRO_ROLE_ID'),
	}
}

export function getDiscordMemberRoleConfig(env: DiscordMemberRoleEnv) {
	const config = getDiscordGuildBotConfig(env)
	if (!config?.memberRoleId) return null
	return {
		botToken: config.botToken,
		guildId: config.guildId,
		roleId: config.memberRoleId,
	}
}

export function isDiscordMemberRoleSyncConfigured(env: DiscordMemberRoleEnv) {
	return getDiscordMemberRoleConfig(env) !== null
}

export function isDiscordPlanRoleSyncConfigured(env: DiscordGuildRoleEnv) {
	const config = getDiscordGuildBotConfig(env)
	return config?.standardRoleId != null || config?.proRoleId != null
}

export function isDiscordGuildRoleSyncConfigured(env: DiscordGuildRoleEnv) {
	return (
		isDiscordMemberRoleSyncConfigured(env) ||
		isDiscordPlanRoleSyncConfigured(env)
	)
}

function planRoleId(
	config: NonNullable<ReturnType<typeof getDiscordGuildBotConfig>>,
	plan: DiscordPlanRole,
) {
	switch (plan) {
		case 'standard':
			return config.standardRoleId
		case 'pro':
			return config.proRoleId
		default: {
			const exhaustive: never = plan
			throw new Error(`Unknown Discord plan role: ${String(exhaustive)}`)
		}
	}
}

function desiredDiscordPlanRole(
	stripePlan: PlanName | null | undefined,
): DiscordPlanRole | null {
	return stripePlan === 'standard' || stripePlan === 'pro' ? stripePlan : null
}

function memberRoleUrl(guildId: string, discordUserId: string, roleId: string) {
	return `${discordApiBaseUrl}/guilds/${guildId}/members/${discordUserId}/roles/${roleId}`
}

function guildMemberUrl(guildId: string, discordUserId: string) {
	return `${discordApiBaseUrl}/guilds/${guildId}/members/${discordUserId}`
}

/**
 * Add the Discord user to the official guild with the operator bot plus the
 * ephemeral `guilds.join` access token from social login. The token is never
 * stored. Failures are logged and never thrown.
 */
export const maybeJoinOfficialDiscordGuild = Effect.fn(
	'discord.guild-role.maybeJoinOfficialDiscordGuild',
)(function* (input: {
	env: DiscordGuildRoleEnv
	discordUserId: string
	accessToken: string | null | undefined
	timeoutMs?: number
}) {
	const accessToken = input.accessToken?.trim()
	if (!accessToken) {
		return {
			status: 'skipped',
			reason: 'missing-access-token',
		} satisfies DiscordGuildJoinResult
	}
	if (!isDiscordSnowflake(input.discordUserId)) {
		return {
			status: 'skipped',
			reason: 'invalid-user-id',
		} satisfies DiscordGuildJoinResult
	}
	const config = getDiscordGuildBotConfig(input.env)
	if (!config) {
		return {
			status: 'skipped',
			reason: 'not-configured',
		} satisfies DiscordGuildJoinResult
	}

	const timeoutMs = input.timeoutMs ?? DISCORD_MEMBER_ROLE_REQUEST_TIMEOUT_MS
	return yield* Effect.gen(function* () {
		const response = yield* outbound(
			'discord.guild-role.maybeJoinOfficialDiscordGuild.fetch',
			(signal) =>
				fetch(guildMemberUrl(config.guildId, input.discordUserId), {
					method: 'PUT',
					headers: {
						Authorization: `Bot ${config.botToken}`,
						'Content-Type': 'application/json',
						'User-Agent': 'kody',
					},
					body: JSON.stringify({ access_token: accessToken }),
					signal,
				}),
			{ timeout: timeoutMs },
		)
		if (response.status === 201) {
			return { status: 'joined' } satisfies DiscordGuildJoinResult
		}
		if (response.ok || response.status === 204) {
			return { status: 'already-member' } satisfies DiscordGuildJoinResult
		}
		if (response.status === 403) {
			console.warn(
				'Failed to join official Kody Discord: bot is forbidden (needs Create Instant Invite).',
			)
			return { status: 'forbidden' } satisfies DiscordGuildJoinResult
		}
		const message = `Discord guild join failed (${response.status}).`
		console.warn(message)
		return { status: 'error', message } satisfies DiscordGuildJoinResult
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				const message = error instanceof Error ? error.message : String(error)
				console.warn('Failed to join official Kody Discord:', message)
				return { status: 'error', message } satisfies DiscordGuildJoinResult
			}),
		),
	)
})

function rollupDiscordRoleResults(
	results: Array<DiscordMemberRoleSyncResult>,
): DiscordMemberRoleSyncResult {
	if (results.length === 0) {
		return { status: 'skipped', reason: 'not-configured' }
	}
	const error = results.find((result) => result.status === 'error')
	if (error) return error
	if (results.some((result) => result.status === 'forbidden')) {
		return { status: 'forbidden' }
	}
	if (
		results.some(
			(result) => result.status === 'assigned' || result.status === 'removed',
		)
	) {
		return { status: 'assigned' }
	}
	if (results.some((result) => result.status === 'not-in-guild')) {
		return { status: 'not-in-guild' }
	}
	const skipped = results.find((result) => result.status === 'skipped')
	return skipped ?? { status: 'skipped', reason: 'not-configured' }
}

const callDiscordMemberRoleApi = Effect.fn(
	'discord.guild-role.callDiscordMemberRoleApi',
)(function* (input: {
	env: DiscordGuildRoleEnv
	discordUserId: string
	roleId: string
	method: 'PUT' | 'DELETE'
	timeoutMs?: number
}) {
	if (!isDiscordSnowflake(input.discordUserId)) {
		return {
			status: 'skipped',
			reason: 'invalid-user-id',
		} satisfies DiscordMemberRoleSyncResult
	}
	const config = getDiscordGuildBotConfig(input.env)
	if (!config || !isDiscordSnowflake(input.roleId)) {
		return {
			status: 'skipped',
			reason: 'not-configured',
		} satisfies DiscordMemberRoleSyncResult
	}

	const timeoutMs = input.timeoutMs ?? DISCORD_MEMBER_ROLE_REQUEST_TIMEOUT_MS
	return yield* Effect.gen(function* () {
		const response = yield* outbound(
			'discord.guild-role.callDiscordMemberRoleApi.fetch',
			(signal) =>
				fetch(
					memberRoleUrl(config.guildId, input.discordUserId, input.roleId),
					{
						method: input.method,
						headers: {
							Authorization: `Bot ${config.botToken}`,
							'User-Agent': 'kody',
						},
						signal,
					},
				),
			{ timeout: timeoutMs },
		)
		if (response.ok || response.status === 204) {
			return {
				status: input.method === 'PUT' ? 'assigned' : 'removed',
			} satisfies DiscordMemberRoleSyncResult
		}
		if (response.status === 404) {
			return { status: 'not-in-guild' } satisfies DiscordMemberRoleSyncResult
		}
		if (response.status === 403) {
			return { status: 'forbidden' } satisfies DiscordMemberRoleSyncResult
		}
		return {
			status: 'error',
			message: `Discord member-role ${input.method} failed (${response.status}).`,
		} satisfies DiscordMemberRoleSyncResult
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				const message = error instanceof Error ? error.message : String(error)
				return {
					status: 'error',
					message,
				} satisfies DiscordMemberRoleSyncResult
			}),
		),
	)
})

export const assignDiscordMemberRole = Effect.fn(
	'discord.guild-role.assignDiscordMemberRole',
)(function* (input: {
	env: DiscordMemberRoleEnv
	discordUserId: string
	timeoutMs?: number
}) {
	const config = getDiscordMemberRoleConfig(input.env)
	if (!config) {
		return {
			status: 'skipped',
			reason: 'not-configured',
		} satisfies DiscordMemberRoleSyncResult
	}
	return yield* callDiscordMemberRoleApi({
		...input,
		roleId: config.roleId,
		method: 'PUT',
	})
})

export const removeDiscordMemberRole = Effect.fn(
	'discord.guild-role.removeDiscordMemberRole',
)(function* (input: {
	env: DiscordMemberRoleEnv
	discordUserId: string
	timeoutMs?: number
}) {
	const config = getDiscordMemberRoleConfig(input.env)
	if (!config) {
		return {
			status: 'skipped',
			reason: 'not-configured',
		} satisfies DiscordMemberRoleSyncResult
	}
	return yield* callDiscordMemberRoleApi({
		...input,
		roleId: config.roleId,
		method: 'DELETE',
	})
})

export const syncDiscordPlanRoles = Effect.fn(
	'discord.guild-role.syncDiscordPlanRoles',
)(function* (input: {
	env: DiscordGuildRoleEnv
	discordUserId: string
	stripePlan: PlanName | null | undefined
	timeoutMs?: number
}) {
	const config = getDiscordGuildBotConfig(input.env)
	if (!config || !isDiscordPlanRoleSyncConfigured(input.env)) {
		return {
			status: 'skipped',
			reason: 'not-configured',
		} satisfies DiscordMemberRoleSyncResult
	}
	const desired = desiredDiscordPlanRole(input.stripePlan)
	const results = yield* Effect.forEach(
		discordPlanRoles,
		(plan) => {
			const roleId = planRoleId(config, plan)
			if (!roleId) {
				return Effect.succeed({
					status: 'skipped' as const,
					reason: 'not-configured' as const,
				})
			}
			return callDiscordMemberRoleApi({
				env: input.env,
				discordUserId: input.discordUserId,
				roleId,
				method: desired === plan ? 'PUT' : 'DELETE',
				timeoutMs: input.timeoutMs,
			})
		},
		{ concurrency: 'unbounded' },
	)
	return rollupDiscordRoleResults(results)
})

function warnDiscordRoleFailure(
	action: 'assign' | 'remove' | 'sync',
	label: string,
	result: DiscordMemberRoleSyncResult,
) {
	if (result.status === 'error') {
		console.warn(`Failed to ${action} ${label}:`, result.message)
	} else if (result.status === 'forbidden') {
		console.warn(
			`Failed to ${action} ${label}: bot lacks permission or role hierarchy.`,
		)
	}
}

/**
 * Assign the Kody Discord member role after a Discord identity is linked or
 * used to sign in. Failures are logged and never thrown.
 */
export const maybeAssignDiscordMemberRole = Effect.fn(
	'discord.guild-role.maybeAssignDiscordMemberRole',
)(function* (input: { env: DiscordMemberRoleEnv; discordUserId: string }) {
	const result = yield* assignDiscordMemberRole(input)
	warnDiscordRoleFailure('assign', 'Kody Discord member role', result)
	return result
})

/**
 * Remove the Kody Discord member role after Discord is disconnected or the
 * account is deleted. Failures are logged and never thrown.
 */
export const maybeRemoveDiscordMemberRole = Effect.fn(
	'discord.guild-role.maybeRemoveDiscordMemberRole',
)(function* (input: { env: DiscordMemberRoleEnv; discordUserId: string }) {
	const result = yield* removeDiscordMemberRole(input)
	warnDiscordRoleFailure('remove', 'Kody Discord member role', result)
	return result
})

export const maybeSyncDiscordPlanRoles = Effect.fn(
	'discord.guild-role.maybeSyncDiscordPlanRoles',
)(function* (input: {
	env: DiscordGuildRoleEnv
	discordUserId: string
	stripePlan: PlanName | null | undefined
}) {
	const result = yield* syncDiscordPlanRoles(input)
	warnDiscordRoleFailure('sync', 'Kody Discord plan roles', result)
	return result
})

export const maybeSyncDiscordGuildRoles = Effect.fn(
	'discord.guild-role.maybeSyncDiscordGuildRoles',
)(function* (input: {
	env: DiscordGuildRoleEnv
	discordUserId: string
	stripePlan: PlanName | null | undefined
}) {
	const [member, plan] = yield* Effect.all(
		[maybeAssignDiscordMemberRole(input), maybeSyncDiscordPlanRoles(input)],
		{ concurrency: 'unbounded' },
	)
	return { member, plan } satisfies DiscordGuildRoleSyncSummary
})

export const maybeRemoveDiscordGuildRoles = Effect.fn(
	'discord.guild-role.maybeRemoveDiscordGuildRoles',
)(function* (input: { env: DiscordGuildRoleEnv; discordUserId: string }) {
	const [member, plan] = yield* Effect.all(
		[
			maybeRemoveDiscordMemberRole(input),
			maybeSyncDiscordPlanRoles({
				...input,
				stripePlan: null,
			}),
		],
		{ concurrency: 'unbounded' },
	)
	return { member, plan } satisfies DiscordGuildRoleSyncSummary
})

export function summarizeDiscordGuildRoleSync(
	summary: DiscordGuildRoleSyncSummary,
): DiscordMemberRoleSyncResult {
	return rollupDiscordRoleResults([summary.member, summary.plan])
}

const readDiscordConnectionUserId = Effect.fn(
	'discord.guild-role.readDiscordConnectionUserId',
)(function* (db: D1Database, userId: number) {
	const row = yield* d1(
		'discord.guild-role.readDiscordConnectionUserId.first',
		() =>
			db
				.prepare(
					`SELECT provider_id FROM oauth_connections
			 WHERE user_id = ? AND provider_name = 'discord'`,
				)
				.bind(userId)
				.first<{ provider_id: string }>(),
	)
	const providerId = row?.provider_id?.trim()
	return providerId && providerId.length > 0 ? providerId : null
})

const readUserStripePlan = Effect.fn('discord.guild-role.readUserStripePlan')(
	function* (db: D1Database, userId: number) {
		const row = yield* d1('discord.guild-role.readUserStripePlan.first', () =>
			db
				.prepare(
					`SELECT o.stripe_plan
			 FROM users u
			 INNER JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)
			 WHERE u.id = ?${andLiveDeletedAtSql('u')}${andLiveDeletedAtSql('o')}`,
				)
				.bind(userId)
				.first<{ stripe_plan: string | null }>(),
		)
		return parseStripePlanName(row?.stripe_plan)
	},
)

/**
 * Look up the user's Discord snowflake (and Stripe plan, when omitted) and
 * sync member + Standard/Pro roles. Failures are logged and never thrown.
 */
export const maybeSyncDiscordGuildRolesForUser = Effect.fn(
	'discord.guild-role.maybeSyncDiscordGuildRolesForUser',
)(function* (input: {
	env: DiscordGuildRoleEnv & { APP_DB: D1Database }
	userId: number
	discordUserId?: string
	stripePlan?: PlanName | null
}) {
	if (!isDiscordGuildRoleSyncConfigured(input.env)) {
		return { status: 'skipped', reason: 'not-configured' } satisfies
			| DiscordGuildRoleSyncSummary
			| {
					status: 'skipped'
					reason: 'not-configured' | 'no-discord-connection'
			  }
	}
	return yield* Effect.gen(function* () {
		const discordUserId =
			input.discordUserId ??
			(yield* readDiscordConnectionUserId(input.env.APP_DB, input.userId))
		if (!discordUserId) {
			return { status: 'skipped', reason: 'no-discord-connection' } satisfies
				| DiscordGuildRoleSyncSummary
				| {
						status: 'skipped'
						reason: 'not-configured' | 'no-discord-connection'
				  }
		}
		const stripePlan =
			input.stripePlan !== undefined
				? input.stripePlan
				: yield* readUserStripePlan(input.env.APP_DB, input.userId)
		return yield* maybeSyncDiscordGuildRoles({
			env: input.env,
			discordUserId,
			stripePlan,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				const message = error instanceof Error ? error.message : String(error)
				console.warn('Failed to sync Kody Discord guild roles:', message)
				const result = { status: 'error' as const, message }
				return { member: result, plan: result } satisfies
					| DiscordGuildRoleSyncSummary
					| {
							status: 'skipped'
							reason: 'not-configured' | 'no-discord-connection'
					  }
			}),
		),
	)
})
