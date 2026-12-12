import { Buffer } from 'node:buffer'

export function logOrgTransferPhase(
	phase: string,
	counts: Record<string, number> = {},
) {
	console.info(
		JSON.stringify({ message: 'org transfer apply', phase, ...counts }),
	)
}

export function observeOrgTransferStep<T>(
	step: string,
	work: () => Promise<T>,
): () => Promise<T> {
	return async () => {
		logOrgTransferPhase(`step start: ${step}`)
		const started = Date.now()
		const result = await work()
		logOrgTransferPhase(`step result: ${step}`, {
			durationMs: Date.now() - started,
			payloadBytes: Buffer.byteLength(JSON.stringify(result) ?? ''),
		})
		return result
	}
}
