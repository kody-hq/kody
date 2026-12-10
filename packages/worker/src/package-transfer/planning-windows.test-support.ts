import { expect, vi } from 'vitest'
import {
	backgroundTransferStagingTtlSeconds,
	packageTransferPlanningWindows,
} from './planning-windows.ts'
import { runPackageTransfer } from './run.ts'

export async function expectWindowedDryRunToMatch(
	input: Parameters<typeof runPackageTransfer>[0],
) {
	const singleWindow = await runPackageTransfer({
		...input,
		stagingTtlSeconds: backgroundTransferStagingTtlSeconds,
		background: {
			deadline: Date.now() + 600_000,
			checkpoint: async (_name, work) => await work(),
		},
	})
	vi.useFakeTimers({ shouldAdvanceTime: true })
	try {
		const startedAt = Date.now()
		const windows = packageTransferPlanningWindows(
			startedAt,
			backgroundTransferStagingTtlSeconds * 1_000,
		)
		const windowMs = windows.deadline - startedAt
		let checkpointCount = 0
		const windowed = await runPackageTransfer({
			...input,
			stagingTtlSeconds: backgroundTransferStagingTtlSeconds,
			background: {
				get deadline() {
					return windows.deadline
				},
				clock: windows.clock,
				checkpoint: async (_name, work) => {
					checkpointCount += 1
					if (checkpointCount === 1)
						await vi.advanceTimersByTimeAsync(windowMs - 1_000)
					if (checkpointCount === 2) await vi.advanceTimersByTimeAsync(2_000)
					const completed = await work()
					windows.checkpointCompleted()
					return completed
				},
			},
		})
		expect(Date.now() - startedAt).toBeGreaterThan(windowMs)
		const stableSummary = ({ summary }: typeof windowed) => ({
			...summary,
			package_releases: summary.package_releases?.map((release) => {
				if ('failure' in release.staging) return release
				const {
					ref: _ref,
					expires_at: _expiresAt,
					...staging
				} = release.staging
				return { ...release, staging }
			}),
		})
		expect(stableSummary(windowed)).toEqual(stableSummary(singleWindow))
		expect(windowed.fingerprint).toBe(singleWindow.fingerprint)
		expect(windowed.refusals).toEqual(singleWindow.refusals)
		expect(windowed.applied).toBe(false)
		expect(singleWindow.sourceReferenceScan?.scanned).toBeGreaterThan(0)
		expect(windowed.sourceReferenceScan).toEqual(
			singleWindow.sourceReferenceScan,
		)
		expect(windowed.credentialUse).toEqual(singleWindow.credentialUse)
	} finally {
		vi.useRealTimers()
	}
}
