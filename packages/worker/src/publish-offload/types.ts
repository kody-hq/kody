import type { UploadedPackageAppAssetFile } from '@kody-internal/shared/package-app-assets-declaration.ts'
import type { PublishedPackageArtifactBuildTarget } from '#worker/package-runtime/package-artifact-targets.ts'
import type { PublishBuildOrigin } from './policy.ts'

export type { PublishBuildStatus } from './publish-build-state.ts'

export { publishBuilderVersion } from '@kody-internal/shared/execution-context-protocol/frames.ts'

export type PublishBuildFileEntry = {
	path: string
	size: number
	sha256: string
}

export type PublishBuildModuleEntry = {
	sha256: string
	size: number
	/** Content-addressed chunks (sha256 hex), in order, that make the module. */
	chunks: Array<string>
}

export type PublishBuildTargetEntry = {
	kind: string
	bundleKind: 'app' | 'app-client' | 'module' | 'importable-module'
	artifactName: string | null
	entryPoint: string
	mainModule: string
	modules: Record<string, PublishBuildModuleEntry>
}

/** What a builder seals: the tree it built and every target it produced. */
export type PublishBuildDocument = {
	builderVersion: number
	commit: string
	files: Array<PublishBuildFileEntry>
	targets: Array<PublishBuildTargetEntry>
	appAssets?: Array<UploadedPackageAppAssetFile>
	/** Builder timing, shown to the publisher; never trusted. */
	buildMs?: number
}

export type UploadedPublishBuildRef = {
	buildId: string
	origin: PublishBuildOrigin
	contextName: string | null
}

export type UploadedPublishBuildTarget = {
	target: PublishedPackageArtifactBuildTarget
	/** Bytes the builder uploaded for the target, before linking. */
	uploadedBytes: number
}

/** The verified upload's targets and the staging key its batches read. */
export type StageUploadedPublishBuildResult =
	| {
			ok: true
			stagingKey: string
			targets: Array<UploadedPublishBuildTarget>
	  }
	| { ok: false; message: string }
