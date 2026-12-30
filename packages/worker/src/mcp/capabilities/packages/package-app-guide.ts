import { z } from 'zod'
import { isPackageAppId } from '@kody-internal/shared/package-app-id.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { getEntitySourceByEntity } from '#worker/repo/entity-sources.ts'
import { getSavedPackageByName } from '#worker/package-registry/repo.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { claimAppGuide } from './app-guide.ts'

export const packageAppGuideCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageAppGuide',
		contextRuns: 'deny',
		orgPermission: 'package:write',
		description:
			'Claim the one-time guide:agent_wiki_building_apps prompt by package name on app check, or confirm reading it by package_id and app_id after a prompt.',
		keywords: ['app', 'guide', 'acknowledge'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.strictObject({
			name: z.string().min(1).optional(),
			package_id: z.string().min(1).optional(),
			app_id: z.string().refine(isPackageAppId),
			confirm: z.boolean().optional(),
		}),
		outputSchema: z.object({
			app_guide: z.string().optional(),
			confirmed: z.boolean().optional(),
		}),
		async handler(args, ctx) {
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user: requireMcpUser(ctx.callerContext),
				request: requireMcpRequest(ctx.callerContext),
			})
			const db = ctx.env.APP_DB
			const userId = owner.ownerUserId
			const packageId =
				args.package_id ??
				(args.name &&
					(await getSavedPackageByName(db, { userId, name: args.name }))?.id)
			if (
				!packageId ||
				!(await getEntitySourceByEntity(db, {
					userId,
					entityKind: 'package',
					entityId: packageId,
				}))
			)
				return {}
			await authorizePackageWrite(
				{ env: ctx.env, request: ctx.callerContext.request },
				{ id: packageId, userId },
			)
			if (!args.confirm) {
				// A checked local declaration is new when the saved projection explicitly
				// describes a package without that app. Never infer this from a missing row.
				await db
					.prepare(`INSERT INTO package_app_guide(package_id,app_id)
 SELECT id, ? FROM saved_packages WHERE id = ? AND user_id = ? AND deleted_at IS NULL
 AND (has_app = 0 OR (? <> 'default' AND ? NOT IN (SELECT value FROM json_each(app_ids_json))))
 ON CONFLICT DO NOTHING`)
					.bind(args.app_id, packageId, userId, args.app_id, args.app_id)
					.run()
				return claimAppGuide(db, packageId, args.app_id)
			}
			const row = await db
				.prepare(
					`UPDATE package_app_guide SET confirmed_at = COALESCE(confirmed_at, CURRENT_TIMESTAMP)
			 WHERE package_id = ? AND app_id = ? AND prompted_at IS NOT NULL RETURNING app_id`,
				)
				.bind(packageId, args.app_id)
				.first()
			return { confirmed: Boolean(row) }
		},
	},
)
