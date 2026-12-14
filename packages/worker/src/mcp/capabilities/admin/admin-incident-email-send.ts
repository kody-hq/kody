import { safeEmailHttpsUrl } from '@kody-internal/shared/email/markdown.ts'
import { renderTransactionalEmail } from '@kody-internal/shared/email/template.ts'
import { isPublicIncidentCopy } from '@kody-internal/shared/status-manual-incident.ts'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	claimIncidentDelivery,
	countIncidentRecipients,
	finishIncidentDelivery,
	listIncidentCandidates,
	readIncidentRecipient,
	type IncidentAudience,
} from '#worker/email/incident-email-store.ts'
import {
	IncidentEmailDeliveryError,
	sendSystemEmail,
} from '#worker/email/system-outbound.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const count = z.number().int().nonnegative()
const countsSchema = z.object({
	totalRecipients: count,
	alreadySentCount: count,
	inFlightOrUnknownCount: count,
	remainingCount: count,
	nextStep: z.string(),
})
const renderedEmailSchema = z.object({
	subject: z.string(),
	html: z.string(),
	text: z.string(),
})

async function deliverIncidentEmail(
	env: Env,
	email: string,
	preview: z.infer<typeof renderedEmailSchema>,
) {
	try {
		// Service-incident notices are transactional: bypass optional newsletter and tips
		// preferences, not hard-bounce suppression. Optional mail still honors unsubscribes.
		await sendSystemEmail({
			env,
			to: email,
			...preview,
			kind: 'incident_notice',
			incidentDelivery: true,
		})
		return { kind: 'sent' } as const
	} catch (error) {
		return {
			kind:
				error instanceof IncidentEmailDeliveryError ? error.status : 'unknown',
		}
	}
}

export const adminIncidentEmailSendCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminIncidentEmailSend',
		contextRuns: 'deny',
		description:
			'Preview a transactional incident email for a resolved audience without sending it. Review the preview and audience mode, then set confirm: true to send a bounded batch. Already sent and uncertain deliveries are never retried. Admin-only and audited.',
		inputSchema: z.object({
			audienceId: z.uuid(),
			subject: z
				.string()
				.trim()
				.min(1)
				.max(200)
				.refine(
					(value) => !/[\r\n]/u.test(value),
					'Subject must be on one line.',
				),
			bodyMarkdown: z.string().trim().min(1).max(20_000),
			ctaLabel: z.string().trim().min(1).max(100).optional(),
			ctaUrl: z
				.string()
				.trim()
				.max(2_000)
				.refine(
					(value) => !!safeEmailHttpsUrl(value),
					'CTA URL must be credential-free HTTPS.',
				)
				.optional(),
			confirm: z.boolean().optional(),
			batchLimit: z.number().int().min(1).max(50).optional(),
		}),
		outputSchema: z.discriminatedUnion('dryRun', [
			countsSchema.extend({
				dryRun: z.literal(true),
				preview: renderedEmailSchema,
			}),
			countsSchema.extend({
				dryRun: z.literal(false),
				sentCount: count,
				failedCount: count,
				unknownCount: count,
				rateLimited: z.boolean(),
			}),
		]),
		async handler(args, ctx) {
			let auditScope = ''
			return auditAdminCapabilityInvocation(
				ctx,
				'adminIncidentEmailSend',
				async () => {
					try {
						const db = ctx.env.APP_DB
						const audience = await db
							.prepare(`SELECT id, incident_key, mode, window_start, window_end, self_user_id, expires_at
					FROM incident_email_audiences WHERE id = ? AND expires_at > ?`)
							.bind(args.audienceId, new Date().toISOString())
							.first<IncidentAudience>()
						if (
							!audience ||
							(audience.self_user_id !== null &&
								audience.self_user_id !==
									(await resolveActingAdminPerson(ctx)).usersId)
						)
							throw new McpCallerError(
								'Incident audience is missing or expired. Resolve a new audience first.',
							)
						auditScope = `${audience.incident_key};${audience.mode};`
						const ctaUrl = args.ctaUrl ? safeEmailHttpsUrl(args.ctaUrl) : null
						if ((args.ctaUrl && !ctaUrl) || (args.ctaLabel && !ctaUrl))
							throw new McpCallerError(
								'Provide a credential-free HTTPS CTA URL when using a CTA.',
							)
						if (
							[
								args.subject,
								args.bodyMarkdown,
								args.ctaLabel,
								args.ctaUrl,
							].some((value) => value && !isPublicIncidentCopy(value))
						)
							throw new McpCallerError(
								'Incident email copy contains a private identifier or credential pattern.',
							)
						const preview = renderTransactionalEmail({
							appBaseUrl: 'https://kody.codes',
							subject: args.subject,
							heading: args.subject,
							preheader: args.subject,
							textOmitsHeading: true,
							markdownBody: args.bodyMarkdown,
							...(ctaUrl
								? {
										action: {
											url: ctaUrl,
											label: args.ctaLabel ?? 'View incident details',
										},
									}
								: {}),
						})
						const counts = await countIncidentRecipients(db, audience)
						if (args.confirm !== true)
							return {
								...counts,
								dryRun: true as const,
								preview,
								nextStep: counts.remainingCount
									? `Review the preview and ${audience.mode} audience, then pass confirm: true to send a batch.`
									: 'No remaining eligible recipients.',
							}
						if (!counts.remainingCount)
							throw new McpCallerError(
								'No remaining eligible recipients. Already sent and uncertain deliveries cannot be retried.',
							)
						let sentCount = 0
						let failedCount = 0
						let unknownCount = 0
						let rateLimited = false
						const candidates = await listIncidentCandidates(
							db,
							audience,
							args.batchLimit ?? 25,
						)
						for (const { user_id: userId } of candidates) {
							const recipient = await readIncidentRecipient(db, userId)
							if (
								!recipient ||
								!(await claimIncidentDelivery(
									db,
									audience,
									userId,
									recipient.email,
								))
							)
								continue
							const { kind } = await deliverIncidentEmail(
								ctx.env,
								recipient.email,
								preview,
							)
							rateLimited = kind === 'rate_limited'
							const status = kind === 'rate_limited' ? 'failed' : kind
							await finishIncidentDelivery(
								db,
								audience.incident_key,
								userId,
								status,
							)
							if (status === 'sent') sentCount++
							else if (status === 'failed') failedCount++
							else unknownCount++
							if (rateLimited) break
						}
						const updatedCounts = await countIncidentRecipients(db, audience)
						return {
							...updatedCounts,
							dryRun: false as const,
							sentCount,
							failedCount,
							unknownCount,
							rateLimited,
							nextStep: rateLimited
								? 'Daily transactional quota reached. Try again tomorrow.'
								: updatedCounts.remainingCount
									? 'Review the counts before confirming another batch.'
									: 'No remaining eligible recipients. Uncertain deliveries are not retried.',
						}
					} catch (error) {
						if (error instanceof McpCallerError) throw error
						throw new McpCallerError(
							'Incident email request could not complete. Check counts with a dry-run before trying again.',
						)
					}
				},
				{
					successReason: (result) =>
						`${auditScope}${result.dryRun ? 'dry_run' : 'confirm'};total=${result.totalRecipients};remaining=${result.remainingCount};already_sent=${result.alreadySentCount};pending_or_unknown=${result.inFlightOrUnknownCount}${
							result.dryRun
								? ''
								: `;sent=${result.sentCount};failed=${result.failedCount};unknown=${result.unknownCount};rate_limited=${result.rateLimited}`
						}`,
				},
			)
		},
	},
)
