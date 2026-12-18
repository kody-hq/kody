import {
	needsPublicTimelineRedaction,
	projectWorkspacePresentationForAudience,
	type PresentationAudienceData,
} from '#universal/workspace-presentation.ts'
import { appCompute } from '#worker/app-compute-binding.ts'
import { readBundleJson } from '#worker/package-runtime/bundle-rpc-stream.ts'
import type { importHyperFramesPresentation } from './hyperframes-import.ts'

export async function preparePublicPresentation(
	content: string,
	approvedSnapshots?: PresentationAudienceData,
) {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
		const { deck, timelineHtml } = projectWorkspacePresentationForAudience(
			content,
			approvedSnapshots,
		)
		if (!needsPublicTimelineRedaction(timelineHtml))
			return JSON.stringify({ ...deck, timelineHtml })
		const result = await appCompute().redactPresentationTimeline(timelineHtml)
		if (!result.ok) throw new Error(result.message)
		return JSON.stringify({ ...deck, timelineHtml: result.value })
	} else if (
		typeof __KODY_ORIGIN_ENGINE_LOADER__ !== 'undefined' &&
		__KODY_ORIGIN_ENGINE_LOADER__
	) {
		const { deck, timelineHtml } = projectWorkspacePresentationForAudience(
			content,
			approvedSnapshots,
		)
		if (!needsPublicTimelineRedaction(timelineHtml))
			return JSON.stringify({ ...deck, timelineHtml })
		const { presentationEngine } = await import('./origin-engine-loader.ts')
		const result =
			await presentationEngine().redactPresentationTimeline(timelineHtml)
		if (!result.ok) throw new Error(result.message)
		return JSON.stringify({ ...deck, timelineHtml: result.value })
	} else {
		const { publicWorkspacePresentation } =
			await import('#universal/public-workspace-presentation.ts')
		return publicWorkspacePresentation(content, approvedSnapshots)
	}
}

export async function validatePresentationTimeline(
	fileId: string,
	html: string,
	requiredSceneIds: Array<string>,
) {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
		const result = await appCompute().importHyperFrames(
			fileId,
			Response.json({ html, requiredSceneIds }).body!,
		)
		if (!result.ok) throw new Error(result.message)
		return readBundleJson<
			Awaited<ReturnType<typeof importHyperFramesPresentation>>
		>(result.value)
	} else if (
		typeof __KODY_ORIGIN_ENGINE_LOADER__ !== 'undefined' &&
		__KODY_ORIGIN_ENGINE_LOADER__
	) {
		const { presentationEngine } = await import('./origin-engine-loader.ts')
		const result = await presentationEngine().importHyperFrames(
			fileId,
			html,
			undefined,
			requiredSceneIds,
		)
		if (!result.ok) throw new Error(result.message)
		return result.value
	} else {
		const { importHyperFramesPresentation } =
			await import('./hyperframes-import.ts')
		return importHyperFramesPresentation(fileId, html, requiredSceneIds)
	}
}
