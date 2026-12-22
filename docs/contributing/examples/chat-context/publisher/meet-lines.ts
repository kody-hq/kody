// Google Meet transcript entries come from an already authorized integration.
// The optional names come from participant resources for this conference.
export type MeetInput = {
	stream_id: string
	index: number
	final: boolean
	source_stream_id?: string
	origin: string
	entries: Array<{
		startTime: string
		endTime: string
		text: string
		participant?: string
	}>
	participants?: Array<{
		name: string
		signedinUser?: { displayName?: string }
		anonymousUser?: { displayName?: string }
	}>
}

function time(value: string) {
	if (
		typeof value !== 'string' ||
		!/T.+(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
		!Number.isFinite(Date.parse(value))
	)
		throw new Error('Use timestamps with a time zone.')
	return Date.parse(value)
}
// This package and the optional Meet reader can be installed independently.
// Chat accepts 1,000 UTF-16 units per cue. Keep the original time interval
// on every fragment. Splitting an entry does not tell us word timings.
function split(text: string) {
	if (typeof text !== 'string' || !text.trim())
		throw new Error('Empty transcript entry.')
	const result: Array<string> = []
	// Leave at least one non-blank code point for the last cue, even when
	// the entry ends in whitespace. Keep each separator on the left.
	const last = text.trimEnd().length - 1
	let start = 0
	while (text.length - start > 1000) {
		let end = Math.min(start + 1000, last)
		const right = text.charCodeAt(end)
		if (end > start && right >= 0xdc00 && right <= 0xdfff) end--
		const chunk = text.slice(start, end)
		if (!chunk.trim())
			throw new Error('Cannot split this entry into non-blank cues.')
		const space = chunk.lastIndexOf(' ')
		if (space > 500 && chunk.slice(0, space).trim()) end = start + space + 1
		result.push(text.slice(start, end))
		start = end
	}
	result.push(text.slice(start))
	return result
}

export function meetLines(input: MeetInput) {
	if (!input || typeof input !== 'object' || Array.isArray(input))
		throw new Error('Expected a Meet transcript part.')
	const keys = [
		'stream_id',
		'index',
		'final',
		'source_stream_id',
		'origin',
		'entries',
		'participants',
	]
	for (const key of Object.keys(input))
		if (!keys.includes(key))
			throw new Error(
				'Unknown key ' + key + '. Choose ' + keys.join(', ') + '.',
			)
	if (
		!Array.isArray(input.entries) ||
		input.entries.length < 1 ||
		input.entries.length > 8 ||
		(input.source_stream_id !== undefined && input.index !== 0)
	)
		throw new Error(
			'Send 1–8 ordered Meet entries. Link a recording only at index 0.',
		)
	const start = time(input.origin)
	const people = new Map(
		(input.participants ?? []).map((person) => [person.name, person]),
	)
	let previous = start
	const cues = input.entries.flatMap(
		({ startTime, endTime, text, participant }) => {
			const at = time(startTime)
			const end = time(endTime)
			if (at < previous || end <= at)
				throw new Error('Use ordered Meet entries with a later end time.')
			previous = at
			if (
				participant !== undefined &&
				(typeof participant !== 'string' ||
					!participant.trim() ||
					participant.length > 180)
			)
				throw new Error('Expected a Meet participant resource name.')
			const person = participant ? people.get(participant) : undefined
			const name =
				person?.signedinUser?.displayName ?? person?.anonymousUser?.displayName
			const speaker = participant
				? {
						kind: 'provider' as const,
						provider: 'Google Meet',
						id: participant,
						...(typeof name === 'string' &&
							name.trim() &&
							name.length <= 100 && { name }),
					}
				: { kind: 'unknown' as const }
			return split(text).map((line) => ({
				start_ms: at - start,
				end_ms: end - start,
				text: line,
				speaker,
			}))
		},
	)
	// Bound the number of Chat writes per invocation. Check the entire input
	// before publishing so an invalid later part cannot leave an open stream.
	if (cues.length > 64)
		throw new Error(
			'Send at most 64 cues per call. Divide the entries or use the Meet reader.',
		)
	return cues
}
