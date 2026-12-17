import epicOxfmt from '@epic-web/config/oxfmt'
import { defineConfig } from 'oxfmt'

/**
 * Shared Oxfmt config: epic-web preset plus Kody-specific ignores.
 * Oxfmt has no `extends`; spread the preset and override locally.
 */
export default defineConfig({
	...epicOxfmt,
	ignorePatterns: [
		...(epicOxfmt.ignorePatterns ?? []),
		// Prefer the worker env example over a generic `!**/.env.example`.
		'!packages/worker/.env.example',
		// TanStack Router regenerates this file with its own formatter.
		'packages/worker/start/routeTree.gen.ts',
		'packages/worker/start/routeTree.gen.check.ts',
		// Written by `npm run capabilities:manifest`.
		'packages/worker/src/mcp/capabilities/capability-manifest.generated.mjs',
		// Capacitor and Xcode generate these mobile spike files.
		'packages/mobile/ios/App/CapApp-SPM/symlinks/**',
		'packages/mobile/ios/App/App/Assets.xcassets/**',
	],
})
