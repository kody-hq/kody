import { parseArgs } from 'node:util'
import { createHmac } from 'node:crypto'

type Cursor = { orgId: string; afterGrant: string | null }

export async function runUnifiedPermissions(input: {
	url: string
	cookieSecret: string
	orgId?: string
	mode: 'dry_run' | 'apply' | 'verify'
	authRetrySeconds?: number
}) {
	const endpoint = new URL('/__maintenance/unified-permissions', input.url)
	if (
		endpoint.protocol !== 'https:' &&
		endpoint.hostname !== 'localhost' &&
		endpoint.hostname !== '127.0.0.1'
	) {
		throw new Error('Use HTTPS for unified permissions maintenance.')
	}
	const deadline = Date.now() + (input.authRetrySeconds ?? 0) * 1000
	const bearer = createHmac('sha256', input.cookieSecret)
		.update('unified-permissions-maintenance-v1')
		.digest('hex')
	async function request<T>(body: unknown): Promise<T> {
		while (true) {
			const response = await fetch(endpoint, {
				method: 'POST',
				redirect: 'error',
				headers: {
					Authorization: `Bearer ${bearer}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(90_000),
			})
			if (response.ok) return (await response.json()) as T
			if ([401, 404, 503].includes(response.status) && Date.now() < deadline) {
				await response.body?.cancel()
				await new Promise((resolve) => setTimeout(resolve, 2000))
				continue
			}
			const errorBody: unknown = await response.json().catch(() => null)
			const detail =
				errorBody &&
				typeof errorBody === 'object' &&
				'error' in errorBody &&
				typeof errorBody.error === 'string'
					? errorBody.error
							.replace(/[\r\n]+/g, ' ')
							.trim()
							.slice(0, 1000)
					: ''
			throw new Error(
				`Unified permissions maintenance returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
			)
		}
	}
	const orgs = new Set<string>()
	let cursor: Cursor | null = null
	if (input.mode === 'verify' && input.orgId) orgs.add(input.orgId)
	else
		do {
			const page: { orgId: string | null; nextCursor: Cursor | null } =
				await request({
					orgId: input.orgId,
					apply: input.mode === 'apply',
					cursor: cursor ?? undefined,
				})
			if (page.orgId) {
				orgs.add(page.orgId)
				console.log(
					JSON.stringify(
						input.mode === 'dry_run'
							? page
							: {
									orgId: page.orgId,
									nextCursor: page.nextCursor,
								},
					),
				)
			}
			cursor = page.nextCursor
		} while (cursor)
	if (input.mode === 'dry_run') return
	let failed = false
	for (const orgId of orgs) {
		const report = await request<{
			failures: Array<unknown>
			enablements: Array<{
				id: string
				change: 'unchanged' | 'lost' | 'gained'
			}>
		}>({ orgId, verify: true })
		console.log(JSON.stringify(report))
		failed ||=
			report.failures.length > 0 ||
			report.enablements.some((enablement) => enablement.change === 'lost')
	}
	if (failed)
		throw new Error(
			'Unified permissions parity failed: see unexpected deltas above.',
		)
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			url: { type: 'string' },
			org: { type: 'string' },
			apply: { type: 'boolean' },
			verify: { type: 'boolean' },
			'auth-retry-seconds': { type: 'string', default: '0' },
		},
	})
	const cookieSecret = process.env.COOKIE_SECRET
	if (!values.url || !cookieSecret || (values.apply && values.verify)) {
		throw new Error(
			'Set COOKIE_SECRET and pass --url URL [--org ID] [--apply | --verify].',
		)
	}
	await runUnifiedPermissions({
		url: values.url,
		cookieSecret,
		orgId: values.org,
		authRetrySeconds: Number(values['auth-retry-seconds']),
		mode: values.apply ? 'apply' : values.verify ? 'verify' : 'dry_run',
	})
}
