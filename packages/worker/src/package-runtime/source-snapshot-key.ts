export const sourceSnapshotVersion = 1
const sourceSnapshotPrefix = 'source-snapshot'

export function buildPublishedSourceSnapshotKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${sourceSnapshotPrefix}:v${sourceSnapshotVersion}:${input.sourceId}:${input.publishedCommit}`
}
