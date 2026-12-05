import { safeEmailHttpsUrl } from '@kody-internal/shared/email/markdown.ts'
import { renderTransactionalEmail } from '@kody-internal/shared/email/template.ts'
import { formatProviderIncidentAnnotation } from './provider-incidents.ts'
import {
	statusComponentName,
	type ProviderIncident,
	type StatusComponentId,
} from './status-types.ts'

/**
 * Operator alert policy:
 *
 * - one email when an outage episode starts (the first incident to open);
 * - no further emails while incidents remain open, except one reminder per
 *   24 hours;
 * - one "all is well" email once every incident has resolved;
 * - a hard daily cap on total emails, so a flapping component cannot flood
 *   the inbox. A suppressed all-clear is not lost: `lastNotifiedState` stays
 *   `incident` until an all-clear actually sends, so it goes out on the first
 *   uncapped tick.
 */

export const defaultDailyEmailLimit = 6
export const reminderIntervalMs = 24 * 60 * 60 * 1000

export type StatusEmailKind = 'incident_opened' | 'daily_reminder' | 'all_clear'

export type OpenIncidentSummary = {
	component: StatusComponentId
	startedAt: number
	detail: string | null
}

export type EmailPolicyInput = {
	now: number
	openIncidents: Array<OpenIncidentSummary>
	lastNotifiedState: 'ok' | 'incident'
	lastEmailSentAt: number | null
	emailsSentToday: number
	dailyLimit: number
}

export function decideStatusEmail(
	input: EmailPolicyInput,
): { kind: StatusEmailKind } | null {
	if (input.emailsSentToday >= input.dailyLimit) return null
	if (input.openIncidents.length > 0) {
		if (input.lastNotifiedState === 'ok') {
			return { kind: 'incident_opened' }
		}
		if (
			input.lastEmailSentAt !== null &&
			input.now - input.lastEmailSentAt >= reminderIntervalMs
		) {
			return { kind: 'daily_reminder' }
		}
		return null
	}
	if (input.lastNotifiedState === 'incident') {
		return { kind: 'all_clear' }
	}
	return null
}

function describeIncidents(incidents: Array<OpenIncidentSummary>): string {
	return incidents
		.map((incident) => {
			const name = statusComponentName(incident.component)
			const since = new Date(incident.startedAt).toISOString()
			const detail = incident.detail ? ` (${incident.detail})` : ''
			return `- ${name}: down since ${since}${detail}`
		})
		.join('\n')
}

export function describeStatusEmail(input: {
	kind: StatusEmailKind
	openIncidents: Array<OpenIncidentSummary>
	now: number
	providerIncidents?: Array<ProviderIncident> | null
}) {
	const componentNames = input.openIncidents
		.map((incident) => statusComponentName(incident.component))
		.join(', ')
	const incidentLines = describeIncidents(input.openIncidents)
	const providerAnnotation =
		input.kind === 'all_clear'
			? null
			: formatProviderIncidentAnnotation(input.providerIncidents ?? [])
	const providerBlock = providerAnnotation ? `\n\n${providerAnnotation}` : ''
	switch (input.kind) {
		case 'incident_opened':
			return {
				subject: `Incident: ${componentNames} down`,
				bodyMarkdown: `An incident is affecting kody.\n\n${incidentLines}${providerBlock}\n\nYou will get at most one reminder per day while this is unresolved, and an all-clear email once everything recovers.`,
			}
		case 'daily_reminder':
			return {
				subject: `Reminder: incident still unresolved (${componentNames})`,
				bodyMarkdown: `An incident affecting kody is still unresolved.\n\n${incidentLines}${providerBlock}`,
			}
		case 'all_clear':
			return {
				subject: 'All systems operational again',
				bodyMarkdown: `Every kody component has recovered. All systems are operational as of ${new Date(input.now).toISOString()}.`,
			}
		default: {
			input.kind satisfies never
			throw new Error(`Unknown status email kind: ${String(input.kind)}`)
		}
	}
}

export function composeStatusEmail(input: {
	subject: string
	bodyMarkdown: string
	statusPageUrl: string
	appBaseUrl: string
	linkLabel?: string
}) {
	const subject = input.subject.replace(/^\[kody status\]\s*/i, '')
	const url = safeEmailHttpsUrl(input.statusPageUrl)
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject,
		preheader: subject,
		heading: subject,
		markdownBody: input.bodyMarkdown,
		action: url
			? { url, label: input.linkLabel ?? 'Open the status page' }
			: undefined,
	})
}
