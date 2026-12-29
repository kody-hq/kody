import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'

const packageSubscriptionSchema = z.object({
	package_id: z.string(),
	kody_id: z.string().describe('Package name leaf (same value as `slug`).'),
	slug: z.string().describe('Package name leaf (same value as `kody_id`).'),
	name: z.string(),
	topic: z.string(),
	handler: z.string(),
	description: z.string().nullable(),
	filters: z.record(z.string(), z.unknown()).nullable(),
	source_org: z.string().optional(),
})

export const listPackageSubscriptionsCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageSubscriptionsList',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			"List package.json#kody.subscriptions for readable packages in the bound org; filter by exact topic. Find email, repo lifecycle, run failure, reconnect, fork, follow, merge request, resource change and admin handlers before debugging dispatch or fan-out. See guide:package_subscriptions for event families and payloads. Admin declarations do not grant delivery: dispatch checks the package owner's current role; d1.replica_reads.alert and ops.alert also reach trusted first-party owners.",
		keywords: [
			'package',
			'package.json#kody.subscriptions',
			'subscription',
			'subscriptions',
			'event',
			'event topic',
			'handler',
			'email.message.received',
			'email message received',
			'email.message.delivery.updated',
			'email delivery updated',
			'email.system-message.received',
			'email.system-message.sent',
			'system email sent',
			'system email',
			'run.error.recorded',
			'run error recorded',
			'activity error',
			'repo.pushed',
			'repo pushed',
			'repo.created',
			'repo.deleted',
			'artifacts push',
			'platform.feedback.submitted',
			'platform feedback submitted',
			'marketing.consent.changed',
			'newsletter consent changed',
			'marketing consent changed',
			'community.activity.recorded',
			'community activity recorded',
			'community.listing.published',
			'public package published',
			'community listing published',
			'community.fork.upstream_updated',
			'fork upstream updated',
			'follow.published',
			'follow published',
			'resource change',
			'credential.updated',
			'credential.rotated',
			'package.updated',
			'job.updated',
			'membership.created',
			'memory.updated',
			'follow.pushed',
			'follow pushed',
			'follow_repo',
			'forked package updated',
			'status.incident.opened',
			'status incident opened',
			'status.incident.resolved',
			'status incident resolved',
			'fleet.package_owner_error_spike',
			'fleet package owner error spike',
			'fleet.users_affected.elevated',
			'fleet users affected elevated',
			'fleet.users_affected.resolved',
			'fleet users affected resolved',
			'fleet.entitlement.crossed',
			'session.stuck_pattern.crossed',
			'session.category.merged',
			'fleet entitlement crossed',
			'entitlement crossing',
			'user.created',
			'user created',
			'user.deleted',
			'user deleted',
			'user.guest_claimed',
			'guest claimed',
			'user.email_verification.failed',
			'email verification failed',
			'user.email_verification.stalled',
			'email verification stalled',
			'user.email_outbound.paused',
			'outbound email paused',
			'auth.denial.burst',
			'auth denial burst',
			'auth.login_failure.burst',
			'password login failure burst',
			'email.delivery.burst',
			'email delivery burst',
			'd1.replica_reads.alert',
			'd1 replica alert',
			'ops.alert',
			'ops alert',
			'account created',
			'account deleted',
			'integration.auth.failed',
			'integration.auth.succeeded',
			'mcp.server.disconnected',
			'mcp.server.reconnected',
			'mcp.server.event',
			'mcp.server.catalog.changed',
			'mcp.server.resource.updated',
			'mcp server disconnected',
			'inbound email',
			'list',
			'discover',
			'manifest',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			topic: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Optional exact event topic filter such as "email.message.received", "repo.pushed", "run.error.recorded", "integration.auth.failed", "integration.auth.succeeded", "mcp.server.disconnected", "community.fork.upstream_updated", "follow.published", "follow.pushed", "credential.rotated", "package.updated", "membership.created", "platform.feedback.submitted", "community.activity.recorded", "community.listing.published", "status.incident.opened", "fleet.package_owner_error_spike", "fleet.users_affected.elevated", "fleet.users_affected.resolved", "fleet.entitlement.crossed", "session.stuck_pattern.crossed", "session.category.merged", "auth.denial.burst", "auth.login_failure.burst", "email.delivery.burst", "d1.replica_reads.alert", "ops.alert", "user.created", "user.deleted", "user.guest_claimed", "user.email_verification.failed", "user.email_verification.stalled", "user.email_outbound.paused", or "email.system-message.sent".',
				),
		}),
		outputSchema: z.object({
			subscriptions: z.array(packageSubscriptionSchema),
		}),
		async handler(args, ctx) {
			requireMcpUser(ctx.callerContext)
			const ownerId = requireMcpRequest(ctx.callerContext).org.id
			const access = await computeEffectivePermissions({
				env: ctx.env,
				request: requireMcpRequest(ctx.callerContext),
			})
			const packages = (
				await listSavedPackagesByUserId(ctx.env.APP_DB, { userId: ownerId })
			).filter(
				(savedPackage) =>
					checkPermission(access, 'package:read', packageResource(savedPackage))
						.allowed,
			)
			const loadedManifests = await Promise.all(
				packages.map(async (savedPackage) => ({
					savedPackage,
					loaded: await loadPackageManifestBySourceId({
						env: ctx.env,
						baseUrl: ctx.callerContext.baseUrl,
						userId: ownerId,
						sourceId: savedPackage.sourceId,
					}).catch((error) => {
						console.warn('Failed to load package manifest for subscriptions', {
							packageId: savedPackage.id,
							sourceId: savedPackage.sourceId,
							error,
						})
						return null
					}),
				})),
			)
			const subscriptions: Array<z.infer<typeof packageSubscriptionSchema>> = []
			for (const { savedPackage, loaded } of loadedManifests) {
				if (!loaded) continue
				const declared = loaded.manifest.kody.subscriptions ?? {}
				for (const [topic, definition] of Object.entries(declared)) {
					if (args.topic && args.topic !== topic) continue
					subscriptions.push({
						package_id: savedPackage.id,
						kody_id: savedPackage.kodyId,
						slug: savedPackage.kodyId,
						name: savedPackage.name,
						topic,
						handler: definition.handler,
						description: definition.description ?? null,
						filters: definition.filters ?? null,
						...(definition.sourceOrg === undefined
							? {}
							: { source_org: definition.sourceOrg }),
					})
				}
			}
			return {
				subscriptions: subscriptions.sort((left, right) => {
					return (
						left.topic.localeCompare(right.topic) ||
						left.kody_id.localeCompare(right.kody_id)
					)
				}),
			}
		},
	},
)
