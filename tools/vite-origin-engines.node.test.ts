import { afterAll, beforeAll, expect, test } from 'vitest'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import {
	createWorkspaceWorkbook,
	readWorkspaceWorkbook,
} from '../packages/worker/universal/workspace-workbook.ts'
import type {
	PresentationEngineRpc,
	WorkbookEngineRpc,
} from '../packages/worker/src/files/origin-engine-loader.ts'
import {
	buildOriginEngineBundles,
	type BuiltOriginEngineBundles,
} from './vite-origin-engines.ts'

const decoder = new TextDecoder()

let bundles: BuiltOriginEngineBundles
let mf: Miniflare

async function callEngine<T>(
	target: 'WORKBOOK' | 'PRESENTATION',
	method: string,
	args: Array<unknown>,
): Promise<T> {
	const response = await mf.dispatchFetch('https://harness.test/rpc', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ target, method, args }),
	})
	expect(response.status).toBe(200)
	return (await response.json()) as T
}

beforeAll(async () => {
	bundles = await buildOriginEngineBundles()
	const common = {
		compatibilityDate: '2026-04-16',
		compatibilityFlags: ['nodejs_compat'],
	}
	mf = new Miniflare(
		convertV4MiniflareOptions({
			workers: [
				{
					...common,
					name: 'harness',
					modules: [
						{
							type: 'ESModule',
							path: 'index.js',
							contents: `export default {
								async fetch(request, env) {
									const { target, method, args } = await request.json();
									const result = await env[target][method](...args);
									return Response.json(result);
								},
							};`,
						},
					],
					serviceBindings: {
						WORKBOOK: {
							name: 'workbook-engine',
							entrypoint: 'WorkbookEngineEntrypoint',
						},
						PRESENTATION: {
							name: 'presentation-engine',
							entrypoint: 'PresentationEngineEntrypoint',
						},
					},
				},
				{
					...common,
					name: 'workbook-engine',
					modules: [
						{
							type: 'ESModule',
							path: 'index.js',
							contents: decoder.decode(bundles.workbook.bytes),
						},
					],
				},
				{
					...common,
					name: 'presentation-engine',
					modules: [
						{
							type: 'ESModule',
							path: 'index.js',
							contents: decoder.decode(bundles.presentation.bytes),
						},
					],
				},
			],
		}),
	)
}, 60_000)

afterAll(async () => {
	await mf?.dispose()
})

test('workbook-engine bundle runs formula evaluation and re2js inside workerd', async () => {
	const initial = JSON.stringify(createWorkspaceWorkbook())
	const sheet = readWorkspaceWorkbook(initial).sheets[0]!
	const [r0, r1, r2] = sheet.rows
	const [c0, c1] = sheet.columns

	const setResult = await callEngine<
		Awaited<ReturnType<WorkbookEngineRpc['patch']>>
	>('WORKBOOK', 'patch', [
		initial,
		{
			file_id: 'file-1',
			write_id: 'write-1',
			base_revision_id: 'rev-1',
			cells: [
				{ sheet_id: sheet.id, row_id: r0!, column_id: c0!, input: '10' },
				{ sheet_id: sheet.id, row_id: r1!, column_id: c0!, input: '25.5' },
				{
					sheet_id: sheet.id,
					row_id: r2!,
					column_id: c0!,
					input: '=SUM($A$1:$A$2)',
					numberFormatCode: '$#,##0.00',
				},
				{ sheet_id: sheet.id, row_id: r0!, column_id: c1!, input: 'item-123' },
			],
			replace_text: {
				sheet_id: sheet.id,
				query: 'item-(\\d+)',
				replacement: 'sku-$1',
				regex: true,
				match_case: false,
				match_entire_cell: false,
				include_formulas: false,
				scope: 'sheet',
			},
			sort_range: {
				sheet_id: sheet.id,
				first_row_id: r0!,
				last_row_id: r2!,
				first_column_id: c0!,
				last_column_id: c0!,
				rules: [{ column: c0!, direction: 'descending' }],
			},
		},
		null,
	])

	if (!setResult.ok)
		throw new Error(`workbook patch failed: ${setResult.message}`)
	const updated = readWorkspaceWorkbook(setResult.value)
	const updatedSheet = updated.sheets[0]!
	expect(updatedSheet.cells[`${r0}:${c1}`]?.input).toBe('sku-123')
	// =SUM($A$1:$A$2) evaluates to 35.5 inside Univer, so descending sort puts it first.
	expect(updatedSheet.cells[`${r0}:${c0}`]?.input).toBe('=SUM($A$1:$A$2)')

	const badResult = await callEngine<
		Awaited<ReturnType<WorkbookEngineRpc['patch']>>
	>('WORKBOOK', 'patch', [
		initial,
		{
			file_id: 'file-1',
			write_id: 'write-2',
			base_revision_id: 'rev-2',
			cells: [
				{
					sheet_id: '00000000-0000-0000-0000-000000000000',
					row_id: r0!,
					column_id: c0!,
					input: 'x',
				},
			],
		},
		null,
	])
	expect(badResult.ok).toBe(false)

	const copied = await callEngine<
		Awaited<ReturnType<WorkbookEngineRpc['appendCopiedSheet']>>
	>('WORKBOOK', 'appendCopiedSheet', [initial, initial, sheet.id])
	if (!copied.ok) throw new Error(`appendCopiedSheet failed: ${copied.message}`)
	const merged = readWorkspaceWorkbook(copied.value.content)
	expect(merged.sheets).toHaveLength(2)
	expect(merged.sheets[1]!.id).toBe(copied.value.sheetId)
	expect(merged.sheets[1]!.name).not.toBe(sheet.name)
})

test('presentation-engine bundle runs parse5 and postcss inside workerd', async () => {
	const html = `<!doctype html>
<link rel="stylesheet" href="css/deck.css">
<div data-composition-id="intro" data-label="Welcome"></div>
<script type="application/hyperframes-slideshow+json">
	{"slides":[{"sceneId":"intro","fragments":[0],"notes":"Private intro"}]}
</script>
<script src="https://cdn.jsdelivr.net/npm/@hyperframes/core@0.8.172/dist/hyperframe.runtime.iife.js"></script>
<script>window.__deckTimeline={pause(){}}</script>`
	const imported = await callEngine<
		Awaited<ReturnType<PresentationEngineRpc['importHyperFrames']>>
	>('PRESENTATION', 'importHyperFrames', [
		crypto.randomUUID(),
		html,
		{
			'css/deck.css': {
				encoding: 'utf8',
				content: 'h1 { color: #123456; }',
			},
		},
	])
	if (!imported.ok)
		throw new Error(`presentation import failed: ${imported.message}`)
	expect(imported.value.presentation.slides).toHaveLength(1)
	expect(imported.value.timelineHtml).toContain('color: #123456')

	const redacted = await callEngine<
		Awaited<ReturnType<PresentationEngineRpc['redactPresentationTimeline']>>
	>('PRESENTATION', 'redactPresentationTimeline', [imported.value.timelineHtml])
	if (!redacted.ok)
		throw new Error(`redactPresentationTimeline failed: ${redacted.message}`)
	expect(redacted.value).not.toContain('Private intro')

	const prepared = await callEngine<
		Awaited<ReturnType<PresentationEngineRpc['prepareHyperframesComposition']>>
	>('PRESENTATION', 'prepareHyperframesComposition', [
		imported.value.timelineHtml,
		imported.value.presentation.slides,
		'https://kody.codes/hyperframe.runtime.iife.js',
		{},
	])
	if (!prepared.ok)
		throw new Error(`prepareHyperframesComposition failed: ${prepared.message}`)
	expect(prepared.value.html).toContain('hyperframe.runtime.iife.js')
})
