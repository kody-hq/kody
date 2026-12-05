type OriginRange = { min: number; max: number }

export type FleetCompatibility = {
	origin: number
	platform: OriginRange
	runtime: OriginRange
}

export const originCompatibilityPrefix = 'kody-fleet-v1:'

export const fleetCompatibility: FleetCompatibility = {
	origin: 1,
	platform: { min: 1, max: 1 },
	runtime: { min: 1, max: 1 },
}

export function fleetUploadMessage(commit: string) {
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Invalid release commit.')
	const { origin, platform, runtime } = fleetCompatibility
	return `${originCompatibilityPrefix}${commit}:${origin}:${platform.min}-${platform.max}:${runtime.min}-${runtime.max}`
}

export function readFleetUploadMessage(message: unknown) {
	if (
		typeof message !== 'string' ||
		!message.startsWith(originCompatibilityPrefix)
	)
		return null
	const match = /^([0-9a-f]{40}):(\d+):(\d+)-(\d+):(\d+)-(\d+)$/.exec(
		message.slice(originCompatibilityPrefix.length),
	)
	if (!match) throw new Error('Invalid Worker fleet compatibility annotation.')
	const [, commit, origin, platformMin, platformMax, runtimeMin, runtimeMax] =
		match
	return {
		commit,
		origin: Number(origin),
		platform: { min: Number(platformMin), max: Number(platformMax) },
		runtime: { min: Number(runtimeMin), max: Number(runtimeMax) },
	}
}

export function assertWorkerTupleCompatibility(
	liveOrigin: number,
	staged: FleetCompatibility,
) {
	if (!Number.isSafeInteger(liveOrigin) || liveOrigin < 1) {
		throw new Error('Invalid live origin protocol epoch.')
	}
	if (!Number.isSafeInteger(staged.origin) || staged.origin < 1) {
		throw new Error('Invalid staged origin protocol epoch.')
	}
	for (const callee of ['platform', 'runtime'] as const) {
		const { min, max } = staged[callee]
		if (
			!Number.isSafeInteger(min) ||
			!Number.isSafeInteger(max) ||
			min < 1 ||
			min > max
		) {
			throw new Error(`Invalid origin compatibility range for ${callee}.`)
		}
		for (const [name, epoch] of [
			['live', liveOrigin],
			['staged', staged.origin],
		] as const) {
			if (epoch < min || epoch > max) {
				throw new Error(
					`Staged ${callee} does not support the ${name} origin protocol epoch ${epoch} (declares ${min}–${max}).`,
				)
			}
		}
	}
}
