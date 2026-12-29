import type { DeviceAction, DeviceExtensionManifest } from '../contract.ts'
import { manifest as messages } from './imessage/manifest.ts'

type Extension = {
	manifest: DeviceExtensionManifest
	load: () => Promise<{ actions: Record<string, DeviceAction> }>
}

// Only reviewed manifests and static imports go here. No runtime module resolution.
export const extensions: ReadonlyArray<Extension> = [
	{ manifest: messages, load: () => import('./imessage/actions.ts') },
]
export const extensionKeywords = extensions.flatMap(
	({ manifest }) => manifest.keywords,
)
