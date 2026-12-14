import type { PublishBuildPlan } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { collectPublishedPackageArtifactTargets } from '#worker/package-runtime/package-artifact-targets.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { collectPackageTypecheckTargets } from '#worker/repo/checks.ts'
import { sha256Hex } from './module-hashes.ts'

export async function createPublishBuildPlan(input: {
	manifestPath: string
	bytes: Uint8Array | null
}): Promise<PublishBuildPlan> {
	if (!input.bytes) {
		throw new McpCallerError(
			`${input.manifestPath} is missing from the build tree.`,
		)
	}
	let manifest: ReturnType<typeof parseAuthoredPackageJson>
	try {
		manifest = parseAuthoredPackageJson({
			content: new TextDecoder().decode(input.bytes),
			manifestPath: input.manifestPath,
		})
	} catch (error) {
		throw new McpCallerError(getErrorMessage(error))
	}
	return {
		manifestSha256: await sha256Hex(input.bytes),
		rootManifest: manifest,
		artifactTargets: collectPublishedPackageArtifactTargets(manifest),
		typecheckTargets: collectPackageTypecheckTargets(manifest),
	}
}
