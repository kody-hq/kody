import { css } from '@tokenami/css'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { useRef, useState } from 'react'
import type {
	PresentationAudienceData,
	readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'
import {
	presentationMediaStateSchema,
	type PresentationMediaState,
} from '#universal/presentation-session.ts'
import { htmlPreviewPath } from '#universal/html-preview.ts'

import {
	hyperframesVendorPath,
	hyperframesVendorFiles,
} from '#universal/hyperframes-vendor.ts'

function loadVendorScripts() {
	return Promise.all(
		hyperframesVendorFiles.map(async (name) => {
			const response = await fetch(hyperframesVendorPath + name)
			if (!response.ok) throw new Error('HyperFrames is unavailable.')
			return response.text()
		}),
	)
}

type PlaybackPosition = {
	index: number
	fragment: number
	slideId: string
	revealId: string
	locked: boolean
}

const presenterThemeProperties = [
	'--color-background',
	'--color-surface',
	'--color-text',
	'--color-text-muted',
	'--color-border',
	'--color-primary',
	'--color-on-primary',
	'--color-warning-text',
	'--color-danger',
	'--font-family',
] as const

function presenterTheme() {
	const style = getComputedStyle(document.documentElement)
	return Object.fromEntries(
		presenterThemeProperties.map((key) => [
			key,
			style.getPropertyValue(key).trim(),
		]),
	)
}

export function HyperframesPlayback({
	orgSlug,
	content,
	initial,
	onPosition,
	slides,
	muted,
	onMedia,
	remoteMedia,
	mediaElapsedMs,
	data,
	thumbnail = false,
	printPreview = false,
	onFrameReady,
	onFrameError,
}: {
	orgSlug: string
	content: string
	initial: PlaybackPosition
	onPosition: (index: number, fragment: number) => void
	slides?: ReturnType<typeof readWorkspacePresentation>['slides']
	muted: boolean
	onMedia?: (media: PresentationMediaState) => void
	remoteMedia?: PresentationMediaState
	mediaElapsedMs?: number
	thumbnail?: boolean
	printPreview?: boolean
	onFrameReady?: () => void
	onFrameError?: () => void
	data?: PresentationAudienceData
}) {
	const [error, setError] = useState(false)
	const frame = useRef<HTMLIFrameElement>(null)
	const init = useRef(initial)
	init.current = initial
	const serializedData = JSON.stringify(data ?? {})
	const dataRef = useRef(serializedData)
	dataRef.current = serializedData
	useExternalInstanceSync(() => {
		frame.current?.contentWindow?.postMessage(
			{
				type: 'deck-data',
				values: JSON.parse(serializedData),
			},
			location.origin,
		)
	}, [serializedData])
	const media = {
		type: 'media',
		muted,
		report: Boolean(onMedia),
		remote: remoteMedia,
		elapsed: mediaElapsedMs,
	}
	const mediaRef = useRef(media)
	mediaRef.current = media
	const report = useRef(onMedia)
	report.current = onMedia
	const reportPosition = useRef(onPosition)
	reportPosition.current = onPosition
	const frameReady = useRef(onFrameReady)
	frameReady.current = onFrameReady
	useExternalInstanceSync(() => {
		frame.current?.contentWindow?.postMessage(
			{
				type: 'media',
				muted,
				report: Boolean(onMedia),
				remote: remoteMedia,
				elapsed: mediaElapsedMs,
			},
			location.origin,
		)
	}, [muted, onMedia, remoteMedia, mediaElapsedMs])
	useResourceLifetime(() => {
		function receiveMedia(event: MessageEvent) {
			if (
				event.origin !== location.origin ||
				event.source !== frame.current?.contentWindow
			)
				return
			if (event.data?.type === 'hyperframes-media') {
				const parsed = presentationMediaStateSchema.safeParse(event.data.media)
				if (parsed.success) report.current?.(parsed.data)
			} else if (event.data?.type === 'hyperframes-frame-ready') {
				if (event.data.revealId === init.current.revealId)
					frameReady.current?.()
			} else if (
				event.data?.type === 'hyperframes-position' &&
				event.data.fromSlideId === init.current.slideId &&
				event.data.fromRevealId === init.current.revealId &&
				Number.isInteger(event.data.index) &&
				Number.isInteger(event.data.fragment)
			) {
				reportPosition.current(event.data.index, event.data.fragment)
			}
		}
		const view = frame.current?.ownerDocument.defaultView
		view?.addEventListener('message', receiveMedia)
		return () => view?.removeEventListener('message', receiveMedia)
	}, [])
	useExternalInstanceSync(() => {
		frame.current?.contentWindow?.postMessage(
			{
				type: 'position',
				index: initial.index,
				fragment: initial.fragment,
				slideId: initial.slideId,
				revealId: initial.revealId,
				locked: initial.locked,
			},
			location.origin,
		)
	}, [
		initial.index,
		initial.fragment,
		initial.slideId,
		initial.revealId,
		initial.locked,
	])
	useResourceLifetime(() => {
		const themeQuery = matchMedia('(prefers-color-scheme: dark)')
		const updateTheme = () =>
			frame.current?.contentWindow?.postMessage(
				{ type: 'theme', theme: presenterTheme() },
				location.origin,
			)
		const themeObserver = new MutationObserver(updateTheme)
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['class', 'data-theme', 'style'],
		})
		themeQuery.addEventListener('change', updateTheme)
		return () => {
			themeQuery.removeEventListener('change', updateTheme)
			themeObserver.disconnect()
		}
	}, [])
	const load = async () => {
		if (import.meta.env.SSR) return
		const target = frame.current?.contentWindow
		try {
			const [{ prepareHyperframesComposition }, [runtime, ...scripts]] =
				await Promise.all([
					import('#universal/hyperframes-composition.ts'),
					loadVendorScripts(),
				])
			if (!runtime) throw new Error('HyperFrames runtime is unavailable.')
			const deckData = JSON.parse(dataRef.current) as PresentationAudienceData
			const composition = prepareHyperframesComposition(
				content,
				slides,
				runtime,
				deckData,
			)
			if (target !== frame.current?.contentWindow) return
			target?.postMessage(
				{
					type: 'composition',
					thumbnail,
					reportFrameReady: Boolean(frameReady.current),
					deckData,
					media: mediaRef.current,
					theme: presenterTheme(),
					...composition,
					scripts,
					...init.current,
				},
				location.origin,
			)
		} catch {
			setError(true)
			onFrameError?.()
		}
	}
	return error ? (
		<p role="alert">Could not load the HyperFrames presenter.</p>
	) : (
		<iframe
			ref={frame}
			title={thumbnail ? 'Slide thumbnail' : 'Presentation playback'}
			tabIndex={thumbnail ? -1 : undefined}
			src={
				htmlPreviewPath(orgSlug) +
				'?mode=hyperframes-presenter' +
				(printPreview ? '&parent=print' : '')
			}
			onLoad={() => void load()}
			referrerPolicy="no-referrer"
			{...css({ '--width': '100%', '--height': '100%', '--border': '0' })}
		/>
	)
}
