import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireInteractiveMcpCaller } from '#mcp/capabilities/meta/require-interactive-caller.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	managePackagePreviewShare,
	previewShareCreateSchema,
	previewShareSchema,
} from '#worker/package-previews/shares.ts'

const idSchema = z.object({ id: z.string().regex(/^[a-f0-9]{32}$/) }).strict()

export const packagePreviewShareCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packagePreviewShare',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'Create, list, or revoke anonymous HTTP-only links to a sealed hosted preview revision. The bearer URL is returned only when created.',
		keywords: ['preview', 'share', 'link', 'revoke'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.discriminatedUnion('operation', [
			idSchema.extend({ operation: z.literal('list') }),
			previewShareCreateSchema.extend({
				...idSchema.shape,
				operation: z.literal('create'),
			}),
			idSchema.extend({
				operation: z.literal('revoke'),
				shareId: idSchema.shape.id,
			}),
		]),
		outputSchema: z.union([
			z.object({ shares: z.array(previewShareSchema) }),
			previewShareSchema.extend({ url: z.string() }),
			idSchema.extend({ revoked: z.literal(true) }),
		]),
		handler(args, { env, callerContext }) {
			requireInteractiveMcpCaller(
				callerContext,
				'Preview share management requires an interactive caller.',
			)
			const person = callerContext.user
			if (!person)
				throw new McpCallerError(
					'Preview share management requires a signed-in person.',
				)
			const context = { env, request: callerContext.request ?? null }
			const run = () => managePackagePreviewShare(context, args)
			return args.operation === 'list'
				? run()
				: withAccountWriteLease({
						db: env.APP_DB,
						env,
						stableUserId: personalOrgIdForPerson(person),
						holder: 'mcp:packagePreviewShare',
						write: run,
					})
		},
	},
)
