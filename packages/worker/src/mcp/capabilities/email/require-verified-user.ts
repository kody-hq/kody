import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	emailVerificationRequiredMessage,
	isAccountEmailVerified,
} from '#worker/identity/email-verification-state.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'

/**
 * Defense-in-depth for the email domain: even though `/mcp` already rejects
 * unverified accounts centrally, every email capability re-checks
 * `users.email_verified_at` so email access stays gated on paths that do not
 * go through `handleMcpRequest` (execute runtime, jobs, future callers).
 */
export async function requireVerifiedEmailAccountUser(ctx: CapabilityContext) {
	const user = await resolveActingEmailUser(ctx)
	const verified = await isAccountEmailVerified({
		db: ctx.env.APP_DB,
		email: user.email,
		stableUserId: user.userId,
	})
	if (!verified) {
		throw new McpCallerError(emailVerificationRequiredMessage, {
			code: 'email_verification_required',
		})
	}
	return user
}

/**
 * The person an email call acts as. A team-org background run (schedule,
 * webhook, subscription, inbound email, run-now) carries the org's identity as
 * the MCP user and its enabler or run-now clicker as `request.actor`. Mail acts
 * for that person, exactly as the same call made interactively in the org.
 */
async function resolveActingEmailUser(
	ctx: CapabilityContext,
): Promise<McpUserContext> {
	const user = requireMcpUser(ctx.callerContext)
	const actor = ctx.callerContext.request?.actor
	if (
		ctx.callerContext.executionOrigin !== 'background' ||
		!actor ||
		String(actor.userId) === String(user.userId)
	) {
		return user
	}
	return await resolveBackgroundMcpUser(ctx.env.APP_DB, actor.userId)
}

/** Mailbox / outbound owner: bound request org, else stamped personal org. */
export function emailOwnerOrgId(
	ctx: CapabilityContext,
	user: McpUserContext,
): OwnerId {
	return ctx.callerContext.request?.org.id ?? personalOrgIdForPerson(user)
}
