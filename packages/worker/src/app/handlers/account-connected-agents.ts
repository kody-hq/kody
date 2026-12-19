import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	deleteMcpEventSubscriptionsForOauthClient,
	deleteLegacyTeamMcpEventSubscriptionsForOauthClient,
	deleteMcpEventSubscriptionsForOauthGrant,
} from '#mcp/events/subscriptions-repo.ts'
import type { AccountConnectedAgentsLoaderData } from '#universal/loader-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import {
	getApiTokenRecord,
	listApiTokens,
	revokeApiToken,
} from '#worker/api-tokens/service.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	loadInboundMcpConnectionState,
	revokeConnectedMcpAgent,
} from '#worker/connected-mcp-agents.ts'
import type {
	OAuthGrantHelpers,
	OAuthGrantListHelpers,
} from '#worker/oauth-grants.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { buildMcpServerUrl } from '#worker/onboarding-prompts.ts'
import {
	brandPersonKeyedOwner,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'

type ConnectedAgentsUser = {
	mcpUser: { userId: PersonId; personalOrgId?: OwnerId | null }
	emailVerified: boolean
	request: RequestContext
}

/** `created_via` of tokens minted by the auth.md agent claim (`POST /agent/claim`). */
const agentRegistrationCreatedVia = 'agent-registration'

/**
 * Inbound agents are OAuth grants held by the signed-in person. The page org
 * (`request.org.id`) picks which of them to show: the ones approved for that
 * org. The second-agent gift stays on the signup org.
 */
function connectedAgentsScope(user: ConnectedAgentsUser) {
	// Grants are person-keyed (legacy OwnerId brand of the person id).
	// Permanent: legacy equal-id orgs stay keyed at their stable user id indefinitely (ADR 0063).
	const personId = brandPersonKeyedOwner(user.mcpUser.userId)
	const personalOrgOwnerId = personalOrgIdForPerson(user.mcpUser)
	const orgId = user.request.org.id
	return {
		personId,
		orgId,
		personalOrgOwnerId,
		personalOrg: orgId === personalOrgOwnerId,
	}
}

export async function loadAccountConnectedAgentsData(input: {
	env: Env
	requestUrl: string | URL
	user: ConnectedAgentsUser
	instructionsOnly?: boolean
}): Promise<AccountConnectedAgentsLoaderData> {
	const { personId, orgId } = connectedAgentsScope(input.user)
	const [agents, agentTokens] = input.instructionsOnly
		? [[], []]
		: await Promise.all([
				loadInboundMcpConnectionState(
					await resolveOAuthHelpers<OAuthGrantListHelpers>(input.env),
					personId,
					{
						env: input.env,
						orgId,
						profileDb: input.env.APP_DB,
						orgSlug: input.user.request.org.slug,
					},
				).then((state) => state.agents),
				loadAgentApiTokens(input.env, input.user.mcpUser.userId, orgId),
			])

	return {
		ok: true,
		agents,
		agentTokens,
		mcpServerUrl: input.user.emailVerified
			? buildMcpServerUrl({ env: input.env, requestUrl: input.requestUrl })
			: '',
	}
}

/**
 * auth.md agent claims mint a user-owned API token instead of an OAuth grant,
 * so they are listed here beside the grants: the consent page sends people to
 * this page to revoke them.
 */
async function loadAgentApiTokens(
	env: Env,
	userId: PersonId,
	orgId: OwnerId,
): Promise<AccountConnectedAgentsLoaderData['agentTokens']> {
	const tokens = await listApiTokens({ db: env.APP_DB, userId })
	return tokens
		.filter(
			(token) =>
				token.created_via === agentRegistrationCreatedVia &&
				token.org_id === orgId,
		)
		.map((token) => ({
			id: token.id,
			name: token.name,
			createdAt: token.created_at,
			lastUsedAt: token.last_used_at,
			expiresAt: token.expires_at,
		}))
}

type AgentMutationContext = {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
export async function revokeAccountConnectedAgent({
	request,
	env,
	user,
	clientId,
}: AgentMutationContext & { clientId: string }) {
	const helpers = await resolveOAuthHelpers<OAuthGrantHelpers>(env)
	if (!helpers) {
		return operationResult(
			{ ok: false, error: 'Connected agent listing is unavailable.' },
			503,
		)
	}

	const { personId, orgId, personalOrg } = connectedAgentsScope(user)
	const revoked = await revokeConnectedMcpAgent({
		helpers,
		userId: personId,
		clientId: clientId,
		orgId,
		orgSlug: user.request.org.slug,
		env,
	})
	if ('error' in revoked) {
		return operationResult(
			{ ok: false, error: 'Connected agent not found.' },
			404,
		)
	}
	if (!revoked.clientRemains) {
		await deleteMcpEventSubscriptionsForOauthClient({
			db: env.APP_DB,
			oauthClientId: clientId,
			userId: personId,
		})
	} else {
		for (const grantId of revoked.revokedGrantIds) {
			await deleteMcpEventSubscriptionsForOauthGrant({
				db: env.APP_DB,
				oauthClientId: clientId,
				userId: personId,
				grantId,
			})
		}
		if (!personalOrg && revoked.revokedSingleWorkspace) {
			await deleteLegacyTeamMcpEventSubscriptionsForOauthClient({
				db: env.APP_DB,
				oauthClientId: clientId,
				userId: personId,
				orgId,
			})
		}
	}
	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'oauth',
		action: 'mcp_inbound_grant_revoke',
		result: 'success',
		email: user.email,
		ip: getRequestIp(request) ?? undefined,
		path: new URL(request.url).pathname,
		clientId: clientId,
	})
	return operationResult({ ok: true as const })
}

export async function revokeAccountAgentApiToken({
	request,
	env,
	user,
	tokenId,
}: AgentMutationContext & { tokenId: string }) {
	const { orgId } = connectedAgentsScope(user)
	const userId = user.mcpUser.userId
	const record = await getApiTokenRecord({ db: env.APP_DB, userId, tokenId })
	const revoked =
		record?.created_via === agentRegistrationCreatedVia &&
		record.org_id === orgId &&
		(await revokeApiToken({
			db: env.APP_DB,
			userId,
			tokenId,
			audit: optionalOrgAuditWriter(env, user.request) ?? undefined,
		}))
	if (!revoked) {
		return operationResult(
			{ ok: false, error: 'Agent API token not found.' },
			404,
		)
	}

	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'oauth',
		action: 'agent_registration_token_revoke',
		result: 'success',
		email: user.email,
		ip: getRequestIp(request) ?? undefined,
		path: new URL(request.url).pathname,
	})
	return operationResult({ ok: true as const })
}
