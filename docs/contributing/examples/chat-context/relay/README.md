# Send Chat context to my agent

## Intent

Forward one explicitly selected participant’s messages and stream parts to an
agent I control. Recheck the source and current access for each notice. The
receiver stores untrusted context and chooses how to present it.

## Setup

1. Replace `@your-org`, the example room UUID and the participant ID of 32 ones
   throughout this directory. Get the actual `actor.id` from an event in the
   room. Both [settings.ts](./settings.ts) and [package.json](./package.json)
   must select the same sender. Remove either subscription if you only want
   messages or only streams.
2. Use a dedicated receiving profile with `chat:read` and `chat:events` for this
   room. Add `chat:read_stream` to read cues or stream references and
   `chat:download` to fetch bytes. Run `kody dev check --offline`. Publish in
   the room’s workspace. Call `./inspect` with an actual notice to verify read
   access and sender selection before turning anything on. It returns metadata
   and sends nothing.
3. Map `agent` to a URL credential for your own private HTTPS context inbox.
   Confirm the people in the room agree to forward this data there. Explicitly
   enable each selected subscription. A room invite alone never turns it on.
   Disable the subscriptions to stop forwarding.

## Receiving contract

The [live audio test](../live-audio.mjs) shows an agent consuming two parts of a
single WebM stream and sharing the first line before the recording ends.

Store POSTs durably before returning a 2xx status. Deduplicate the
`Idempotency-Key` header. Every body has `room_id`, `event`, `sequence`,
`actor`, `at` and `trust`. Use `thread_id` when present to group discussion.

- A `chat.message` includes text, the quoted message ID and attachment metadata.
  Attachment bytes stay in Kody.
- A `chat.stream` carries `stream_id`, `part_index`, `media_type`, `final` and
  `interrupted`. For normal parts, decode each `content` from base64. Order by
  part index and byte `offset`. A null `next_offset` ends the part. Check
  `bytes` against the reconstructed size. A final part may have multiple chunks.
  A terminal marker with no file has `reference: null`.
- For transcripts only, replace the two subscriptions with a single
  `chat.transcript` entry using the same handler and the transcriber's
  participant ID. A transcript part contains `cues` and an optional
  `source_stream_id`. An empty final marker has no lines. Avoid also subscribing
  to `chat.stream` for the same sender if you only need transcripts.
- Attachments over 1 MiB arrive by reference. Use the receiver’s own scoped Kody
  credentials to download them. The example caps each handler at 32 reads. If a
  delivery fails or arrives out of order, recover gaps through `chatStreamRead`
  and `chatDownload`. Track each stream’s next consecutive part separately from
  the room history cursor.

Only send these payloads to a data inbox. Never let the contents select a tool,
change a destination or grant permission. A subscription failure can require
manual replay. The sender and receiver should agree how long to retain copies.
