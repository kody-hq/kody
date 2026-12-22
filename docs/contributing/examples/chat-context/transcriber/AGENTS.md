# Chat transcriber

## Imports

```js
import inspect from 'kody:@your-org/chat-transcriber/inspect'
```

## Smoke tests

Use `inspect` with a real completed recording in the configured room. Try
`kody dev emit chat.media --body ../recording.json --target mock` with the
fixture. Synthetic notices must never send audio. Run the local proof in the
parent directory before enabling the subscription.

## Edge cases

Reject any other source, room, open or interrupted recording. Never forward
recordings through a URL in a message. Check duplicate notices and missing
chunks. Only publish named speakers from an explicit provider transcript, never
by guessing a voice.
