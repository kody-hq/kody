import { McpCallerError } from '#worker/errors/caller-error.ts'
import { readSignupOrgSlug } from '#worker/orgs/signup-org-slug.ts'
import { buildIntegrationAccountUrl } from './account-identity.ts'
import { getJoinedIntegrationByName } from './repo.ts'
import type { JoinedIntegration } from './types.ts'
import { normalizeIntegrationUsageMode } from './usage-mode.ts'

export class IntegrationPackageAccessDeniedError extends McpCallerError {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options)
		this.name = 'IntegrationPackageAccessDeniedError'
	}
}

export function buildIntegrationPackageApprovalUrl(input: {
	baseUrl: string
	orgSlug: string
	name: string
	packageId: string
	kodyId?: string | null
}) {
	const url = new URL(
		`/@${input.orgSlug}/-/integrations/approve`,
		input.baseUrl,
	)
	url.searchParams.set('name', input.name)
	url.searchParams.set('package_id', input.packageId)
	if (input.kodyId) {
		url.searchParams.set('package', input.kodyId)
	}
	return url.toString()
}

export function buildIntegrationUsageUrl(input: {
	baseUrl: string
	orgSlug: string
	name: string
}) {
	return buildIntegrationAccountUrl({
		baseUrl: input.baseUrl,
		orgSlug: input.orgSlug,
		integrationName: input.name,
	})
}

export function createIntegrationPackageAccessDeniedMessage(input: {
	integrationName: string
	packageName: string
	approvalUrl: string
}) {
	return `Package "${input.packageName}" is not approved to use integration "${input.integrationName}". Approve it at ${input.approvalUrl}.`
}

export function createIntegrationExecuteAccessDeniedMessage(input: {
	integrationName: string
}) {
	return `Integration "${input.integrationName}" is limited to specific packages and cannot be used from execute. Approve a package from the account integrations page, or switch the integration back to any context.`
}

/**
 * `any` is execute plus every package. `packages` is only the listed ids —
 * execute (no packageId) is denied. Unlike user secrets, self-authored
 * packages do not auto-pass.
 *
 * Returns the connection it checked, null when none has this name.
 */
export async function assertCanUseIntegration(input: {
	env: Pick<Env, 'APP_DB'>
	baseUrl: string
	userId: string
	name: string
	packageId?: string | null
	packageKodyId?: string | null
	orgSlug?: string
}): Promise<JoinedIntegration | null> {
	const joined = await getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	if (!joined) return null
	const usageMode = normalizeIntegrationUsageMode(joined.connection.usageMode)
	if (usageMode === 'any') return joined
	const packageId = input.packageId?.trim() ?? ''
	if (!packageId) {
		throw new IntegrationPackageAccessDeniedError(
			createIntegrationExecuteAccessDeniedMessage({
				integrationName: joined.connection.name,
			}),
		)
	}
	if (joined.connection.allowedPackageIds.includes(packageId)) return joined
	const approvalUrl = buildIntegrationPackageApprovalUrl({
		baseUrl: input.baseUrl,
		orgSlug:
			input.orgSlug ??
			(await readSignupOrgSlug(input.env.APP_DB, input.userId)),
		name: joined.connection.name,
		packageId,
		kodyId: input.packageKodyId,
	})
	throw new IntegrationPackageAccessDeniedError(
		createIntegrationPackageAccessDeniedMessage({
			integrationName: joined.connection.name,
			packageName: input.packageKodyId?.trim() || packageId,
			approvalUrl,
		}),
	)
}
