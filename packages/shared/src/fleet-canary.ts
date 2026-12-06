export const fleetCanaryResult = 'kody-fleet-canary-ok'
export const fleetCanaryImportPattern = /^kody:@[\w-]+\/[\w./-]+$/

export function fleetImportCanaryCode(specifier: string) {
	if (!fleetCanaryImportPattern.test(specifier)) {
		throw new Error(
			'A saved Kody package import is required for the execute canary.',
		)
	}
	return `import * as canary from ${JSON.stringify(specifier)}; export default () => Object.keys(canary).length > 0 ? ${JSON.stringify(fleetCanaryResult)} : null`
}

export function passesFleetImportCanary(result: unknown) {
	const outcome = result as {
		isError?: boolean
		structuredContent?: { result?: unknown }
	} | null
	return (
		outcome?.isError === false &&
		outcome.structuredContent?.result === fleetCanaryResult
	)
}

export function passesFleetScopedCanary(result: unknown) {
	return Array.isArray(
		(result as { integrations?: unknown } | null)?.integrations,
	)
}
