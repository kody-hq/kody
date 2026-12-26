/** @jsxImportSource @emotion/react */
import {
	WorkspaceFileStatus,
	WorkspaceFileStatusPane,
} from '../workspace-file-status.tsx'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'
import { Component, lazy, Suspense, type ReactNode } from 'react'
import { fileViewerKind } from '#universal/file-viewers.ts'
import { fileAssetUrl } from '#universal/file-assets.ts'
const ImageViewer = lazy(() =>
	import('../image-viewer.tsx').then((module) => ({
		default: module.ImageViewer,
	})),
)
const ZipViewer = lazy(() => import('./zip-file-viewer.tsx'))
const JsonViewer = lazy(() => import('./json-file-viewer.tsx'))
const NativeViewer = lazy(() => import('./native-file-viewer.tsx'))
const DocxViewer = lazy(() =>
	import('./office-file-viewer.tsx').then((module) => ({
		default: module.DocxViewer,
	})),
)
const XlsxViewer = lazy(() =>
	import('./office-file-viewer.tsx').then((module) => ({
		default: module.XlsxViewer,
	})),
)
const PptxViewer = lazy(() =>
	import('./office-file-viewer.tsx').then((module) => ({
		default: module.PptxViewer,
	})),
)
class PreviewBoundary extends Component<
	{ children: ReactNode; download: string; pane: boolean },
	{ failed: boolean }
> {
	state = { failed: false }
	static getDerivedStateFromError() {
		return { failed: true }
	}
	render() {
		return (
			<WorkspaceFileStatusPane value={this.props.pane}>
				{this.state.failed ? (
					<WorkspaceFileStatus
						message="Could not preview this file."
						action={{ label: 'Download', href: this.props.download }}
					/>
				) : (
					this.props.children
				)}
			</WorkspaceFileStatusPane>
		)
	}
}
export function FileViewer({
	orgSlug,
	fileId,
	revisionId,
	name,
	mediaType,
	inline = false,
	content,
	assetUrl,
	hideDownload = false,
}: {
	orgSlug: string
	fileId: string
	revisionId: string | null
	name: string
	mediaType: string
	inline?: boolean
	content?: string
	assetUrl?: string
	/**
	 * The surrounding page already has the download action, so a working
	 * preview does not repeat it. Failed previews still offer the download.
	 */
	hideDownload?: boolean
}) {
	const kind = fileViewerKind(name, mediaType)
	const src = assetUrl ?? fileAssetUrl(orgSlug, fileId, revisionId),
		download = assetUrl
			? withDownloadParam(assetUrl)
			: fileAssetUrl(orgSlug, fileId, revisionId, true)
	const props = { src, name, download, inline, orgSlug }
	return (
		<PreviewBoundary key={src} download={download} pane={!inline}>
			<Suspense fallback={<LoadingIndicator label="Loading preview…" />}>
				{!kind ? (
					<WorkspaceFileStatus
						message="This file type has no preview."
						action={{ label: 'Download', href: download }}
					/>
				) : kind === 'image' ? (
					<ImageViewer name={name} src={src} download={download} />
				) : kind === 'zip' ? (
					<ZipViewer {...props} hideDownload={hideDownload} />
				) : kind === 'json' ? (
					<JsonViewer
						{...props}
						content={content}
						hideDownload={hideDownload}
					/>
				) : kind === 'docx' ? (
					<DocxViewer {...props} />
				) : kind === 'xlsx' ? (
					<XlsxViewer {...props} />
				) : kind === 'pptx' ? (
					<PptxViewer {...props} />
				) : (
					<NativeViewer {...props} kind={kind} />
				)}
			</Suspense>
		</PreviewBoundary>
	)
}

function withDownloadParam(assetUrl: string) {
	const base = 'https://kody.local'
	const url = new URL(assetUrl, base)
	url.searchParams.set('download', 'true')
	return url.origin === base
		? `${url.pathname}${url.search}${url.hash}`
		: url.href
}
