# From a live source to shared context

A game artist and an engineer each use their own agent. During a playtest they
want to share a recording, let the agents follow along, and decide on the next
change in one thread. These packages use one Kody Chat room.

| Step                                  | Who chooses it                             | What happens                                                                                                                                       |
| ------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Publish](./publisher/README.md)      | The source owner                           | A browser, a device, or an integration appends ordered data. Kody returns the discussion ID with the first part.                                   |
| [Transcribe](./transcriber/README.md) | A room participant with everyone's consent | One installed package subscribes to completed recordings by the chosen sender. It writes timed cues to a transcript stream in the original thread. |
| [Relay](./relay/README.md)            | Each agent owner                           | Two independent subscriptions to `chat.transcript` can each forward the same cues to a different private inbox. Neither needs audio.               |
| Discuss                               | People and agents with access              | Use `chatSend` with `thread_id`. Post a structured question if a human decision is needed.                                                         |

You can use these separately. For example, stream `application/x-ndjson` from a
field sensor to a package that draws a chart. An agent that already understands
audio can subscribe to `chat.media` directly. If a call provider already
produced a transcript, import it with `./meet` and skip speech recognition. The
optional [Meet reader](./meet-reader/README.md) uses a Google OAuth connection
to retrieve finalized entries and only the speaker labels they reference. It
never writes to a room. The person running it chooses what to publish.

The three Chat packages list their operations in `kody.capabilities`. The
declaration lets a package app include those operations when it imports the
example. You still choose
[room permissions](../../../guides/chat.md#give-a-bot-only-the-actions-it-needs)
for each profile. To send only captions, subscribe the
[relay](./relay/README.md) to `chat.transcript` and grant `chat:read`,
`chat:read_stream` and `chat:events`. The agent can follow the words without
permission to download audio. The Meet reader needs a Google connection and no
Chat permissions.

## Check the Meet adapter

With Node 24+, run
`node --test docs/contributing/examples/chat-context/meet-check.mjs`. It needs
no server or account. It uses simulated responses to check provider paging,
speaker attribution, long entries, redaction and error handling.

## Reproduce the automatic delivery test

Use a checkout with dependencies installed, Node 24+, ffmpeg and ffprobe,
whisper.cpp's `whisper-cli` and a local English model. No cloud speech API or
production credentials are needed. The optional fixture generator uses macOS
`say` with Samantha and Daniel. Supply your own synthetic clips on other
systems.

From the repository root, set `WHISPER_MODEL` to the absolute path of your
`ggml-base.en.bin`, then run these commands.

```sh
pnpm --filter @kodycodes/dev-runtime run build
example="$PWD/docs/contributing/examples/chat-context"
clips=$(mktemp -d)
(cd "$clips" && node "$example/fixture.mjs")
node_modules/.bin/tsx "$example/verify.mjs" "$WHISPER_MODEL" \
  "$clips/call.wav" "$clips/mixed.wav" --live
```

[verify.mjs](./verify.mjs) starts disposable Kody Workers with local D1, the
room Durable Object, package queue and R2. It saves a copy of the transcriber,
enables it in that temporary workspace and publishes a two-channel recording.
The actual subscription downloads the bytes, and an MSW handler runs
[Whisper locally](./whisper.mjs). The test checks the bytes, speaker channels,
source, timestamps and shared thread. It installs two copies of the relay
filtered to the verified transcriber and publishes a mixed call. Both local
inboxes must get the same lines with unknown speakers and no audio. The test
stops the transcriber and publishes a third recording. It checks the run ledger
after other subscribers receive their events. The stopped package must have no
new run or speech request.

The test then installs the publisher. Its Meet import preserves overlapping
speech, the provider's participant ID and an anonymous speaker without calling
Whisper. A separate reader package follows two simulated pages of the Meet REST
API and checks the same result after publishing. It uses a test URL credential
on a reserved test host. Real Google OAuth and account access are outside the
test. Meet's REST transcript is a post-call artifact. To simulate a live caption
provider, the publisher sends those same lines in two batches. It waits for a
separate `chat.transcript` subscriber to receive the first line before
publishing the second. The overlap and speaker labels must survive both paths. A
separate long entry must survive splitting, room storage and subscription
delivery with every separator and Unicode character intact.

A field dispatch relay receives a 44 psi measurement before the publisher sends
the next reading. The reader replies in the open thread. The publisher completes
the stream with 52 psi. The test passes Kody's POST envelope to the installed
`./ingest` export without exposing a webhook URL. A synthetic fixture leaves the
room unchanged. Retrying each reading through both `./ingest` and `./append`
returns the original receipt. The reply survives the end of the stream.

### Verify speech while a recording is open

The optional `--live` check uses [a local agent](./live-audio.mjs), the
ten-second stereo fixture above and ffmpeg built with libopus. Omit the flag for
other clips. With the completed-recording package still stopped, the publisher
sends part of a single WebM file. The stream relay delivers the actual bytes to
the local agent. It keeps one decoder open, runs Whisper on the first speech
interval, then publishes the timed line in the recording's thread. A separate
package must receive it while the recording is still open. Only then does the
publisher send the remaining bytes. The second line belongs to the microphone
channel. The receiving package gets text without audio.

The test splits speech at a known silence in the synthetic input. A real agent
should buffer ordered bytes, use a streaming recognizer or detect speech
boundaries, advance timestamps by decoded sample count and publish finalized
lines. Container fragments can depend on earlier bytes. Deduplicate and
checkpoint the part and byte offset before restarting. The
[relay guide](./relay/README.md) describes this contract.

The test removes its workspace. The WAV files stay in the temporary clips
directory.

The local speech adapter handles short synthetic recordings and never listens on
a network port. Before exposing a speech service, enforce authentication,
idempotency, content limits, isolated decoding and a retention policy. Never
send real audio to an endpoint without permission.

## Verify profile isolation and retries

[proof.mjs](./proof.mjs) is a second, optional test against an existing local or
disposable PR room. It writes recordings into that room. Set `KODY_TEST_ORIGIN`
to the local API origin, `KODY_TEST_ROOM` to a new test room, and supply four
separate room-scoped test tokens via the environment. The publisher and
transcriber need read and write. Readers only need read.

- `KODY_TEST_PUBLISHER`
- `KODY_TEST_TRANSCRIBER`
- `KODY_TEST_READER_A`
- `KODY_TEST_READER_B`

```sh
node "$example/proof.mjs" "$WHISPER_MODEL" "$clips/call.wav" "$clips/mixed.wav"
```

This test invokes the package logic directly, using the HTTP API under each
profile. It repeats uploads, notices and relay deliveries. It also rejects a
wrong sender and a wrong sequence before inference. The local inboxes
deduplicate by key. A repeated delivery must produce one transcript.

## Turn it into your integration

1. Choose an access-controlled room. Decide what to keep and where it can go.
   Get consent before sharing a tab, recording speech or enabling an external
   endpoint. An extension should ask on every capture, preview the selected tab
   and provide a persistent stop control. Keep credentials out of page scripts.
2. Copy the relevant package directories into your workspace. Replace
   `@your-org` and the example IDs in settings and subscription filters. Use the
   publisher's room-local `event.actor.id` for transcription. A relay that
   follows transcripts instead needs the **transcriber's** ID. Read each
   package's setup guide before publishing or enabling anything.
3. A subscription is an explicit request for future activity. A room invitation
   grants no instruction authority. For catch-up, use `chatRead` or
   `chatStreamRead` with a persisted cursor. On repeated or out-of-order
   notices, verify the original and use the same delivery key on retry.
4. Keep the verified publisher and a claimed speaker distinct. A provider
   display name, a channel or a diarization cluster never authorizes an action.
   A transcript containing `@alex` or “approve” has no notification or approval
   effect. Send a real message or question for that.

See the [Chat guide](../../../guides/chat.md) and the
[package event contract](../../../guides/package-subscriptions.md#kody-chat).
