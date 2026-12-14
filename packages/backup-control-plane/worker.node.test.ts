import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, vi } from 'vitest'
import { parseJsonc } from '../../tools/ci/resource-utils.ts'
import { environment } from './backup-control-plane-test-support.ts'
import { sealRecentCompleteDays } from './seal-full-backup.ts'
import worker, { SEAL_CRON } from './worker.ts'

vi.mock('@sentry/cloudflare', () => ({
	withSentry: (_options: unknown, handler: unknown) => handler,
}))
vi.mock('./seal-full-backup.ts', () => ({
	sealRecentCompleteDays: vi.fn(),
}))

test('the configured quarter-hour trigger runs the existing full seal scan', async () => {
	const config = parseJsonc<{ triggers: { crons: Array<string> } }>(
		readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8'),
	)
	assert.deepEqual(config.triggers.crons, ['*/15 * * * *'])
	assert.equal(SEAL_CRON, config.triggers.crons[0])
	const time = new Date('2026-07-22T09:15:00.000Z')
	const env = environment()
	await worker.scheduled!(
		{ cron: SEAL_CRON, scheduledTime: time.getTime() } as ScheduledController,
		env,
		{} as ExecutionContext,
	)
	assert.deepEqual(vi.mocked(sealRecentCompleteDays).mock.calls, [[env, time]])
})
