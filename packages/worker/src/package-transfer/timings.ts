export function createPackageTransferTimings() {
	const phases: Array<{
		phase: string
		package_id?: string
		start: number
		end?: number
	}> = []
	function start(phase: string, packageId?: string) {
		const entry: (typeof phases)[number] = {
			phase,
			...(packageId !== undefined && { package_id: packageId }),
			start: Date.now(),
		}
		phases.push(entry)
		return () => {
			entry.end = Date.now()
		}
	}
	return {
		start,
		async measure<T>(
			phase: string,
			call: () => Promise<T>,
			packageId?: string,
		) {
			const stop = start(phase, packageId)
			try {
				return await call()
			} finally {
				stop()
			}
		},
		report() {
			const now = Date.now()
			return phases.map(({ start, end, ...phase }) => ({
				...phase,
				elapsed_ms: Math.max(0, (end ?? now) - start),
				completed: end !== undefined,
			}))
		},
	}
}
export type PackageTransferTimings = ReturnType<
	typeof createPackageTransferTimings
>
