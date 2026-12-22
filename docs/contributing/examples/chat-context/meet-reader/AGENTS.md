# Meet reader

## Imports

```js
import read from 'kody:@your-org/meet-reader/read'
```

## Smoke tests

Use the mock in the parent example. A completed transcript yields one batch and
a continuation or null. No Chat event should be written by this package. Test
the name, state, speaker IDs, ordering, long lines and failures.

## Edge cases

Never log captions, tokens or dial-in details. Do not send raw links or accept
arbitrary fetch targets. Check consent, audience and data retention before
publishing with the separate source package.
