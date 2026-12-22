# Publish context to Chat

## Intent

Connect a source you control to a single room. Each accepted part should appear
once, with its original bytes and the verified Kody participant that posted it.
People can discuss the stream from its first part.

## Setup

1. Replace `@your-org` in this directory. Set the destination room in
   [settings.ts](./settings.ts). Give the producer a profile with `chat:read`,
   `chat:upload` and `chat:stream` restricted to that room. Give a transcript
   producer `chat:read` and `chat:transcribe`. A package handling both formats
   needs all four. Check who can read the history before collecting anything.
   Get the participants’ consent and agree on retention.
2. Run `kody dev check --offline`. Publish the package in the room’s workspace.
   Try `./append` on synthetic text. Keep the returned `participant_id` for the
   receiving package. A different account or profile can have a different ID.
   Use the identity that will actually send the data.
3. For a browser extension or external source, optionally mint and enable the
   `ingest` webhook. Treat its URL as a write credential. Keep it in the
   integration’s private settings or backend. Never embed it in a distributed
   extension, send it to page scripts, or log it. Use a signed webhook when your
   provider supports one. Kody has to receive a POST with JSON.

## Send a part

The webhook body and the `./append` argument have the same shape.

```json
{
	"stream_id": "8d70d46b-2191-4a98-8f7a-74d964039b01",
	"upload_id": "1bfa8311-2e50-4754-80ac-58c9345945cd",
	"index": 0,
	"title": "Site visit",
	"media_type": "text/plain",
	"content": "Q3JldyByZWFkeS4K",
	"final": true
}
```

`content` is standard base64 for one to 196,608 bytes. The example says “Crew
ready.” with a trailing newline. Use new IDs for a new sample. Wait for the
receipt before advancing the index. If a request fails, retry the exact same
part with the same IDs. Supply `title` only at zero. Use one `stream_id` and
media type throughout, a fresh `upload_id` for each new part, and set `final` on
the last one. Marking a part final closes the stream.

Use a short interval below 90 seconds. Batch frequent data to respect your
webhook delivery limit. With the default 60 per minute, try one POST every two
seconds. Room storage limits and Chat attachment charges apply. Run records and
the shared room may retain submitted data. Never send secrets.

For a recording with separate channels, include `audio_layout: "tab-mic"` on
part zero only. Otherwise omit it or use `mixed`. If using a webhook, keep
requests below the ingress limit after base64 encoding. Use a small test part
first. `kody dev webhook ingest --body ../part.json --target mock --dry-run`
shows the synthetic envelope. Enabling real webhook ingress requires separate
approval. Synthetic fixtures do not publish.

## Import a Meet transcript

Use `./meet` with the [example input](../meet.json) after an authorized
integration receives a
[transcript event](https://developers.google.com/workspace/events/guides/events-meet)
and reads the
[transcript entries](https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries/list).
Follow `nextPageToken`. Sort all entries by start time, keep a common `origin`
(the recording start time, or the conference start for a standalone transcript)
and group them into batches of up to eight. Supply only the relevant participant
resources. The importer matches each entry's `participant` to the full resource
`name`. It retains a provider ID when the display name is missing and uses
unknown when there is no participant. It does not match by display name.

Keep one `stream_id`. Start at `index: 0`, use the receipt’s `next_index` for
the next batch and set `final` on the last batch. Long lines split into cues of
up to 1,000 UTF-16 units with the original times and speaker ID. Names over 100
units are omitted. Each call can produce up to eight parts of eight cues each.
For more, send smaller batches or use the
[Meet reader](../meet-reader/README.md). If a call fails, retry the same input,
including its original index.

Provide `source_stream_id` on part zero when a recording already exists. Without
it the transcript starts a discussion of its own. This import expects an
existing authorized integration. It does not join a call or request Google
permissions.
