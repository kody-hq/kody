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

Lifecycle, daemon behavior and machine access:
[execution contexts](./execution-contexts.md).
