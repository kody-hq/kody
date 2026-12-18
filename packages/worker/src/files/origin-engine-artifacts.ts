const originEnginePathPrefix = '/_kody/engines/'

export function workbookEngineArtifactPath(digest: string) {
	return `${originEnginePathPrefix}workbook-engine-${digest}.js`
}

export function presentationEngineArtifactPath(digest: string) {
	return `${originEnginePathPrefix}presentation-engine-${digest}.js`
}
