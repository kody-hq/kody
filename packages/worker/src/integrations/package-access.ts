import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { readSignupOrgSlug } from '#worker/orgs/signup-org-slug.ts'
import { buildIntegrationAccountUrl } from './account-identity.ts'
import { getJoinedIntegrationByName } from './repo.ts'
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
 */
export const assertCanUseIntegration = Effect.fn(
	'integrations.package-access.assertCanUseIntegration',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	baseUrl: string
	userId: string
	name: string
	packageId?: string | null
	packageKodyId?: string | null
	orgSlug?: string
}) {
	const joined = yield* getJoinedIntegrationByName({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	if (!joined) return
	const usageMode = normalizeIntegrationUsageMode(joined.connection.usageMode)
	if (usageMode === 'any') return
	const packageId = input.packageId?.trim() ?? ''
	if (!packageId) {
		return yield* Effect.fail(
			new IntegrationPackageAccessDeniedError(
				createIntegrationExecuteAccessDeniedMessage({
					integrationName: joined.connection.name,
				}),
			),
		)
	}
	if (joined.connection.allowedPackageIds.includes(packageId)) return
	const orgSlug =
		input.orgSlug ??
		(yield* legacy('orgs.readSignupOrgSlug', () =>
			readSignupOrgSlug(input.env.APP_DB, input.userId),
		))
	const approvalUrl = buildIntegrationPackageApprovalUrl({
		baseUrl: input.baseUrl,
		orgSlug,
		name: joined.connection.name,
		packageId,
		kodyId: input.packageKodyId,
	})
	return yield* Effect.fail(
		new IntegrationPackageAccessDeniedError(
			createIntegrationPackageAccessDeniedMessage({
				integrationName: joined.connection.name,
				packageName: input.packageKodyId?.trim() || packageId,
				approvalUrl,
			}),
		),
	)
})
