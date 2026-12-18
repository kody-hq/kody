const siteId = 'YOUR-KODY-PACKAGE-ID'

// oxlint-disable-next-line import/no-default-export
export default function canBuild(task) {
	return (
		task?.version === 1 &&
		task.packageId === siteId &&
		task.assetDirectory === 'dist'
	)
}
