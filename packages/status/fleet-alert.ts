import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	fleetImportCanaryCode,
	passesFleetImportCanary,
	passesFleetScopedCanary,
} from '@kody-internal/shared/fleet-canary.ts'

export type FleetObservation = 'healthy' | 'legacy' | 'mixed' | 'unavailable'

export async function probeFleetCanaries(
	input: { executeToken: string; cliToken: string; packageImport: string },
	fetcher = fetch,
) {
	const paths = [
		{
			path: '/v1/execute',
			token: input.executeToken,
			body: { code: fleetImportCanaryCode(input.packageImport) },
			passes: passesFleetImportCanary,
			name: 'package import execute',
		},
		{
			path: '/v1/integrations',
			token: input.cliToken,
			passes: passesFleetScopedCanary,
			name: 'scoped API token',
		},
	]
	const failed = await Promise.all(
		paths.map(async ({ path, token, body, passes, name }) => {
			try {
				const response = await fetcher(
					new URL(path, 'https://api.kody.codes'),
					{
						method: body ? 'POST' : 'GET',
						headers: {
							Accept: 'application/json',
							Authorization: `Bearer ${token}`,
							...(body ? { 'Content-Type': 'application/json' } : {}),
						},
						...(body ? { body: JSON.stringify(body) } : {}),
						redirect: 'manual',
						signal: AbortSignal.timeout(25_000),
					},
				)
				if (response.ok && passes(await response.json())) return null
			} catch {
				// Do not put a request error or response containing credentials in an alert.
			}
			return name
		}),
	)
	return failed.filter((name) => name !== null)
}

export async function observeFleet(input: {
	primaryOrigin: string
	platformOrigin: string
	runtimeOrigin: string
	fetcher?: typeof fetch
}): Promise<FleetObservation> {
	const endpoints = [
		[input.primaryOrigin, '/health?format=json'],
		[input.platformOrigin, '/__platform/health'],
		[input.runtimeOrigin, '/__runtime/health'],
	] as const
	const values = await Promise.all(
		endpoints.map(async ([origin, path], index) => {
			try {
				const response = await (input.fetcher ?? fetch)(new URL(path, origin), {
					headers: { Accept: 'application/json' },
					redirect: 'manual',
					signal: AbortSignal.timeout(5_000),
				})
				if (!response.ok) return null
				const body = (await response.json()) as {
					ok?: boolean
					status?: string
					commitSha?: string
					versionId?: string
				}
				if (index === 0 ? body.ok !== true : body.status !== 'ok') return null
				if (!/^[0-9a-f]{40}$/.test(body.commitSha ?? '')) return null
				return body
			} catch {
				return null
			}
		}),
	)
	if (values.some((value) => value === null)) return 'unavailable'
	if (values.every((value) => !value?.versionId)) return 'legacy'
	if (
		values.some(
			(value) => !value?.versionId || value.commitSha !== values[0]?.commitSha,
		)
	) {
		return 'mixed'
	}
	return 'healthy'
}

export type DeployAlert = {
	run: string
	attempt: number
	outcome: 'failure' | 'cancelled'
}

export const deployAlertPath = '/__maintenance/deploy-alert'

export async function handleDeployAlert(
	request: Request,
	secret: string | undefined,
	send: (event: DeployAlert) => Promise<boolean>,
) {
	if (request.method !== 'POST') return new Response(null, { status: 405 })
	if (!secret?.trim()) return new Response(null, { status: 503 })
	const bearer = request.headers.get('Authorization')
	if (
		!bearer ||
		!(await timingSafeEqualString(bearer, `Bearer ${secret.trim()}`))
	) {
		return new Response(null, { status: 401 })
	}
	const event = (await request
		.json()
		.catch(() => null)) as Partial<DeployAlert> | null
	if (
		!event ||
		typeof event.run !== 'string' ||
		!/^\d{1,20}$/.test(event.run) ||
		!Number.isSafeInteger(event.attempt) ||
		(event.attempt ?? 0) < 1 ||
		(event.outcome !== 'failure' && event.outcome !== 'cancelled')
	) {
		return new Response(null, { status: 400 })
	}
	return new Response(null, {
		status: (await send(event as DeployAlert)) ? 204 : 502,
	})
}

type Channel = 'discord' | 'email'

export async function deliverFleetAlert(input: {
	delivered: (channel: Channel) => boolean
	remember: (channel: Channel) => void
	channels: Record<Channel, () => Promise<boolean>>
}) {
	const outcomes = await Promise.all(
		(['discord', 'email'] as const).map(async (channel) => {
			if (input.delivered(channel)) return true
			try {
				if (!(await input.channels[channel]())) return false
				input.remember(channel)
				return true
			} catch {
				return false
			}
		}),
	)
	return outcomes.every(Boolean)
}

export async function sendFleetDiscord(
	webhook: string | undefined,
	content: string,
	fetcher = fetch,
) {
	if (!webhook) return false
	const url = new URL(webhook)
	if (
		url.origin !== 'https://discord.com' ||
		!/^\/api\/webhooks\/\d+\/[\w-]+$/.test(url.pathname)
	)
		return false
	const response = await fetcher(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
		redirect: 'manual',
		signal: AbortSignal.timeout(7_000),
	})
	return response.ok
}
