# Transcribe a short Kody Chat recording

## Intent

Run speech recognition once on an approved sender’s completed recording. Share
the timed result with everyone who can read that room, in the same discussion.
No reader needs its own speech service. A channel identifies an audio input,
never a person.

## Setup

1. Replace `@your-org`, the example room UUID and the participant ID of 32 ones
   throughout this directory. Use the actual `actor.id` in a recording event.
   Keep [settings.ts](./settings.ts) and [package.json](./package.json) in sync.
2. Use a dedicated profile with `chat:read`, `chat:events`, `chat:read_stream`,
   `chat:download` and `chat:transcribe` for that room. Run
   `kody dev check --offline`. Publish in the same workspace. Invoke `./inspect`
   with a real final notice to check source access without sending any audio.
3. Obtain consent from the participants for recording, processing and retention.
   Map `speech` to a private HTTPS endpoint you approve. Enable `chat.media` on
   one installation. Disable it to stop future jobs.

## Speech endpoint

Accept the exact media bytes by POST. Inspect `Content-Type` and
`X-Audio-Layout`. Store the first successful response by `Idempotency-Key` and
return that response on retry. Enforce file size, duration and decoder resource
limits. A 2xx response must contain an array like this one.

```json
[
	{
		"start_ms": 0,
		"end_ms": 3200,
		"text": "Keep the pier dark.",
		"channel": 0
	},
	{
		"start_ms": 3200,
		"end_ms": 6100,
		"text": "I'll brighten the lighthouse.",
		"channel": 1
	}
]
```

Include `channel` only for verified separated audio. For `tab-mic`, 0 is the
shared tab and 1 the microphone. Multiple people can use either input. Omit
`channel` on mixed, ambiguous or downmixed audio. The package discards any
names, speaker IDs and other fields the endpoint supplies. The adjacent
[local Whisper adapter](../whisper.mjs) implements this response contract.

## Limits and recovery

The example accepts up to 3 MiB, 100 parts, 128 reads and 80 lines, with a
20-second speech request deadline. Keep input small enough for the package
execution deadline and available credits. For a long meeting, have a durable
consumer follow `chat.stream` with its own scoped profile, read incrementally
and write finalized lines while the meeting is running. See the
[live audio example](../live-audio.mjs) for a local decoder and the
[test instructions](../README.md#verify-speech-while-a-recording-is-open).

The receipt in package storage skips completed work. If a response is lost, the
speech endpoint must honor the idempotency key. Kody also checks every published
part on replay. An unfinished stream closes after 90 seconds of inactivity. For
an interrupted transcript, inspect the source and start a new stream ID. The
original remains visible.
