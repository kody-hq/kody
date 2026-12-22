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
	return input.entries.map(({ startTime, endTime, text, participant }) => {
		const person = participant ? people.get(participant) : undefined
		const name =
			person?.signedinUser?.displayName ?? person?.anonymousUser?.displayName
		return {
			start_ms: time(startTime) - start,
			end_ms: time(endTime) - start,
			text,
			speaker: participant
				? {
						kind: 'provider' as const,
						provider: 'Google Meet',
						id: participant,
						...(name && { name }),
					}
				: { kind: 'unknown' as const },
		}
	})
}
