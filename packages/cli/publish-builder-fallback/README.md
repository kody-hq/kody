# Frozen v3 publish builder

`v3.bin` is the v3 builder from commit
`bccb945553a95522cb12db47708f3595cb1e6cc3`. It was produced by the workerd
builder build at that revision and packed with `packPublishBuilder` in
`tools/vite-publish-builder.ts`. Its SHA-256 digest is
`6f15af22401eaa2e8da285f24818d0927832a141ede341e4abf8a099cdf3ca93`.

The CLI build copies this exact file. It never regenerates it from the worker
source. New servers advertise a deployment-specific builder instead.
