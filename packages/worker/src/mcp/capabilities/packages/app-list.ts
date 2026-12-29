import {
	buildPackageAppMountSegment,
	resolveHostedPackageAppLocation,
} from '@kody-internal/shared/public-urls.ts'
import { packageAppDefaultId } from '@kody-internal/shared/package-app-id.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import { appVisitRequest } from '#worker/app-visit/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import {
	checkPermission,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { listOrgsForPerson, loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import {
	listSavedPackageNamedAppIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'

const appListCapabilityName = 'appList'

const appListDefaultLimit = 100
const appListMaxLimit = 200

const appListItemSchema = z.object({
	app: z
		.string()
		.describe(
			'The app address to pass to appFetch: @org/app, or @org/app@name for a named app of a package.',
		),
	owner: z.string().describe('Handle of the org that owns the app.'),
	name: z.string().describe('Package name of the app.'),
	package_id: z.string(),
	app_id: z
		.string()
		.describe(
			'Which app of the package this is. A package with one app has only `default`.',
		),
	description: z.string(),
	hosted_url: z
		.string()
		.describe(
			'Where a person opens the app in a browser. Call it with appFetch; the hosted URL does not accept tokens.',
		),
	visibility: z
		.enum(['public', 'private'])
		.describe(
			'public: anyone on the internet can open it. private: only people it is shared with.',
		),
	shared: z
		.boolean()
		.describe(
			'True when the app was shared with you from an org you are not a member of.',
		),
})

function parseCursor(cursor: string | undefined) {
	if (cursor === undefined) return 0
	const offset = Number(cursor)
	if (!Number.isSafeInteger(offset) || offset < 0) {
		throw new McpCallerError(
			'cursor must be the next_cursor value from the previous appList page.',
		)
	}
	return offset
}

export const appListCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: appListCapabilityName,
		contextRuns: 'allow',
		orgPermission: 'none',
		description:
			'List hosted package apps you can Use, including shared apps. Filter with appList({ owner: "example" }); pass the returned address to appFetch. See /docs/agent-apps.',
		keywords: [
			'app',
			'apps',
			'list apps',
			'package app',
			'shared app',
			'apps I can run',
			'hosted app',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			owner: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Org handle (with or without @) to list one org only. Omit to list every app you can run.',
				),
			limit: z
				.number()
				.int()
				.min(1)
				.max(appListMaxLimit)
				.optional()
				.describe(`Apps per page. Defaults to ${appListDefaultLimit}.`),
			cursor: z
				.string()
				.optional()
				.describe('next_cursor from the previous page.'),
		}),
		outputSchema: z.object({
			apps: z.array(appListItemSchema),
			next_cursor: z
				.string()
				.nullable()
				.describe('Pass as cursor for the next page; null on the last page.'),
		}),
		async handler(args, ctx) {
			const callerRequest = requireMcpRequest(ctx.callerContext)
			const actor = callerRequest.actor
			if (!actor) {
				throw new McpCallerError(
					`${appListCapabilityName} needs a signed-in caller, whose apps it lists.`,
				)
			}
			const offset = parseCursor(args.cursor)
			const limit = args.limit ?? appListDefaultLimit
			const db = ctx.env.APP_DB
			const onlyOrg = args.owner?.trim().replace(/^@/, '').toLowerCase()
			const orgs = (await listOrgsForPerson(db, actor.userId)).filter(
				(org) => !onlyOrg || org.slug.toLowerCase() === onlyOrg,
			)
			const packageAppBaseUrl = getPackageAppBaseUrl({ env: ctx.env })
			const perOrg = await Promise.all(
				orgs.map(async (org) => {
					const binding = await loadOrgBindingForOrg(db, actor.userId, org.id)
					if (!binding) return []
					// The visit check, in the org that owns the apps: the person's
					// live access there, this token's scopes, and its profile chain.
					const access = await computeEffectivePermissions({
						env: ctx.env,
						request: appVisitRequest(callerRequest, binding),
					})
					const orgId = ownerIdFromStored(org.id)
					const packages = await listSavedPackagesByUserId(db, {
						userId: org.id,
					})
					const namedAppIds = await listSavedPackageNamedAppIds(db, orgId)
					return packages
						.filter(
							(saved) =>
								saved.hasApp &&
								checkPermission(access, 'app:execute', {
									type: 'app',
									id: saved.id,
									orgId,
								}).allowed,
						)
						.flatMap((saved) => {
							const leaf = getPackageNameLeaf(saved.name)
							// The `default` app first, then each named app.
							return [null, ...(namedAppIds.get(saved.id) ?? [])].map(
								(appId) => ({
									app: `@${org.slug}/${buildPackageAppMountSegment({ kodyId: leaf, appId })}`,
									owner: org.slug,
									name: saved.name,
									package_id: saved.id,
									app_id: appId ?? packageAppDefaultId,
									description: saved.description,
									hosted_url: resolveHostedPackageAppLocation({
										packageAppBaseUrl,
										appBaseUrl: ctx.callerContext.baseUrl,
										username: org.slug,
										kodyId: leaf,
										appId,
										restPath: null,
									}).hostedUrl,
									visibility: saved.isInternetVisible
										? ('public' as const)
										: ('private' as const),
									shared: binding.role === null,
								}),
							)
						})
				}),
			)
			const apps = perOrg
				.flat()
				.sort((left, right) => left.app.localeCompare(right.app))
			const page = apps.slice(offset, offset + limit)
			return {
				apps: page,
				next_cursor:
					offset + limit < apps.length ? String(offset + limit) : null,
			}
		},
	},
)
