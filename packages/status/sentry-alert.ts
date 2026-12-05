import { isRecord } from '@kody-internal/shared/is-record.ts'
import { statusHmac } from '@kody-internal/shared/status-push-proof.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { readBoundedBody } from './bounded-body.ts'
import type { OpsPage } from './ops-paging.ts'

export const sentryAlertPath = '/__maintenance/sentry-alert'
const maxSentryBytes = 256 * 1024

function record(value: unknown) {
	return isRecord(value) ? value : {}
}

function textField(value: unknown, limit: number) {
	return typeof value === 'string'
		? value
				.replace(/[\s\p{Cc}]+/gu, ' ')
				.trim()
				.slice(0, limit)
		: ''
}

function sentryUrl(...values: Array<unknown>) {
	for (const value of values) {
		if (typeof value !== 'string' || value.length > 512) continue
		try {
			const url = new URL(value)
			if (
				url.protocol === 'https:' &&
				/(^|\.)sentry\.io$/.test(url.hostname) &&
				!url.username &&
				!url.password &&
				!url.port
			)
				return url.href
		} catch {
			continue
		}
	}
	return ''
}

export function parseSentryAlert(
	resource: string,
	payload: unknown,
): OpsPage | null {
	const root = record(payload)
	const action = textField(root.action, 24)
	const data = record(root.data)
	const issue = record(data.issue)
	const event = record(data.event)
	const metric = record(data.metric_alert)
	const rule = record(metric.alert_rule ?? data.alert_rule)
	const project = record(data.project ?? issue.project ?? metric.project)
	const isMetric = resource === 'metric_alert'
	if (!isMetric && resource !== 'event_alert' && resource !== 'issue')
		return null
	if (
		resource === 'issue' &&
		![
			'created',
			'triggered',
			'regression',
			'escalating',
			'unresolved',
		].includes(action)
	)
		return null
	const title = textField(
		isMetric
			? (rule.name ?? metric.title ?? data.title)
			: (issue.title ?? event.title),
		160,
	)
	if (!title) return null
	const level = textField(
		isMetric ? (metric.status ?? action) : (issue.level ?? event.level),
		24,
	)
	const projectName = textField(
		project.slug ?? event.project ?? metric.project,
		80,
	)
	const url = sentryUrl(
		metric.web_url,
		metric.webUrl,
		issue.web_url,
		issue.permalink,
		event.web_url,
		event.webUrl,
		event.url,
		data.web_url,
		data.webUrl,
	)
	const item = isMetric
		? (metric.id ?? rule.id)
		: (issue.id ?? event.groupID ?? event.event_id ?? event.id)
	const id = textField(typeof item === 'number' ? String(item) : item, 96)
	return {
		id: `sentry:${isMetric ? 'metric' : 'issue'}:${id || url || title}:${level}`,
		kind: 'sentry',
		title: `[Sentry] ${title}`,
		body: [projectName && `Project: ${projectName}`, level && `Level: ${level}`]
			.filter(Boolean)
			.join('\n'),
		url: url || 'https://sentry.io/',
		severity: ['fatal', 'error', 'critical'].includes(level)
			? 'critical'
			: level === 'resolved'
				? 'info'
				: 'warning',
	}
}

export async function handleSentryAlert(
	request: Request,
	secret: string | undefined,
	pageOps: (page: OpsPage) => Promise<void>,
) {
	if (request.method !== 'POST')
		return new Response(null, { status: 405, headers: { Allow: 'POST' } })
	if (!secret?.trim()) return new Response(null, { status: 503 })
	const signature = request.headers.get('sentry-hook-signature') ?? ''
	if (!/^[a-f0-9]{64}$/i.test(signature))
		return new Response(null, { status: 401 })
	const bytes = await readBoundedBody(request, maxSentryBytes)
	if (!bytes) return new Response(null, { status: 413 })
	if (
		!(await timingSafeEqualString(
			signature.toLowerCase(),
			await statusHmac(secret.trim(), bytes),
		))
	) {
		return new Response(null, { status: 401 })
	}
	let payload: unknown
	try {
		payload = JSON.parse(new TextDecoder().decode(bytes))
	} catch {
		return new Response(null, { status: 400 })
	}
	const page = parseSentryAlert(
		request.headers.get('sentry-hook-resource') ?? '',
		payload,
	)
	if (page) await pageOps(page)
	return new Response(null, { status: 200 })
}
