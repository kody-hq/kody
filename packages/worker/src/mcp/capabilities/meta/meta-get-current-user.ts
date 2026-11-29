import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emptyCapabilityInputSchema,
	type CapabilityContext,
} from '#mcp/capabilities/types.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { resolveDisplayName } from '#worker/identity/username.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { loadRunningProfile } from '#worker/profiles/running-profile.ts'
import { getMcpUserPackageScope } from '#worker/package-registry/user-scope.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { requireMcpRequest, requireMcpUser } from './require-user.ts'

const outputSchema = z.object({
	user_id: z.string(),
	username: z.string(),
	email: z.union([
		z.email(),
		z
			.literal('')
			.describe('Empty when the caller is a team org, not a person.'),
	]),
	display_name: z.string(),
	org: z.object({
		slug: z
			.string()
			.describe(
				'Workspace this request acts in (package scope and package-app subdomain). Not the compute venue.',
			),
		personal: z
			.boolean()
			.describe(
				'True when this workspace is the caller’s personal workspace. Local execute is a compute venue and does not imply personal.',
			),
		kind: z
			.enum(['personal', 'team'])
			.describe('personal or team workspace kind for this request.'),
	}),
	profile: z
		.object({
			id: z.string(),
			name: z.string(),
			ancestors: z.array(z.object({ id: z.string(), name: z.string() })),
		})
		.nullable()
		.describe(
			'The profile this request runs as (ancestors root first), or null for the person themselves. Informational only; grants enforce access.',
		),
})

/**
 * Member inbound email and inherited runs execute as the org identity on a
 * person's behalf. Report that person only while they hold a role in the
 * request's org, so their account email never surfaces in an org they do not
 * belong to. A suspended or removed account falls back to the runtime identity
 * instead of failing the read.
 */
const loadActingMember: (
	db: D1Database,
	request: RequestContext,
	runtimeUser: McpUserContext,
) => Effect.Effect<McpUserContext | null, unknown> = Effect.fn(
	'meta.meta-get-current-user.loadActingMember',
)(function* (
	db: D1Database,
	request: RequestContext,
	runtimeUser: McpUserContext,
) {
	const actor = request.actor
	if (!actor || actor.userId === runtimeUser.userId || !request.membership) {
		return null
	}
	const row = yield* outbound(
		'meta.meta-get-current-user.first',
		() =>
			db
				.prepare(
					`SELECT email, username, display_name
			 FROM users
			 WHERE stable_user_id = ?
			   AND suspended_at IS NULL
			   AND deleting_at IS NULL${andLiveDeletedAtSql()}
			 LIMIT 1`,
				)
				.bind(actor.userId)
				.first<{
					email: string
					username: string
					display_name: string | null
				}>(),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null
	return {
		...runtimeUser,
		userId: actor.userId,
		email: row.email,
		displayName: row.display_name?.trim() || resolveDisplayName(row),
	}
})

export const metaGetCurrentUserCapability = defineDomainCapability(
	capabilityDomainNames.meta,
	{
		name: 'metaGetCurrentUser',
		contextRuns: 'allow',
		orgPermission: 'none',
		description:
			'Get harmless identity fields for the signed-in MCP user: id, username, email, display name, and the workspace (org slug + personal/team kind) this request acts in. Email is empty when the caller is a team org rather than a person. The workspace owns resources and is what runs act as; it is not the compute venue (local vs cloud). Use email and display_name as git user.email / user.name on Kody remotes when a git-remote result is not already in hand.',
		keywords: [
			'user',
			'current user',
			'profile',
			'identity',
			'account',
			'email',
			'name',
			'workspace',
			'org',
			'personal',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: emptyCapabilityInputSchema,
		outputSchema,
		handler(_args, ctx: CapabilityContext) {
			return Effect.gen(function* () {
				const runtimeUser = requireMcpUser(ctx.callerContext)
				const request = requireMcpRequest(ctx.callerContext)
				const user =
					(yield* loadActingMember(ctx.env.APP_DB, request, runtimeUser)) ??
					runtimeUser
				const username =
					request.actor?.username ??
					(yield* legacy('getMcpUserPackageScope', () =>
						getMcpUserPackageScope(ctx.env.APP_DB, user),
					))
				const personal = yield* legacy('isPersonalOrg', () =>
					isPersonalOrg(ctx.env.APP_DB, request.org.id),
				)
				return {
					user_id: user.userId,
					username,
					email: user.email,
					display_name: user.displayName,
					org: {
						slug: request.org.slug ?? username,
						personal,
						kind: personal ? ('personal' as const) : ('team' as const),
					},
					profile: yield* legacy('loadRunningProfile', () =>
						loadRunningProfile(ctx.env.APP_DB, request),
					),
				}
			})
		},
	},
)
