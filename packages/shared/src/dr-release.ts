export const servingWorkers = [
	'kody-production',
	'kody-runtime',
	'kody-platform',
	'kody-jobs',
	'kody-highlight',
	'kody-push-queue',
	'kody-package-app-front',
	'kody-app-state',
] as const
export type ServingWorker = (typeof servingWorkers)[number]
export type Fleet = Record<ServingWorker, string>
export const front = 'kody-package-app-front'
export const runtime = 'kody-runtime'
export const releasePrefix = 'dr-worker-releases/v1/'
export const versionPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
export type Release = {
	commit: string
	versions: Fleet
	migrations: Fleet
	schema: string
	secrets: string
	previousKeySecrets?: string
	// Exact version observed calling this release's runtime before front deploy.
	verifiedPreviousFront?: string
}

export function assertRollbackRuntimeCompatibility(input: {
	target: Release
	source: Release
	live: Fleet
	servingFront: boolean
	records: ReadonlyArray<Release>
}) {
	const { target, source, live, servingFront, records } = input
	if (
		!records.some(
			(record) =>
				record.versions[front] === target.versions[front] &&
				record.versions[runtime] === target.versions[runtime],
		)
	)
		throw new Error('Target front and runtime were never recorded together.')
	if (!servingFront || live[runtime] === target.versions[runtime]) return
	if (
		!records.some(
			(record) =>
				record.versions[runtime] === live[runtime] &&
				record.versions[front] === target.versions[front],
		) &&
		!(
			source.versions[runtime] === live[runtime] &&
			source.verifiedPreviousFront === target.versions[front]
		)
	)
		throw new Error(
			'No verified call from the target front to the current runtime.',
		)
}

export function rollbackOrder(servingFront: boolean): Array<ServingWorker> {
	if (!servingFront) return [...servingWorkers]
	return [
		'kody-production',
		front,
		...servingWorkers.filter(
			(name) => name !== 'kody-production' && name !== front,
		),
	]
}

export function planRollback(
	records: Array<Release>,
	live: Fleet,
	servingFront: boolean,
) {
	const order = rollbackOrder(servingFront)
	// A retry can only advance a prefix of this exact transition. Never
	// select a newer release just because a previous rollback succeeded.
	for (const [index, source] of records.entries()) {
		const target = records
			.slice(index + 1)
			.find((entry) =>
				order.some((name) => entry.versions[name] !== source.versions[name]),
			)
		if (!target) break
		const changed = order.filter(
			(name) => target.versions[name] !== source.versions[name],
		)
		const next = changed.findIndex(
			(name) => live[name] !== target.versions[name],
		)
		if (next < 0) continue
		const remaining = changed.slice(next)
		if (
			order.some(
				(name) =>
					live[name] !==
					(remaining.includes(name)
						? source.versions[name]
						: target.versions[name]),
			)
		)
			continue
		for (const entry of records.slice(0, records.indexOf(target) + 1)) {
			if (
				order.some((name) => entry.migrations[name] !== target.migrations[name])
			)
				throw new Error('Durable Object class lifecycle changed.')
			if (entry.schema !== target.schema)
				throw new Error('Non-additive or unverified D1 migration.')
			if (
				entry.secrets !== target.secrets &&
				entry.previousKeySecrets !== target.secrets &&
				entry.secrets !== target.previousKeySecrets
			)
				throw new Error('Worker secret rotation detected.')
		}
		assertRollbackRuntimeCompatibility({
			target,
			source,
			live,
			servingFront,
			records,
		})
		return { live, target, remaining, servingFront }
	}
	throw new Error(
		'No older verified target for this live fleet or partial rollback.',
	)
}

export function cloudflare(
	account: string,
	token: string,
	fetcher: typeof fetch = fetch,
) {
	if (!token || !account) throw new Error('Worker API credentials are missing.')
	async function request<T>(path: string, body?: unknown): Promise<T> {
		const response = await fetcher(
			'https://api.cloudflare.com/client/v4' + path,
			{
				method: body ? 'POST' : 'GET',
				redirect: 'error',
				headers: {
					authorization: 'Bearer ' + token,
					'content-type': 'application/json',
				},
				body: body ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(15000),
			},
		)
		if (!response.ok)
			throw new Error('Cloudflare request failed for ' + path.split('/').at(-2))
		const data = (await response.json()) as { success: boolean; result: T }
		if (data.success !== true || !data.result)
			throw new Error('Cloudflare rejected the Worker operation.')
		return data.result
	}
	const workerPath = (name: ServingWorker) =>
		'/accounts/' + account + '/workers/scripts/' + name
	async function version(name: ServingWorker) {
		const result = await request<{
			deployments: Array<{
				versions: Array<{ percentage: number; version_id: string }>
			}>
		}>(workerPath(name) + '/deployments')
		const versions = result.deployments[0]?.versions
		if (
			versions?.length !== 1 ||
			versions[0]?.percentage !== 100 ||
			!versionPattern.test(versions[0].version_id)
		)
			throw new Error('Expected one live version at 100% for ' + name)
		return versions[0].version_id
	}
	async function fleet(read: (name: ServingWorker) => Promise<string>) {
		return Object.fromEntries(
			await Promise.all(
				servingWorkers.map(async (name) => [name, await read(name)]),
			),
		) as Fleet
	}
	return {
		request,
		workerPath,
		version,
		versions: () => fleet(version),
		migrations: () =>
			fleet(async (name) => {
				const service = await request<{
					default_environment: { script: { migration_tag?: string } }
				}>('/accounts/' + account + '/workers/services/' + name)
				return service.default_environment.script.migration_tag ?? 'none'
			}),
	}
}
