export const publishBuilderDiscoveryPath =
	'/v1/publish-builders/v3/current.json'
export const publishBuilderDigestPattern = /^[a-f0-9]{64}$/

export function publishBuilderArtifactPath(digest: string) {
	return `/v1/publish-builders/v3/${digest}.bin`
}
