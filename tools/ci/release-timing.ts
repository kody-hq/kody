// Only these labels, elapsed time and the outcome go into release logs.
// No upstream bodies, credentials, paths, error objects or fixture names.
type Phase =
	| 'stack'
	| 'upload'
	| 'promote-platform'
	| 'promote-runtime'
	| 'promote-origin'
	| 'fixture'
	| 'sign-in'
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
		if (
			process.env.GITHUB_ACTIONS === 'true' ||
			process.env.KODY_RELEASE_TIMING === '1'
		)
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
