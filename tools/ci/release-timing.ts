// Only these labels, elapsed time and the outcome go into release logs.
// No upstream bodies, credentials, paths, error objects or fixture names.
type Phase =
	| 'stack'
	| 'upload'
	| 'promote-platform'
	| 'promote-runtime'
	| 'promote-origin'
	| 'origin-ready'
	| 'fixture'
	| 'sign-in'
	| 'connect-mcp'
	| 'list'
	| 'save-dependency'
	| 'save-importer'
	| 'mint'
	| 'close'
	| 'probe-mcp'
	| 'probe-api'

export async function measureRelease<T>(
	phase: Phase,
	work: () => T | Promise<T>,
	valid: (result: T) => boolean = () => true,
): Promise<T> {
	const start = performance.now()
	let ok = false
	try {
		const result = await work()
		ok = valid(result)
		return result
	} finally {
		// Unit tests deliberately fail these probes in Actions too. Only the
		// candidate and rehearsal steps opt in to recording release timings.
		if (process.env.KODY_RELEASE_TIMING === '1')
			console.log(
				'KODY_RELEASE_PHASE ' +
					JSON.stringify({
						phase,
						ms: Math.round(performance.now() - start),
						ok,
					}),
			)
	}
}
