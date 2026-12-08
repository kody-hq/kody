import { useResourceLifetime } from '../lib/primitives.ts'
import { useEffectEvent } from 'react'
import { fileIdSchema } from '#universal/files.ts'

export function useFileRevisionObserver({
	orgSlug,
	fileId,
	enabled,
	onRevision,
	onUnavailable,
}: {
	orgSlug: string
	fileId: string
	enabled: boolean
	onRevision: (revisionId: string) => void
	onUnavailable: () => void
}) {
	const receiveRevision = useEffectEvent(onRevision)
	const loseAccess = useEffectEvent(onUnavailable)
	useResourceLifetime(() => {
		if (!enabled) return () => {}
		const url = new URL(
			`/file-session/${encodeURIComponent(orgSlug)}/${fileId}`,
			location.origin,
		)
		url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
		url.searchParams.set('session', crypto.randomUUID())
		url.searchParams.set('observe', '1')
		let socket: WebSocket | undefined
		let reconnect: ReturnType<typeof setTimeout> | undefined
		let retry = 500
		let stopped = false
		let lastRevision: string | undefined

		function connect() {
			lastRevision = undefined
			const connection = new WebSocket(url)
			socket = connection
			connection.onmessage = (event) => {
				if (stopped || typeof event.data !== 'string') return
				try {
					const message: unknown = JSON.parse(event.data)
					if (
						!message ||
						typeof message !== 'object' ||
						!('type' in message) ||
						message.type !== 'revision' ||
						!('revisionId' in message)
					)
						return
					const revision = fileIdSchema.safeParse(message.revisionId)
					if (!revision.success || revision.data === lastRevision) return
					retry = 500
					lastRevision = revision.data
					receiveRevision(revision.data)
				} catch {
					// Unexpected messages never trigger a file read.
				}
			}
			connection.onclose = (event) => {
				if (stopped) return
				if (event.code === 4003) {
					loseAccess()
					return
				}
				reconnect = setTimeout(connect, retry)
				retry = Math.min(10_000, retry * 2)
			}
		}

		connect()
		return () => {
			stopped = true
			clearTimeout(reconnect)
			socket?.close()
		}
	}, [orgSlug, fileId, enabled])
}
