/**
 * `loadPackageManifestsBySourceIds` for a test that mocks
 * `#worker/package-registry/source.ts`: answers each source id from the
 * test's single-manifest loader, a failure staying with its own id.
 */
export function loadManifestsOneByOne<Manifest>(
	loadOne: (input: { sourceId: string }) => Promise<Manifest>,
) {
	return async (input: { sourceIds: ReadonlyArray<string> }) => {
		const sourceIds = [...new Set(input.sourceIds)]
		const settled = await Promise.allSettled(
			sourceIds.map((sourceId) => loadOne({ ...input, sourceId })),
		)
		return new Map(
			sourceIds.map((sourceId, index) => [sourceId, settled[index]!]),
		)
	}
}
