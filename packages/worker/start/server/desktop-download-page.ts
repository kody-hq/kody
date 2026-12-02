import { createServerFn } from '@tanstack/react-start'
import type { DesktopDownloadChoice } from '#app/desktop-download.ts'

export type DesktopDownloadPageData = DesktopDownloadChoice & {
	/** Chromium sends `Sec-CH-UA`, so its page waits for the architecture hint. */
	clientHints: boolean
}

export const loadDesktopDownloadPage = createServerFn({ method: 'GET' })
	.validator((search: unknown) => {
		if (typeof search !== 'string') throw new Error('Invalid download search')
		return search
	})
	.handler(async ({ data: search }): Promise<DesktopDownloadPageData> => {
		const [{ getRequest, setResponseHeader }, { desktopDownloadChoice }] =
			await Promise.all([
				import('@tanstack/react-start/server'),
				import('#app/desktop-download.ts'),
			])
		const request = getRequest()
		const params = new URLSearchParams(search)
		setResponseHeader('Cache-Control', 'private, no-store')
		setResponseHeader('Vary', 'User-Agent, Sec-CH-UA')
		return {
			...desktopDownloadChoice({
				userAgent: request.headers.get('user-agent'),
				platform: params.get('platform') ?? params.get('os'),
				arch: params.get('arch'),
			}),
			clientHints: request.headers.has('sec-ch-ua'),
		}
	})
