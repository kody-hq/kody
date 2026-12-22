import { withDeadline } from '@kody-internal/shared/with-deadline.ts'

// The DOM types include speech events, but not the on-device API. Deliberately
// omit the no-argument start() overload, which would open the default mic.
type Recognition = {
	processLocally: boolean
	continuous: boolean
	interimResults: boolean
	lang: string
	start: (track: MediaStreamTrack) => void
	stop: () => void
	abort: () => void
	onspeechstart?: () => void
	onspeechend?: () => void
	onresult?: (event: SpeechRecognitionEvent) => void
	onerror?: (event: SpeechRecognitionErrorEvent) => void
	onend?: () => void
}
type Pack = { langs: Array<string>; processLocally: true }
type SpeechApi = {
	new (): Recognition
	prototype: Recognition
	available: (options: Pack) => Promise<string>
	install?: (options: Pack) => Promise<boolean>
}

function speechApi(view: Window | null) {
	const browser = view as
		| (Window & {
				SpeechRecognition?: SpeechApi
				webkitSpeechRecognition?: SpeechApi
		  })
		| null
	return browser?.SpeechRecognition ?? browser?.webkitSpeechRecognition
}

function localOnly(api: SpeechApi) {
	const recognition = new api()
	if (!('processLocally' in recognition)) return
	recognition.processLocally = true
	if (recognition.processLocally === true) return recognition
}

// start.length is zero even in browsers with the track overload. Verify that
// Web IDL actually checks the argument. In a detached, mic-denied document an
// engine which ignores extra arguments cannot fall back to opening a device.
function acceptsTrack(api: SpeechApi) {
	const frame = document.createElement('iframe')
	frame.hidden = true
	frame.allow = "microphone 'none'"
	document.body.append(frame)
	let probe: Recognition | undefined
	try {
		const Probe = speechApi(frame.contentWindow)
		if (Probe) probe = localOnly(Probe)
	} finally {
		frame.remove()
	}
	if (!probe) return false
	try {
		Reflect.apply(api.prototype.start, probe, [{}])
	} catch (error) {
		return (
			error instanceof TypeError && error.message.includes('MediaStreamTrack')
		)
	}
	probe.abort()
	return false
}

export async function checkLocalSpeech(lang = navigator.language) {
	try {
		// Chromium's standalone headless shell exposes the API but can crash
		// the renderer on available() because it has no speech service.
		const { userAgentData } = navigator as Navigator & {
			userAgentData?: { brands: Array<{ brand: string }> }
		}
		if (userAgentData?.brands.some(({ brand }) => brand === 'HeadlessChrome'))
			return
		const api = speechApi(window)
		if (!api?.available || !localOnly(api) || !acceptsTrack(api)) return
		const pack: Pack = { langs: [lang], processLocally: true }
		const status = await withDeadline(
			{ label: 'speech.available', timeoutMs: 4_000 },
			() => api.available(pack),
		)
		if (status === 'available') return { status, lang, api } as const
		if (status === 'downloadable' && api.install) {
			return { status, lang, install: () => api.install!(pack) } as const
		}
		if (status === 'downloading') return { status, lang } as const
	} catch {
		// This includes sites denied the on-device-speech-recognition policy.
	}
}

type SpeechHandlers = {
	line: (text: string, start: number, end: number) => void
	end: (error?: string) => void
}

/** Web Speech supplies no word offsets. Time speech boundaries and interim
 * results on the recording clock, including across recognition restarts. */
export class CaptionSpeech {
	private readonly origin = performance.now()
	private readonly handlers: SpeechHandlers
	private recognition?: Recognition
	private stopTime?: number
	private previousEnd = 0
	private stopTimer?: ReturnType<typeof setTimeout>
	private closed = false

	constructor(handlers: SpeechHandlers) {
		this.handlers = handlers
	}

	async start(track: MediaStreamTrack, lang: string) {
		const speech = await checkLocalSpeech(lang)
		if (this.closed) return
		if (speech?.status !== 'available')
			return this.end('The on-device speech pack is unavailable.')
		this.listen(speech.api, track, lang)
	}

	private elapsed() {
		return this.stopTime ?? Math.floor(performance.now() - this.origin)
	}

	private listen(api: SpeechApi, track: MediaStreamTrack, lang: string) {
		try {
			const recognition = localOnly(api)
			if (!recognition || track.kind !== 'audio' || track.readyState !== 'live')
				return this.end('On-device speech needs a live broadcast audio track.')
			this.recognition = recognition
			recognition.lang = lang
			recognition.continuous = true
			recognition.interimResults = true
			const started = this.elapsed()
			let next = 0
			let onset: number | undefined
			let offset: number | undefined
			recognition.onspeechstart = () => {
				onset = this.elapsed()
				offset = undefined
			}
			recognition.onspeechend = () => {
				// Some engines report speechend after the final result. Don't
				// accidentally apply that timestamp to the next utterance.
				if (onset !== undefined) offset = this.elapsed()
			}
			recognition.onresult = ({ resultIndex, results }) => {
				// Results are cumulative. A final result is immutable and may be
				// present again in every event for the rest of this session.
				if (this.recognition !== recognition) return
				const first = Math.max(next, resultIndex)
				next = first
				while (results[next]?.isFinal) next++
				const count = next - first
				if (count) {
					const end = Math.max(1, offset ?? this.elapsed())
					// Without a speech boundary, avoid spanning a preceding silence.
					// Multiple finals in one event share its observed interval.
					const start = Math.min(
						end - 1,
						Math.max(started, this.previousEnd, onset ?? end - count * 2_000),
					)
					const at = (i: number) =>
						start + Math.floor((i / count) * (end - start))
					for (let i = 0; i < count && !this.closed; i++) {
						const text = results[first + i]![0]?.transcript.trim()
						if (text)
							this.handlers.line(text, at(i), Math.max(at(i) + 1, at(i + 1)))
					}
					this.previousEnd = end
					onset = offset = undefined
				}
				if (results[next]) onset ??= this.elapsed()
			}
			recognition.onerror = ({ error }) => {
				if (this.recognition !== recognition || error === 'no-speech') return
				if (this.stopTime !== undefined && error === 'aborted')
					return this.end()
				this.end('On-device speech stopped (' + error + ').')
			}
			recognition.onend = () => {
				if (this.recognition !== recognition) return
				this.recognition = undefined
				if (this.stopTime !== undefined || track.readyState === 'ended')
					return this.end()
				// A quiet input may end a continuous session. Never loop on an
				// engine that rejects the track immediately.
				if (!next && this.elapsed() - started < 1_000)
					return this.end('The browser stopped on-device speech.')
				void this.start(track, lang)
			}
			recognition.start(track)
		} catch {
			this.end('The browser could not caption this audio track on device.')
		}
	}

	stop() {
		if (this.closed || this.stopTime !== undefined) return
		this.stopTime = this.elapsed()
		if (!this.recognition) return this.end()
		// Give stop() a bounded chance to finalize the last utterance. Late
		// results use the recording end time, never the network or drain time.
		this.stopTimer = setTimeout(
			() => this.end('Speech did not finish in time.'),
			2_000,
		)
		try {
			this.recognition.stop()
		} catch {
			this.end('The last caption could not be finalized.')
		}
	}

	private end(error?: string) {
		if (this.closed) return
		this.dispose()
		this.handlers.end(error)
	}

	dispose() {
		this.closed = true
		clearTimeout(this.stopTimer)
		const recognition = this.recognition
		this.recognition = undefined
		try {
			recognition?.abort()
		} catch {
			// Already closed by the browser.
		}
	}
}
