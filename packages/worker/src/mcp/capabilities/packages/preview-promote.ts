import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireInteractiveMcpCaller } from '#mcp/capabilities/meta/require-interactive-caller.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import {
	promotePackagePreview,
	previewPromoteSchema,
	previewPromotionResultSchema,
} from '#worker/package-previews/promote.ts'

export const packagePreviewPromoteCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewPromote',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'Promote an exact hosted preview revision to main and production, or finish publishing the same candidate on retry.',
		keywords: ['preview', 'promote', 'publish'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: previewPromoteSchema,
		outputSchema: previewPromotionResultSchema,
		async handler(args, { env, callerContext }) {
			requireInteractiveMcpCaller(
				callerContext,
				'Preview promotion requires an interactive caller.',
			)
			const person = callerContext.user
			if (!person)
				throw new McpCallerError(
					'Preview promotion requires a signed-in person.',
				)
			return await withAccountWriteLease({
				db: env.APP_DB,
				env,
				stableUserId: personalOrgIdForPerson(person),
				holder: 'mcp:packagePreviewPromote',
				async write() {
					try {
						return await promotePackagePreview(
							{ env, request: callerContext.request ?? null },
							args,
						)
					} catch (error) {
						if (error instanceof ApiError)
							throw new McpCallerError(error.message)
						throw error
					}
				},
			})
		},
	},
)
