import { z } from 'zod'
import type { BuildRequestV1 } from '@kody-internal/shared/build-contract.ts'
import {
	type EcpCapabilities,
	ecpPublishBuildFeature,
	ecpAssetBuildFeature,
} from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

type BuildRequirements = Pick<
	BuildRequestV1,
	'packageId' | 'version' | 'assetDirectory'
>
const buildOffer = z.union([
	z.boolean(),
	z.object({
		suitable: z.boolean(),
		estimatedSeconds: z.number().nonnegative().optional(),
		estimatedCost: z.number().nonnegative().optional(),
		reason: z.string().optional(),
	}),
])
type BuildOffer = z.infer<typeof buildOffer>
export type BuildCandidate<T extends BuildRequirements = BuildRequirements> = {
	canBuild: (task: T) => BuildOffer | Promise<BuildOffer>
}

export const cloudBuilder = {
	canBuild: (task) => task.version === 1 && task.assetDirectory === null,
} satisfies BuildCandidate

// The daemon advertises local policy when it connects. No source or ticket
// is sent to a machine to ask whether it supports the job.
export function contextBuilder(capabilities: EcpCapabilities) {
	const features = capabilities.features ?? []
	return {
		canBuild: (task) =>
			task.version === 1 &&
			features.includes(ecpPublishBuildFeature) &&
			(!task.assetDirectory ||
				(features.includes(ecpAssetBuildFeature) &&
					capabilities.assetBuildPackageId === task.packageId)),
	} satisfies BuildCandidate
}

// Only an explicit decline permits trying the next approved builder.
export function readBuildOffer(value: unknown): BuildOffer {
	const result = buildOffer.safeParse(value)
	if (result.success) return result.data
	throw new McpCallerError(
		'Expected canBuild to return a boolean or a valid suitability offer.',
	)
}
