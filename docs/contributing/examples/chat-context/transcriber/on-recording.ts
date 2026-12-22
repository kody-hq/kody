import { kody, credential, packageStorage } from 'kody:runtime'
import * as settings from './settings.ts'
import type { Notice } from './recording.ts'
import { transcribe } from './transcribe.ts'

// Only the enabled handler can send bytes. The installer controls the HTTPS
// destination. No room content can select a credential or change the URL.
// oxlint-disable-next-line import/no-default-export
export default async function onRecording(params?: Record<string, unknown>) {
	if (!params) throw new Error('Expected a Chat recording notice.')
	return transcribe(
		kody,
		packageStorage(),
		settings,
		params as Notice,
		async ({ key, bytes, mediaType, layout }) => {
			const speech = await credential('speech')
			if (!speech.fetch) throw new Error('Bind speech to a URL credential.')
			const response = await speech.fetch('', {
				method: 'POST',
				headers: {
					'content-type': mediaType,
					'idempotency-key': key,
					'x-audio-layout': layout,
					'x-kody-secret-resolution': 'headers-only',
				},
				body: bytes,
				signal: AbortSignal.timeout(20000),
			})
			if (!response.ok)
				throw new Error('Speech service returned HTTP ' + response.status + '.')
			return response.json()
		},
	)
}
