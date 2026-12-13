# Frozen v3 publish builder

`v3.bin` is the v3 builder from commit
`bccb945553a95522cb12db47708f3595cb1e6cc3`. It was produced by the workerd
builder build at that revision and packed with `packPublishBuilder` in
`tools/vite-publish-builder.ts`. The bundled callable typecheck harness was
patched to preserve entry file extensions in its generated imports. No other
JavaScript or WebAssembly payloads changed. Its SHA-256 digest is
`01a87ef911204fce5fc565e5df0bf3ddc983ce1e927991de30c6dc47543ed264`.

The CLI build copies this exact file. It never regenerates it from the worker
source. New servers advertise a deployment-specific builder instead.
