import { createFileRoute } from '@tanstack/react-router'
import { createElement } from 'react'
import { staticDocumentHead } from '../components/document-head.ts'
import { desktopDownloadHttp } from '#start/server/protocol-handlers'
import { loadDesktopDownloadPage } from '#start/server/desktop-download-page'
import { DesktopDownloadPage } from '../pages/desktop-download.tsx'

export const Route = createFileRoute('/download')({
	server: {
		handlers: { GET: desktopDownloadHttp, HEAD: desktopDownloadHttp },
	},
	staticData: { documentNavigation: true, sessionVerification: 'public' },
	head: staticDocumentHead('desktopDownload'),
	preload: false,
	loaderDeps: ({ search }) => search,
	loader: ({ location }) =>
		loadDesktopDownloadPage({ data: location.searchStr }),
	component: Page,
})

function Page() {
	return createElement(DesktopDownloadPage, { data: Route.useLoaderData() })
}
