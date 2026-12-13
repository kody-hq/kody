# HyperFrames import

Use `presentationImportHyperFrames` to import a slideshow manifest and its
shared HTML timeline as a Files presentation. Review `importDiagnostics` on the
resulting deck before sharing.

## Prepare the bundle

- Provide one HyperFrames slideshow manifest and inline nested compositions.
  Bundle assets using the exact URLs that the HTML refers to. Kody serves the
  supported runtime locally; see the
  [vendor asset list](../../../packages/worker/universal/hyperframes-vendor.ts).
- Use `timeline_asset` with a file ID and a write ID above the 64 KiB inline
  limit. The deck points to an immutable revision of a sibling HTML file. The
  [import capability](../../../packages/worker/src/mcp/capabilities/files/domain.ts)
  supports timelines up to 16 MiB.
- Preserve `animationFragments` for animation cues between the reveal stops Kody
  uses to navigate. Put speaker notes in the manifest's `notes` fields: the
  [import test](../../../packages/worker/src/files/hyperframes-import.node.test.ts)
  covers moving slide notes into the deck and omitting manifest notes from the
  timeline.
