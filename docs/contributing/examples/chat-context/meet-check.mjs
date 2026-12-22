import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readCaptions } from './meet-reader/captions.ts'
import { meetLines } from './publisher/meet-lines.ts'
import { mockMeet } from './meet-fixture.mjs'
import meeting from './meet.json' with { type: 'json' }

const transcript = 'conferenceRecords/demo/transcripts/check'
const input = { transcript, stream_id: meeting.stream_id }
function fixture(change = (data) => data) {
	const urls = []
	async function get(url) {
		urls.push(url)
		assert.equal(new URL(url).origin, 'https://meet.googleapis.com')
		const data = mockMeet(url, meeting)
		assert.ok(data)
		return Response.json(change(data))
	}
	return { urls, get }
}
test('follow the exact page token, preserve overlap, omit account IDs and re-read on retry', async () => {
	const { get, urls } = fixture()
	const first = await readCaptions(input, get)
	const last = await readCaptions(first.next, get)
	assert.equal(
		urls.filter((u) => new URL(u).pathname.includes('/participants/')).length,
		1,
	)
	assert.equal(first.next.cursor.page, 'more+/=')
	assert.equal(last.next, null)
	assert.equal(last.batch.index, 1)
	assert.equal(last.batch.final, true)
	assert.deepEqual(
		[first, last].flatMap(({ batch }) => meetLines(batch)),
		meetLines(meeting),
	)
	assert.ok(!JSON.stringify([first, last]).includes('users/private'))
	assert.deepEqual(await readCaptions(input, get), first)
})
test('wait for a completed artifact and never accept an arbitrary URL or a different conference', async () => {
	const { get, urls } = fixture((data) => ({ ...data, state: 'ENDED' }))
	await assert.rejects(
		readCaptions(
			{ ...input, transcript: 'https://meet.google.com/example' },
			get,
		),
		/resource name/,
	)
	assert.equal(urls.length, 0)
	await assert.rejects(readCaptions(input, get), /FILE_GENERATED/)
	assert.equal(urls.length, 1)
	const wrong = fixture((data) =>
		data.transcriptEntries
			? {
					...data,
					transcriptEntries: data.transcriptEntries.map((t) => ({
						...t,
						participant: 'conferenceRecords/unrelated/participants/abc',
					})),
				}
			: data,
	)
	await assert.rejects(readCaptions(input, wrong.get), /from this conference/)
	assert.ok(
		!wrong.urls.some((url) => new URL(url).pathname.includes('/participants/')),
	)
})
test('split long lines on the same page without guessing times or breaking Unicode code points', async () => {
	const text = 'a'.repeat(999) + '⚓️' + '🌊'.repeat(4500)
	const { get } = fixture((data) =>
		data.transcriptEntries
			? {
					...data,
					transcriptEntries: data.transcriptEntries.map((t) => ({
						...t,
						text,
					})),
				}
			: data,
	)
	const first = await readCaptions(input, get)
	assert.equal(first.batch.entries.length, 8)
	assert.equal(first.next.cursor.skip, 8)
	const rest = await readCaptions(first.next, get)
	assert.equal(rest.next.cursor.page, 'more+/=')
	assert.equal(rest.next.cursor.index, 2)
	const cues = [first, rest].flatMap(({ batch }) => meetLines(batch))
	assert.ok(
		cues.every(
			(c) =>
				c.text.length <= 1000 &&
				c.text.isWellFormed() &&
				c.start_ms === 1700 &&
				c.end_ms === 4000,
		),
	)
	assert.equal(cues.map((c) => c.text).join(''), text)
})
test('preserve every separator across word, emoji and eight-cue boundaries', async () => {
	for (const text of [
		'  ' + 'Light the dock.  \t Keep the pier dark. 🌊\n'.repeat(260),
		'a'.repeat(997) + '   \t\n' + 'b'.repeat(800),
		'🕯'.repeat(500) + ' ',
		'👋'.repeat(499) + 'a' + '🌅' + 'b',
	]) {
		const { get } = fixture((data) =>
			data.transcriptEntries
				? {
						...data,
						transcriptEntries: [{ ...data.transcriptEntries[0], text }],
					}
				: data,
		)
		const fragments = []
		let current = input
		do {
			const { batch, next } = await readCaptions(current, get)
			for (const cue of meetLines(batch)) {
				assert.ok(cue.text.trim() && cue.text.length <= 1000)
				assert.ok(cue.text.isWellFormed())
				fragments.push(cue.text)
			}
			current = next
		} while (current && !current.cursor.page)
		assert.ok(fragments.length > 1)
		assert.equal(fragments.join(''), text)
	}
})
test('reject an entry that cannot fit without a blank cue', async () => {
	const { get } = fixture((data) =>
		data.transcriptEntries
			? {
					...data,
					transcriptEntries: [
						{ ...data.transcriptEntries[0], text: '⚓' + ' '.repeat(1000) },
					],
				}
			: data,
	)
	await assert.rejects(readCaptions(input, get), /non-blank cues/)
})
test('do not expose a dial-in number, follow a repeating cursor or swallow a permission error', async () => {
	const { get } = fixture((data) =>
		data.signedinUser
			? { name: data.name, phoneUser: { displayName: '555-xxxx' } }
			: data,
	)
	const first = await readCaptions(input, get)
	const speaker = meetLines(first.batch)[0].speaker
	assert.equal(speaker.id, meeting.entries[0].participant)
	assert.equal(speaker.name, undefined)
	assert.ok(!JSON.stringify(first).includes('555-xxxx'))
	const loop = fixture((data) =>
		data.transcriptEntries ? { ...data, nextPageToken: 'more+/=' } : data,
	)
	await assert.rejects(readCaptions(first.next, loop.get), /page token/)
	await assert.rejects(
		readCaptions(input, async () => new Response(null, { status: 403 })),
		/HTTP 403/,
	)
})
