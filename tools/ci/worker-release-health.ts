import { appendFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { runRegionalHealthCheck } from './regional-health-check.ts'

type HealthTarget = { url: string; expectedCommit: string }

export async function checkWorkerReleaseHealth(
	targets: Record<'origin' | 'platform' | 'runtime', HealthTarget>,
	{
		fetchImpl = fetch,
		pause = wait,
		checkRegions = runRegionalHealthCheck,
		summaryPath = process.env.GITHUB_STEP_SUMMARY,
	}: {
		fetchImpl?: typeof fetch
		pause?: (ms: number) => Promise<void>
		checkRegions?: typeof runRegionalHealthCheck
		summaryPath?: string
	} = {},
) {
	const endpoints = [
		['origin', '/health'],
		['platform', '/__platform/health'],
		['runtime', '/__runtime/health'],
	] as const
	const checks = await Promise.allSettled(
		endpoints.map(async ([worker, endpoint]) => {
			const { url, expectedCommit } = targets[worker]
			const healthUrl = new URL(endpoint, url)
			let failure: unknown
			for (let attempt = 1; attempt <= 20; attempt++) {
				try {
					const response = await fetchImpl(healthUrl, {
						headers: { accept: 'application/json' },
						signal: AbortSignal.timeout(10_000),
					})
					if (!response.ok) throw new Error(`HTTP ${response.status}`)
					const body = (await response.json()) as {
						ok?: unknown
						status?: unknown
						cookieSecretConfigured?: unknown
						commitSha?: unknown
					} | null
					if (worker === 'origin' ? body?.ok !== true : body?.status !== 'ok')
						throw new Error('Health response did not report a healthy Worker.')
					if (worker !== 'origin' && body?.cookieSecretConfigured !== true)
						throw new Error(
							'Health response did not confirm the cookie secret.',
						)
					if (body?.commitSha !== expectedCommit) {
						throw new Error(
							`Expected healthy commit ${expectedCommit}; received ${typeof body?.commitSha === 'string' ? body.commitSha : 'no commit SHA'}.`,
						)
					}
					console.log(`${worker} health check passed at ${expectedCommit}.`)
					return
				} catch (error) {
					failure = error
					if (attempt < 20) await pause(3_000)
				}
			}
			throw new Error(
				`${worker} health check failed after 20 attempts: ${healthUrl}`,
				{
					cause: failure,
				},
			)
		}),
	)
	const failures = checks.flatMap((check) =>
		check.status === 'rejected' ? [check.reason] : [],
	)
	if (failures.length)
		throw new AggregateError(
			failures,
			'Production Worker health checks failed.',
		)

	const outcome = await checkRegions({
		url: new URL('/health', targets.origin.url).href,
		expectedCommitSha: targets.origin.expectedCommit,
		windowMs: 150_000,
		log: (line) => console.log(line),
	})
	if (summaryPath) {
		const rows = outcome.lines
			.filter((line) => !line.startsWith('::'))
			.join('\n')
		await appendFile(
			summaryPath,
			`### Regional health check\n\n\`\`\`\n${rows}\n\`\`\`\n`,
		)
	}
	if (outcome.exitCode !== 0) throw new Error('Regional health check failed.')
}
