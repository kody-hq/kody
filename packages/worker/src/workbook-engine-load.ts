import type * as WorkbookEngine from './files/workbook-engine-module.ts'

/** Wrangler inlines ordinary dynamic imports. Only the explicitly allowlisted
 * additional module stays out of the platform and runtime startup scripts. */
function loadEngine(): Promise<typeof WorkbookEngine> {
	return import('./node_modules/.kody-generated/workbook-engine.mjs')
}

export { loadEngine as loadWorkbookFormulas }

export async function loadWorkbookNumberFormat(): Promise<
	typeof WorkbookEngine.numfmt.format
> {
	return (await loadEngine()).numfmt.format
}

// Keep the existing asynchronous reference API. Both Wrangler aliases resolve
// here, so the calculation and rewrite operations share one engine instance.
export const loadWorkbookFormulaOffsetter: typeof WorkbookEngine.loadWorkbookFormulaOffsetter =
	async () => (await loadEngine()).loadWorkbookFormulaOffsetter()

export const loadWorkbookSheetReferenceRewriter: typeof WorkbookEngine.loadWorkbookSheetReferenceRewriter =
	async () => (await loadEngine()).loadWorkbookSheetReferenceRewriter()

export const loadWorkbookRangeMoveReferenceRewriter: typeof WorkbookEngine.loadWorkbookRangeMoveReferenceRewriter =
	async () => (await loadEngine()).loadWorkbookRangeMoveReferenceRewriter()

export const loadWorkbookLineReferenceRewriter: typeof WorkbookEngine.loadWorkbookLineReferenceRewriter =
	async () => (await loadEngine()).loadWorkbookLineReferenceRewriter()

export const loadWorkbookLineInsertionRewriter: typeof WorkbookEngine.loadWorkbookLineInsertionRewriter =
	async () => (await loadEngine()).loadWorkbookLineInsertionRewriter()

export const loadWorkbookExcelFormulaRewriter: typeof WorkbookEngine.loadWorkbookExcelFormulaRewriter =
	async () => (await loadEngine()).loadWorkbookExcelFormulaRewriter()
