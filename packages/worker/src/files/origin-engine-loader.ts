import { env } from 'cloudflare:workers'
import type { prepareHyperframesComposition } from '#universal/hyperframes-composition.ts'
import type { importHyperFramesPresentation } from './hyperframes-import.ts'
import {
	presentationEngineArtifactPath,
	workbookEngineArtifactPath,
} from './origin-engine-artifacts.ts'
import type { assemblePresentationBundle } from './presentation-bundle.ts'
import type { applyWorkbookPatch } from './workbook-patch.ts'

declare global {
	const __KODY_ORIGIN_ENGINE_LOADER__: boolean | undefined
	const __KODY_WORKBOOK_ENGINE_DIGEST__: string | undefined
	const __KODY_PRESENTATION_ENGINE_DIGEST__: string | undefined
}

type RpcResult<T> = { ok: true; value: T } | { ok: false; message: string }

export type WorkbookEngineRpc = {
	patch(
		...args: Parameters<typeof applyWorkbookPatch>
	): Promise<RpcResult<Awaited<ReturnType<typeof applyWorkbookPatch>>>>
	appendCopiedSheet(
		targetContent: string,
		sourceContent: string,
		sourceSheetId: string,
	): Promise<RpcResult<{ content: string; sheetId: string }>>
}

export type PresentationEngineRpc = {
	importHyperFrames(
		fileId: string,
		html: string,
		assets?: Parameters<typeof assemblePresentationBundle>[1],
		requiredSceneIds?: Array<string>,
	): Promise<
		RpcResult<Awaited<ReturnType<typeof importHyperFramesPresentation>>>
	>
	redactPresentationTimeline(html: string): Promise<RpcResult<string>>
	prepareHyperframesComposition(
		...args: Parameters<typeof prepareHyperframesComposition>
	): Promise<RpcResult<ReturnType<typeof prepareHyperframesComposition>>>
}

const engineCompatibilityDate = '2026-04-16'

type OriginEngineBindings = {
	LOADER?: WorkerLoader
	ASSETS?: Fetcher
}

function getEngineBindings(): { LOADER: WorkerLoader; ASSETS: Fetcher } {
	const { LOADER, ASSETS } = env as unknown as OriginEngineBindings
	if (!LOADER) {
		throw new Error('Missing LOADER binding for origin engine isolate.')
	}
	if (!ASSETS) {
		throw new Error('Missing ASSETS binding for origin engine isolate.')
	}
	return { LOADER, ASSETS }
}

function loadOriginEngineEntrypoint<T>(
	workerId: string,
	artifactPath: string,
	entrypointName: string,
): T {
	const { LOADER, ASSETS } = getEngineBindings()
	const worker = LOADER.get(workerId, async () => {
		const response = await ASSETS.fetch(
			new Request(`https://assets.invalid${artifactPath}`),
		)
		if (!response.ok) {
			throw new Error(
				`Failed to load ${workerId} bundle (${String(response.status)}).`,
			)
		}
		const code = await response.text()
		return {
			compatibilityDate: engineCompatibilityDate,
			compatibilityFlags: ['nodejs_compat'],
			mainModule: 'index.js',
			modules: { 'index.js': code },
			globalOutbound: null,
		}
	})
	return worker.getEntrypoint(entrypointName) as unknown as T
}

export function workbookEngine(): WorkbookEngineRpc {
	const digest =
		typeof __KODY_WORKBOOK_ENGINE_DIGEST__ === 'string'
			? __KODY_WORKBOOK_ENGINE_DIGEST__
			: undefined
	if (!digest) {
		throw new Error('Missing __KODY_WORKBOOK_ENGINE_DIGEST__ build define.')
	}
	return loadOriginEngineEntrypoint<WorkbookEngineRpc>(
		`origin-workbook-engine-${digest}`,
		workbookEngineArtifactPath(digest),
		'WorkbookEngineEntrypoint',
	)
}

export function presentationEngine(): PresentationEngineRpc {
	const digest =
		typeof __KODY_PRESENTATION_ENGINE_DIGEST__ === 'string'
			? __KODY_PRESENTATION_ENGINE_DIGEST__
			: undefined
	if (!digest) {
		throw new Error('Missing __KODY_PRESENTATION_ENGINE_DIGEST__ build define.')
	}
	return loadOriginEngineEntrypoint<PresentationEngineRpc>(
		`origin-presentation-engine-${digest}`,
		presentationEngineArtifactPath(digest),
		'PresentationEngineEntrypoint',
	)
}
