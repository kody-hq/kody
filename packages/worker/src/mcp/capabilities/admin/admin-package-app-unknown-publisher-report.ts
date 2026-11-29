// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const outputSchema = z.object({
	unknownPublisherApps: z
		.number()
		.int()
		.nonnegative()
		.describe('Live app packages whose last publish had no known person.'),
	personalOrgApps: z
		.number()
		.int()
		.nonnegative()
		.describe('Of those, apps in a personal org: they run as the org owner.'),
	teamOrgApps: z
		.number()
		.int()
		.nonnegative()
		.describe(
			'Of those, apps in a team org: no one to run as until someone publishes again.',
		),
})

export type PackageAppUnknownPublisherReport = z.infer<typeof outputSchema>

/** Counts only; never package, org, or person ids. */
export const buildPackageAppUnknownPublisherReport = Effect.fn(
	'admin-package-app-unknown-publisher-report.buildPackageAppUnknownPublisherReport',
)(function* (db: D1Database) {
	const row = yield* d1(
		'admin-package-app-unknown-publisher-report.select_users',
		() =>
			db
				.prepare(
					`SELECT COUNT(*) AS total,
				COALESCE(SUM(CASE WHEN EXISTS (
					SELECT 1 FROM users u
					WHERE (u.personal_org_id = a.owner_id OR u.stable_user_id = a.owner_id)${andLiveDeletedAtSql('u')}
				) THEN 1 ELSE 0 END), 0) AS personal
			FROM package_app_authority a
			JOIN saved_packages p ON p.id = a.package_id AND p.user_id = a.owner_id
			WHERE a.publisher_unknown = 1
				AND p.has_app = 1${andLiveDeletedAtSql('p')}`,
				)
				.first<{ total: number; personal: number }>(),
	)
	const total = Number(row?.total ?? 0)
	const personal = Number(row?.personal ?? 0)
	return {
		unknownPublisherApps: total,
		personalOrgApps: personal,
		teamOrgApps: total - personal,
	}
})

export const adminPackageAppUnknownPublisherReportCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminPackageAppUnknownPublisherReport',
		contextRuns: 'deny',
		description:
			'Read-only counts of live app packages whose last publish had no known person (publisher_unknown), split into personal orgs (run as the org owner) and team orgs (no one to run as). Counts only. Admin-only.',
		keywords: [
			'admin',
			'package app',
			'runs as',
			'publisher unknown',
			'publisher_unknown',
			'report',
		],
		inputSchema: z.object({}),
		outputSchema,
		handler(_args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					yield* resolveActingAdminPerson(ctx)
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminPackageAppUnknownPublisherReport',
						Effect.gen(function* () {
							return yield* buildPackageAppUnknownPublisherReport(
								ctx.env.APP_DB,
							)
						}),
						{
							successReason: (result) =>
								`apps=${String(result.unknownPublisherApps)};team=${String(result.teamOrgApps)}`,
						},
					)
				}),
			)
		},
	})
