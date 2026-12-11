import { packagePreviewIdPattern } from '@kody-internal/shared/package-app-host-label.ts'

export const previewPathPrefix = '/-/previews/'
export const previewPassQueryParam = '__kody_preview_pass'

export function parseInlinePreviewPath(pathname: string) {
	if (!pathname.startsWith(previewPathPrefix)) return null
	const [id, ...path] = pathname.slice(previewPathPrefix.length).split('/')
	return id && packagePreviewIdPattern.test(id)
		? { id, assetPath: `/${path.join('/')}` }
		: null
}

export function buildPreviewUrl(input: {
	previewId: string
	hostLabel: string
	appOrigin: string
	packageAppOrigin: string | null
}) {
	if (!input.packageAppOrigin)
		return new URL(`${previewPathPrefix}${input.previewId}/`, input.appOrigin)
	const url = new URL(input.packageAppOrigin)
	url.hostname = `${input.hostLabel}.${url.hostname}`
	return url
}
