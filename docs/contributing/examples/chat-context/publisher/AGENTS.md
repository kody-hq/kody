# Chat source

## Imports

```js
import meet from 'kody:@your-org/chat-source/meet'
import append from 'kody:@your-org/chat-source/append'
```

## Smoke tests

Use the example in README with fresh IDs and a disposable room. Retry once. Both
receipts must have the same sequence and thread ID. Confirm the actor matches
the profile that owns the source. The webhook entry is `./ingest`.

## Edge cases

Reject unknown part fields, late titles, empty bodies, gaps, and changes of
sender or format. A URL credential is sensitive. Check consent before capturing
anything. A timeout may indicate that a write committed without an
acknowledgement.
