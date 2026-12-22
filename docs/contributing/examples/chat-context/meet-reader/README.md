# Read a Google Meet transcript

## Intent

Copy finalized transcript entries to a Kody Chat conversation **only after
choosing to publish them**. Google transcribes the meeting. This package never
joins the call, opens a mic, reads a Drive file or writes to Chat. For live
captions, use a source that can deliver finalized lines while people speak.

## Setup

1. Pick a meeting you have permission to read. Ask everyone before sharing
   content. Check the room audience and retention policy, including Kody run
   history. Run results can contain meeting content.
2. Follow the [Google connection guide](../../../../guides/providers/google.md).
   Enable Google Meet REST API and grant
   `https://www.googleapis.com/auth/meetings.space.readonly`. A client limited
   to spaces it created can use
   `https://www.googleapis.com/auth/meetings.space.created`. Map the Google
   OAuth connection to **meet** and approve only `meet.googleapis.com` for this
   use.
3. Replace `@your-org` in the two package directories. Run
   `kody dev check --offline`, then publish this private reader and the
   [publisher](../publisher/README.md) in the same workspace. Configure the
   publisher for your destination room. The reader needs no room grant.
4. Take the transcript resource name from an authorized
   [file-generated event](https://developers.google.com/workspace/events/guides/events-meet)
   or the
   [list of transcripts](https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts/list).
   A meeting link or calendar ID is insufficient. A single call can have
   multiple transcript sessions. Give each a different stream UUID.

## Read first

```js
import read from 'kody:@your-org/meet-reader/read'

export default async function main() {
	return read({
		transcript: 'conferenceRecords/demo/transcripts/check',
		stream_id: '7a548759-c8e7-4761-8150-c5e86ca1ebc8',
	})
}
```

Replace both values. For a new session, create one UUID and persist it before
making the first call. The response contains `batch` and `next`. Review the
source and the selected room before sharing. A preview shows only one batch.

## Publish one batch with consent

```js
import read from 'kody:@your-org/meet-reader/read'
import publish from 'kody:@your-org/chat-source/meet'

export default async function main(input) {
	const { batch, next } = await read(input)
	const receipt = await publish(batch)
	return { receipt, next }
}
```

Begin with the same input. After each successful write, checkpoint the returned
`next` as the entire next input. Continue promptly until it is null. On a lost
response, retry the previous input unchanged as the same publisher. If the
source changes, stop and review the conflict. A gap longer than 90 seconds can
end an open Chat stream. Keep a long import in a running harness.

## Attribution and limits

The reader checks for `FILE_GENERATED`, reads up to eight ordered
[entries](https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries/list)
and fetches only the named participants in this batch. Elapsed time starts at
the conference start. Long entries become several cues with the same source
interval. The reader keeps the spaces between fragments so concatenating them
recovers the original text. It rejects entries that require a whitespace-only
cue. It never guesses word timings. A display name is an untrusted label. A
participant resource without a usable name keeps its provider ID. Missing
participants stay unknown. Phone numbers are omitted.

The reader stops on an empty page, mismatched resource, malformed timestamp,
repeated page token or failed request. Use the same input for a transient
failure. Google can expire these artifacts. The API entries can differ from a
Google Docs transcript that someone edited later.
