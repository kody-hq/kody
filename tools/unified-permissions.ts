import { parseArgs } from 'node:util'
import { createHmac } from 'node:crypto'

export async function runUnifiedPermissions(input: {
	url: string
	cookieSecret: string
	orgId?: string
	mode:
		| 'dry_run'
		| 'apply'
		| 'verify'
		| 'coverage'
		| 'activate'
		| 'activate_all_verified'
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
	if (
		input.mode === 'coverage' ||
		input.mode === 'activate' ||
		input.mode === 'activate_all_verified'
	) {
		const result = await request<{
			preflight?: { observedGranted: number; configuredUnobserved: number }
		}>({
			orgId: input.orgId,
			coverage: input.mode === 'coverage' ? 'status' : input.mode,
		})
		if (
			input.mode === 'coverage' &&
			(!Number.isSafeInteger(result?.preflight?.observedGranted) ||
				!Number.isSafeInteger(result?.preflight?.configuredUnobserved))
		)
			throw new Error(
				'Coverage did not return credential preflight counts. Verify the Worker version before activation.',
			)
		console.log(JSON.stringify(result))
		return
	}
	console.log(
		JSON.stringify(
			await request({
				orgId: input.orgId,
				...(input.mode === 'apply' ? { apply: true } : {}),
				...(input.mode === 'verify' ? { verify: true } : {}),
			}),
		),
	)
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			url: { type: 'string' },
			org: { type: 'string' },
			apply: { type: 'boolean' },
			verify: { type: 'boolean' },
			coverage: { type: 'boolean' },
			activate: { type: 'boolean' },
			'activate-all-verified': { type: 'boolean' },
			'auth-retry-seconds': { type: 'string', default: '0' },
		},
	})
	const cookieSecret = process.env.COOKIE_SECRET
	const modes = (
		[
			values.apply && 'apply',
			values.verify && 'verify',
			values.coverage && 'coverage',
			values.activate && 'activate',
			values['activate-all-verified'] && 'activate_all_verified',
		] as const
	).filter((mode) => typeof mode === 'string')
	if (
		!values.url ||
		!cookieSecret ||
		modes.length > 1 ||
		(!values.org && (!modes[0] || values.apply || values.verify)) ||
		(values.activate && !values.org) ||
		(values['activate-all-verified'] && values.org)
	) {
		throw new Error(
			'Set COOKIE_SECRET and pass --url URL --org ID [--apply | --verify], or use --coverage | --activate | --activate-all-verified.',
		)
	}
	await runUnifiedPermissions({
		url: values.url,
		cookieSecret,
		orgId: values.org,
		authRetrySeconds: Number(values['auth-retry-seconds']),
		mode: modes[0] ?? 'dry_run',
	})
}
