/** Keep the browser's independent chunks for editing, calculation and formatting.
 * Platform and runtime alias this loader to the deferred headless module. */
export function loadWorkbookFormulas() {
	return import('./workbook-formulas.ts')
}

export async function loadWorkbookNumberFormat() {
	return (await import('@univerjs/core')).numfmt.format
}
