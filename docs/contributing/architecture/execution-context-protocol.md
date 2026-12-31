# Execution Context Protocol (ECP) v1

Wire protocol between Kody and `kody daemon` machines. Code and test vectors are
the contract:
[`packages/shared/src/execution-context-protocol/`](../../../packages/shared/src/execution-context-protocol/)
(`protocol.node.test.ts`, `vectors/`). WebCrypto only, so the same code runs in
Workers and the CLI.

- **Envelopes** (`envelope.ts`): detached Ed25519 signatures over a base64url
  payload. Each use has its own ASCII prefix (`kody-ecp/1\n` frames,
  `kody-ecp-keys/1\n` key sets, `kody-ecp-http/1\n` HTTP requests), so a
  signature for one can never be replayed as another.
- **Frames** (`frames.ts`), **HTTP signatures** (`http-signature.ts`), **replay
  windows** (`replay.ts`) and **server keys** (`server-keys.ts`).

A publish build can request `streamOutput: true`. The daemon then sends signed
`run.log` frames with the run ID, a zero-based line offset, complete lines and
optional asset or bundle chunk counts. The session accepts only an active,
committed build with a server-assigned destination. The daemon keeps the
redacted transcript until the result is acknowledged. On reconnect it replays
the lines and the last upload count. RunLog records the next offset with the
lines so a replay can skip any overlap. Once the
[journal fills up](./run-records.md#package-build-history), RunLog advances the
offset even for output it discards. The session advances its saved offset only
after RunLog accepts the write.

For a committed run, the session saves the result before sending
`run.result.ack`. Log delivery never delays that save. The session also
acknowledges results for cancelled, finished and unknown runs, but ignores those
results.

The CLI and daemon cap each transcript at 1,024 entries and 262,144 characters.
After truncation, they keep space for upload counts at 5% intervals for each
transfer and up to 24 final diagnostic lines if the builder fails. Older daemons
can complete the same build without sending frames.

Lifecycle, daemon behavior and machine access:
[execution contexts](./execution-contexts.md).
