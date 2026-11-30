import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test } from 'vitest'
import {
	__testOnlyCreateInitialProgress,
	runDrExportWatchdogTick,
} from '#worker/dr/exporter.ts'
import { stagingSummaryKey } from '@kody-internal/shared/backup-staging.ts'
import type { DrBackupS3Client } from '#worker/dr/backup-s3.ts'

export function registerDrExporterWatchdogTest({
	s3Env,
	at,
	createMemoryS3,
}: {
	s3Env: object
	at: (time: string) => Date
	createMemoryS3: () => { client: DrBackupS3Client }
}) {
	const day = '2026-07-23'
	const progressKey = `staging/${day}/exporter/progress.json`
	const env = s3Env as unknown as Env
	const now = at('06:15')
	const watchdog = (client: DrBackupS3Client) =>
		runEdge(runDrExportWatchdogTick({ env, now, s3: client }))

	test('watchdog passes on a written summary and fails loudly on incomplete or stranded nights', async () => {
		expect(
			await runEdge(
				runDrExportWatchdogTick({
					env: { DR_EXPORT_ENABLED: 'false' } as unknown as Env,
					now,
				}),
			),
		).toMatchObject({ skipped: true, reason: 'not-configured' })

		const complete = createMemoryS3()
		await runEdge(complete.client.put(stagingSummaryKey(day), '{}'))
		expect(await watchdog(complete.client)).toMatchObject({
			day,
			summaryPresent: true,
		})

		const incomplete = createMemoryS3()
		await runEdge(
			incomplete.client.put(
				progressKey,
				JSON.stringify({
					...__testOnlyCreateInitialProgress(day, at('00:30')),
					phase: 'artifacts',
				}),
			),
		)
		await expect(watchdog(incomplete.client)).rejects.toThrow(
			/summary missing for 2026-07-23.*phase=artifacts/,
		)

		const deferred = createMemoryS3()
		const activeOlder = {
			...__testOnlyCreateInitialProgress('2026-07-22', at('00:30')),
			leaseExpiresAt: null,
			advancedAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
			revision: 12,
		}
		await runEdge(
			deferred.client.put(
				'staging/2026-07-22/exporter/progress.json',
				JSON.stringify(activeOlder),
			),
		)
		expect(await watchdog(deferred.client)).toMatchObject({
			day,
			skipped: false,
			summaryPresent: false,
			reason: 'deferred-for-older-stranded',
		})

		const lagging = createMemoryS3()
		await runEdge(
			lagging.client.put(
				'staging/2026-07-21/exporter/progress.json',
				JSON.stringify({
					...__testOnlyCreateInitialProgress('2026-07-21', at('00:30')),
					leaseExpiresAt: null,
					advancedAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
					revision: 20,
				}),
			),
		)
		await expect(watchdog(lagging.client)).rejects.toThrow(
			/DR staging lag: oldest stranded day 2026-07-21 is 2 UTC days behind 2026-07-23/,
		)

		const staleOlder = createMemoryS3()
		const staleProgress = {
			...__testOnlyCreateInitialProgress('2026-07-22', at('00:30')),
			leaseExpiresAt: null,
			advancedAt: new Date(now.getTime() - 3 * 60 * 60_000).toISOString(),
			revision: 3,
		}
		await runEdge(
			staleOlder.client.put(
				'staging/2026-07-22/exporter/progress.json',
				JSON.stringify(staleProgress),
			),
		)
		await expect(watchdog(staleOlder.client)).rejects.toThrow(
			/catch-up is stuck.*2026-07-22/,
		)

		const stranded = createMemoryS3()
		await runEdge(stranded.client.put(stagingSummaryKey(day), '{}'))
		await runEdge(
			stranded.client.put(
				'staging/2026-07-22/exporter/progress.json',
				JSON.stringify(staleProgress),
			),
		)
		await runEdge(
			stranded.client.put(
				'staging/2026-07-21/exporter/progress.json',
				JSON.stringify({
					...staleProgress,
					day: '2026-07-21',
				}),
			),
		)
		await expect(watchdog(stranded.client)).rejects.toThrow(
			/catch-up is stuck.*2026-07-21, 2026-07-22/,
		)
	})
}
