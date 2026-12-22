export type Input = {
	transcript: string
	stream_id: string
	cursor?: { page: string; skip: number; index: number }
}
type Entry = {
	name: string
	text: string
	startTime: string
	endTime: string
	participant?: string
}
type Person = {
	name: string
	signedinUser?: { displayName?: string }
	anonymousUser?: { displayName?: string }
}
type Page = { transcriptEntries?: Array<Entry>; nextPageToken?: string }
type Get = (url: string) => Promise<Response>
const resource =
	/^(conferenceRecords\/[A-Za-z0-9_-]+=*)\/transcripts\/[A-Za-z0-9_-]+=*$/
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function timestamp(value: string) {
	if (
		typeof value !== 'string' ||
		!/T.+(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
		!Number.isFinite(Date.parse(value))
	)
		throw new Error('Expected a Meet timestamp.')
	return Date.parse(value)
}

// Chat accepts 1,000 UTF-16 units per cue. Keep the original time interval
// on every fragment. Splitting an entry does not tell us word timings.
function split(text: string) {
	if (typeof text !== 'string' || !text.trim())
		throw new Error('Empty transcript entry.')
	const result: Array<string> = []
	let line = ''
	for (const point of text.trim()) {
		if (line.length + point.length > 1000) {
			const space = line.lastIndexOf(' ')
			const cut = space > 500 ? space : line.length
			result.push(line.slice(0, cut))
			line = line.slice(cut).trimStart()
		}
		line += point
	}
	if (line.trim()) result.push(line)
	return result
}

export async function readCaptions(input: Input, get: Get) {
	const { transcript, stream_id, cursor } = input
	const conference =
		typeof transcript === 'string' && resource.exec(transcript)?.[1]
	if (
		!conference ||
		typeof stream_id !== 'string' ||
		!uuid.test(stream_id) ||
		Object.keys(input).some(
			(key) => !['transcript', 'stream_id', 'cursor'].includes(key),
		)
	)
		throw new Error('Supply a Meet transcript resource name and stream UUID.')
	const { page = '', skip = 0, index = 0 } = cursor ?? {}
	if (
		typeof page !== 'string' ||
		page.length > 4096 ||
		![skip, index].every((n) => Number.isSafeInteger(n) && n >= 0)
	)
		throw new Error('Use the returned continuation.')

	async function request<T>(path: string, params: Record<string, string>) {
		const url =
			'https://meet.googleapis.com/v2/' +
			path +
			'?' +
			new URLSearchParams(params)
		const response = await get(url)
		if (!response.ok)
			throw new Error(
				'Google Meet returned HTTP ' +
					response.status +
					'. Check access and retry the same input.',
			)
		return (await response.json()) as T
	}
	const info = await request<{ name: string; state: string }>(transcript, {
		fields: 'name,state',
	})
	if (info.name !== transcript || info.state !== 'FILE_GENERATED')
		throw new Error(
			'Wait for the requested Meet transcript to reach FILE_GENERATED.',
		)
	const record = await request<{ name: string; startTime: string }>(
		conference,
		{ fields: 'name,startTime' },
	)
	if (record.name !== conference) throw new Error('Conference mismatch.')
	const origin = record.startTime
	const start = timestamp(origin)
	const result = await request<Page>(transcript + '/entries', {
		pageSize: '8',
		...(page && { pageToken: page }),
		fields:
			'nextPageToken,transcriptEntries(name,text,startTime,endTime,participant)',
	})
	const token = result.nextPageToken ?? ''
	if (
		typeof token !== 'string' ||
		token.length > 4096 ||
		(token && token === page)
	)
		throw new Error('Unexpected Meet page token.')
	const entries = result.transcriptEntries ?? []
	if (!entries.length || entries.length > 8)
		throw new Error(
			'Expected 1–8 entries on this Meet page. No captions published.',
		)
	let last = start
	const parts = entries.flatMap(
		({ name, startTime, endTime, participant, text }) => {
			const at = timestamp(startTime)
			if (
				!name?.startsWith(transcript + '/entries/') ||
				at < last ||
				timestamp(endTime) <= at
			)
				throw new Error('Invalid or out-of-order transcript entry.')
			last = at
			if (
				participant !== undefined &&
				(!/^conferenceRecords\/[A-Za-z0-9_-]+=*\/participants\/[A-Za-z0-9_-]+=*$/.test(
					participant,
				) ||
					!participant.startsWith(conference + '/participants/') ||
					participant.length > 180)
			)
				throw new Error('Expected a participant from this conference.')
			return split(text).map((text) => ({
				startTime,
				endTime,
				text,
				...(participant && { participant }),
			}))
		},
	)
	if (skip >= parts.length)
		throw new Error('The continuation no longer matches this page.')
	const selected = parts.slice(skip, skip + 8)
	const speakers = new Set(
		selected.flatMap((entry) => (entry.participant ? [entry.participant] : [])),
	)
	const participants = await Promise.all(
		[...speakers].map(async (name) => {
			// Never forward emails, account IDs, dial-in numbers or the full roster.
			const person = await request<Person>(name, {
				fields: 'name,signedinUser(displayName),anonymousUser(displayName)',
			})
			if (person.name !== name) throw new Error('Participant mismatch.')
			const displayName =
				person.signedinUser?.displayName ?? person.anonymousUser?.displayName
			if (!displayName?.trim() || displayName.length > 100) return { name }
			return person.signedinUser
				? { name, signedinUser: { displayName } }
				: { name, anonymousUser: { displayName } }
		}),
	)
	const samePage = skip + selected.length < parts.length
	const next: Input | null =
		samePage || token
			? {
					stream_id,
					transcript,
					cursor: {
						index: index + 1,
						page: samePage ? page : token,
						skip: samePage ? skip + selected.length : 0,
					},
				}
			: null
	return {
		batch: {
			stream_id,
			index,
			origin,
			entries: selected,
			participants,
			final: next === null,
		},
		next,
	}
}
