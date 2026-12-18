import { WorkerEntrypoint } from 'cloudflare:workers'
import { prepareHyperframesComposition } from '#universal/hyperframes-composition.ts'
import { publicTimelineHtml } from '#universal/public-workspace-presentation.ts'
import { importHyperFramesPresentation } from './hyperframes-import.ts'
import { assemblePresentationBundle } from './presentation-bundle.ts'

export class PresentationEngineEntrypoint extends WorkerEntrypoint {
	async importHyperFrames(
		fileId: string,
		html: string,
		assets?: Parameters<typeof assemblePresentationBundle>[1],
		requiredSceneIds?: Array<string>,
	) {
		try {
			const source = assets ? assemblePresentationBundle(html, assets) : html
			return {
				ok: true as const,
				value: await importHyperFramesPresentation(
					fileId,
					source,
					requiredSceneIds,
				),
			}
		} catch (error) {
			return {
				ok: false as const,
				message:
					error instanceof Error
						? error.message
						: 'Could not import the HyperFrames deck.',
			}
		}
	}

	async redactPresentationTimeline(html: string) {
		try {
			return { ok: true as const, value: publicTimelineHtml(html) }
		} catch (error) {
			return {
				ok: false as const,
				message:
					error instanceof Error
						? error.message
						: 'Could not prepare the public timeline.',
			}
		}
	}

	async prepareHyperframesComposition(
		...args: Parameters<typeof prepareHyperframesComposition>
	) {
		try {
			return {
				ok: true as const,
				value: prepareHyperframesComposition(...args),
			}
		} catch (error) {
			return {
				ok: false as const,
				message:
					error instanceof Error
						? error.message
						: 'Could not prepare the presentation composition.',
			}
		}
	}
}
