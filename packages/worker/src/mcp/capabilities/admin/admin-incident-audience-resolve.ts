import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { statusIncidentWindowPath } from '@kody-internal/shared/status-incident-window.ts'
import { publicStatusComponentIds } from '@kody-internal/shared/status-manual-incident.ts'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emptyIncidentEvidence,
	evidenceSources,
	readIncidentEvidence,
} from '#worker/email/incident-audience-evidence.ts'
import { saveIncidentAudience } from '#worker/email/incident-email-store.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const componentsSchema = z
	.array(z.enum(publicStatusComponentIds))
	.max(publicStatusComponentIds.length)
const referenceSchema = z.object({
	kind: z.enum(['manual', 'probe']),
	id: z
		.string()
		.regex(/^[1-9]\d{0,15}$/u)
		.refine(
			(id) => Number.isSafeInteger(Number(id)),
			'Incident ID must be a safe integer.',
		),
})
const dateTime = z.iso.datetime({ offset: true })
const statusWindowSchema = z.object({
	kind: z.enum(['manual', 'probe']),
	id: z.number().int().positive(),
	startedAt: dateTime,
	resolvedAt: dateTime.nullable(),
	components: componentsSchema,
})

async function lookupStatusWindow(
	env: Env,
	incident: z.infer<typeof referenceSchema>,
) {
	const origin = env.STATUS_MANUAL_INCIDENT_ORIGIN?.trim()
	const secret = env.STATUS_INCIDENT_EVENT_SECRET?.trim()
	if (!origin || !secret)
		throw new McpCallerError('Status incident lookup is not configured.')
	const id = Number(incident.id)
	const url = new URL(
		statusIncidentWindowPath({ kind: incident.kind, id }),
		origin,
	)
	if (url.protocol !== 'https:' || url.username || url.password)
		throw new McpCallerError('Status incident lookup requires HTTPS.')
	const response = await fetch(url, {
		headers: { Authorization: `Bearer ${secret}` },
		redirect: 'manual',
		signal: AbortSignal.timeout(5_000),
	})
	if (response.status === 404)
		throw new McpCallerError('Status incident was not found.')
	if (!response.ok)
		throw new McpCallerError('Status incident lookup did not succeed.')
	const result = z
		.object({ incident: statusWindowSchema })
		.safeParse(await response.json())
	if (
		!result.success ||
		result.data.incident.kind !== incident.kind ||
		result.data.incident.id !== id
	)
		throw new McpCallerError(
			'Status worker returned an invalid incident window.',
		)
	return result.data.incident
}

const countsSchema = z.object({
	failedPackageRuns: z.number().int(),
	executeErrors: z.number().int(),
	tokenAuthFailures: z.number().int(),
})
const coverage = z.enum([
	'observed',
	'incomplete',
	'unavailable',
	'not_applicable',
])
const dayMs = 86_400_000

export const adminIncidentAudienceResolveCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminIncidentAudienceResolve',
		contextRuns: 'deny',
		description:
			'Resolve recipients for an incident email by status incident ID or a component window. Returns counts and an expiring audience ID, never a recipient list. Review coverage and fallback before dry-running the send. Admin-only and audited.',
		inputSchema: z.object({
			incident: referenceSchema.optional(),
			components: componentsSchema.min(1).optional(),
			windowStart: dateTime.optional(),
			windowEnd: dateTime.optional(),
			incidentKey: z.string().trim().min(1).max(128).optional(),
			fallbackMode: z.enum(['auto', 'all_active_users']).optional(),
			activeWithinDays: z.number().int().min(1).max(3650).optional(),
			selfOnly: z.boolean().optional(),
		}),
		outputSchema: z.object({
			countsBySource: countsSchema,
			coverage: z.object({
				failedPackageRuns: coverage,
				executeErrors: coverage,
				tokenAuthFailures: coverage,
			}),
			totalRecipients: z.number().int(),
			suppressedCount: z.number().int(),
			audienceId: z.string(),
			incidentKey: z.string(),
			mode: z.enum(['affected', 'all_active_users']),
			fallbackReason: z.string().nullable(),
			expiresAt: dateTime,
		}),
		async handler(args, ctx) {
			let auditWindow = ''
			return auditAdminCapabilityInvocation(
				ctx,
				'adminIncidentAudienceResolve',
				async () => {
					try {
						const now = new Date()
						const explicitWindow =
							args.components || args.windowStart || args.windowEnd
						if (
							args.incident
								? explicitWindow
								: !(args.components && args.windowStart && args.windowEnd)
						)
							throw new McpCallerError(
								'Provide either a status incident ID or components, windowStart and windowEnd.',
							)
						const window = args.incident
							? await lookupStatusWindow(ctx.env, args.incident)
							: null
						const components = [
							...new Set(window?.components ?? args.components!),
						].sort()
						const start = new Date(
							window?.startedAt ?? args.windowStart!,
						).toISOString()
						const end = new Date(
							window ? (window.resolvedAt ?? now) : args.windowEnd!,
						).toISOString()
						if (start >= end || Date.parse(end) > now.getTime())
							throw new McpCallerError(
								'Incident window must start before it ends and cannot end in the future.',
							)
						auditWindow = `window=${start}/${end}`
						const incidentKey = args.incident
							? `${args.incident.kind}:${args.incident.id}`
							: `window:${await sha256Hex(
									args.incidentKey
										? JSON.stringify(['operator', args.incidentKey])
										: JSON.stringify([components, start, end]),
								)}`
						const self = args.selfOnly
							? await resolveActingAdminPerson(ctx)
							: null
						const key = self
							? `self-verify:${await sha256Hex(JSON.stringify([self.usersId, incidentKey]))}`
							: incidentKey
						const evidence = self
							? emptyIncidentEvidence()
							: await readIncidentEvidence({
									env: ctx.env,
									components,
									start,
									end,
									now,
								})
						const fallbackReason = self
							? null
							: args.fallbackMode === 'all_active_users'
								? 'All active users requested explicitly.'
								: evidenceSources.some(
											(source) => evidence.coverage[source] === 'unavailable',
									  )
									? 'Required incident evidence is unavailable.'
									: evidenceSources.some(
												(source) => evidence.coverage[source] === 'incomplete',
										  )
										? 'Historical incident evidence is incomplete for the requested components or window.'
										: null
						const mode = fallbackReason
							? ('all_active_users' as const)
							: ('affected' as const)
						const audienceId = crypto.randomUUID()
						const expiresAt = new Date(now.getTime() + dayMs).toISOString()
						const ids = self
							? new Set([self.usersId])
							: new Set(
									evidenceSources.flatMap((source) => [
										...evidence.ids[source],
									]),
								)
						const activeSince =
							args.activeWithinDays === undefined
								? ''
								: new Date(now.getTime() - args.activeWithinDays * dayMs)
										.toISOString()
										.slice(0, 10)
						const { totalRecipients, suppressedCount } =
							await saveIncidentAudience(
								ctx.env.APP_DB,
								{
									id: audienceId,
									incident_key: key,
									mode,
									self_user_id: self?.usersId ?? null,
									window_start: start,
									window_end: end,
									expires_at: expiresAt,
								},
								fallbackReason ? { activeSince } : { ids },
							)
						return {
							countsBySource: {
								failedPackageRuns: evidence.ids.failedPackageRuns.size,
								executeErrors: evidence.ids.executeErrors.size,
								tokenAuthFailures: evidence.ids.tokenAuthFailures.size,
							},
							coverage: evidence.coverage,
							audienceId,
							incidentKey: key,
							mode,
							fallbackReason,
							expiresAt,
							totalRecipients,
							suppressedCount,
						}
					} catch (error) {
						if (error instanceof McpCallerError) throw error
						throw new McpCallerError('Incident audience could not be resolved.')
					}
				},
				{
					successReason: (result) =>
						`${result.incidentKey};${auditWindow};${result.mode};total=${result.totalRecipients};suppressed=${result.suppressedCount};runs=${result.countsBySource.failedPackageRuns};execute=${result.countsBySource.executeErrors};auth=${result.countsBySource.tokenAuthFailures};runs_coverage=${result.coverage.failedPackageRuns};execute_coverage=${result.coverage.executeErrors};auth_coverage=${result.coverage.tokenAuthFailures}${result.fallbackReason ? `;fallback=${result.fallbackReason}` : ''}`,
				},
			)
		},
	},
)
