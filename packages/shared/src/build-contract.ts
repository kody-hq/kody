// The provider protocol can evolve independently of the bundle format.
// This part of a request can cross a workflow checkpoint. Never include keys.
export type BuildRequestV1 = {
	version: 1
	packageId: string
	commit: string
	assetDirectory: string | null
	targetsSha256: string
}

export function buildTargetKey(target: {
	kind: string
	bundleKind: string
	artifactName?: string | null
	entryPoint: string
}) {
	return JSON.stringify([
		target.kind,
		target.bundleKind,
		target.artifactName ?? null,
		target.entryPoint,
	])
}

export function targetManifest(
	targets: ReadonlyArray<Parameters<typeof buildTargetKey>[0]>,
) {
	return JSON.stringify(targets.map(buildTargetKey).sort())
}
export function checkBuildRequest(
	value: unknown,
	job: {
		packageId: string
		commit: string
		assetDirectory?: string | null
	},
): asserts value is BuildRequestV1 {
	const request = value as Partial<BuildRequestV1> | null
	if (
		!request ||
		request.version !== 1 ||
		request.packageId !== job.packageId ||
		request.commit !== job.commit ||
		request.assetDirectory !== (job.assetDirectory ?? null) ||
		typeof request.targetsSha256 !== 'string' ||
		!/^[a-f0-9]{64}$/.test(request.targetsSha256)
	)
		throw new Error('Unsupported or mismatched Kody build request.')
}
