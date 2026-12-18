import { expect, test, type Page } from '@playwright/test'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import { spacingTokenCss } from './design-token-css.ts'

let script: string

test.beforeAll(async () => {
	const result = await build({
		stdin: {
			resolveDir: resolve('packages/worker/start/pages'),
			loader: 'tsx',
			contents: `
			import {createRoot} from 'react-dom/client'
			import {WorkspaceWorkbookGrid} from './workspace-workbook-grid.tsx'
			const root=createRoot(document.getElementById('root'))
			const ids=()=>Array.from({length:100},()=>crypto.randomUUID())
			const rows=ids(),columns=ids()
			const sheet={id:crypto.randomUUID(),name:'Sheet 1',rows,columns,cells:{},frozenRow:2,frozenColumn:2,hiddenRows:[rows[2]],hiddenColumns:[columns[2]]}
			const cell=(r,c)=>rows[r]+':'+columns[c]
			sheet.cells[cell(99,0)]={input:'The widest column value is far below the initial viewport'}
			sheet.cells[cell(99,99)]={input:'End of sheet'}
			sheet.merges=[{id:crypto.randomUUID(),firstRow:rows[47],lastRow:rows[48],firstColumn:columns[3],lastColumn:columns[4]}]
			sheet.cells[cell(24,18)]={input:'Window-crossing value'}
			sheet.merges.push({id:crypto.randomUUID(),firstRow:rows[24],lastRow:rows[39],firstColumn:columns[18],lastColumn:columns[28]})
			const book={version:1,sheets:[sheet],namedRanges:[{name:'Destination',sheetId:sheet.id,firstRow:rows[95],lastRow:rows[95],firstColumn:columns[74],lastColumn:columns[74]},{name:'MergedDestination',sheetId:sheet.id,firstRow:rows[47],lastRow:rows[48],firstColumn:columns[3],lastColumn:columns[4]}]}
			function render(){
				root.render(<WorkspaceWorkbookGrid name="Local sheet" content={JSON.stringify(book)}
					onColumnResize={changes=>document.body.dataset.width=String(changes[0].width)}
					onRowResize={()=>{}}
					onCellsChange={(id,updates)=>{
						for(const {key,input} of updates)sheet.cells[key]={input}
						document.body.dataset.updates=JSON.stringify(updates.map(u=>u.input))
						render()
					}}
				/>)
			}
			window.addEventListener('remote-edit',()=>{
				sheet.cells[cell(1,1)]={input:'Updated elsewhere'}
				render()
			})
			render()
		`,
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		define: {
			'process.env.NODE_ENV': '"production"',
			'import.meta.env.BASE_URL': '"/"',
			'import.meta.env.DEV': 'false',
			'import.meta.env.PROD': 'true',
			'import.meta.env.SSR': 'false',
		},
		plugins: [
			{
				name: 'no-server',
				setup(builder) {
					builder.onResolve({ filter: /^#start\/server\// }, (args) => ({
						path: args.path,
						namespace: 'offline',
					}))
					builder.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({
						contents:
							'module.exports=new Proxy({},{get(){return ()=>{throw Error("Unexpected server call")}}})',
					}))
				},
			},
		],
	})
	script = result.outputFiles[0]!.text
})

test.beforeEach(async ({ page }) => {
	await page.route('**/*', (route) =>
		route.request().isNavigationRequest()
			? route.fulfill({
					contentType: 'text/html',
					body:
						'<!doctype html><html lang="en"><style>' +
						spacingTokenCss +
						'body{margin:0;font:16px Arial}*,*:before,*:after{box-sizing:border-box}</style><div id="root"></div></html>',
				})
			: route.abort(),
	)
	await page.goto('https://grid.test/')
	await page.addScriptTag({ content: script })
	await expect(cell(page, 'A1')).toBeVisible()
})

const cell = (page: Page, address: string) =>
	page.locator('[data-workbook-cell="' + address + '"] input').first()
async function go(page: Page, address: string) {
	const field = page.getByLabel('Cell address', { exact: true })
	await field.fill(address)
	await field.press('Enter')
}

test('keyboard jumps keep focus, skip hidden cells and retain frozen panes', async ({
	page,
}) => {
	await expect(page.locator('tbody tr[hidden] input')).toHaveCount(0)
	expect(await page.locator('tbody input').count()).toBeLessThan(640)
	await cell(page, 'B2').focus()
	await page.keyboard.press('ArrowDown')
	await expect(cell(page, 'B4')).toBeFocused()
	await page.keyboard.press('ArrowRight')
	await expect(cell(page, 'D4')).toBeFocused()
	await page.keyboard.press('Control+End')
	await expect(cell(page, 'CV100')).toBeFocused()
	await expect(cell(page, 'CV100')).toHaveValue('End of sheet')
	await expect(cell(page, 'A1')).toBeInViewport()
	await page.setViewportSize({ width: 720, height: 650 })
	await go(page, 'Destination')
	await expect(cell(page, 'BW96')).toBeFocused()
	await go(page, 'E49')
	await expect(cell(page, 'D48')).toBeFocused()
	await page.keyboard.press('Control+Home')
	await expect(cell(page, 'A1')).toBeFocused()
	await go(page, 'MergedDestination')
	await expect(cell(page, 'D48')).toBeFocused()
})

test('a partially visible merge keeps its anchor outside both window edges', async ({
	page,
}) => {
	const anchor = page.locator('[data-workbook-cell="S25"]')
	await anchor.evaluate((cell) => {
		const panel = cell.closest('[data-workbook-scroll-sheet]')!
		const bounds = cell.getBoundingClientRect()
		const frame = panel.getBoundingClientRect()
		panel.scrollBy(
			bounds.left - frame.left + bounds.width * 0.6,
			bounds.top - frame.top + bounds.height * 0.5,
		)
	})
	// The neighboring column and row have both left the rendered window.
	await expect(cell(page, 'AD37')).toBeInViewport()
	await expect(cell(page, 'R37')).toHaveCount(0)
	await expect(cell(page, 'AD25')).toHaveCount(0)
	await expect(anchor).toBeInViewport()
	await expect(anchor).toHaveAttribute('rowspan', '16')
	await expect(anchor).toHaveAttribute('colspan', '11')
	await expect(cell(page, 'S25')).toHaveValue('Window-crossing value')
})

test('an edit survives a remote update, Escape cancels, and range fill reads every keystroke', async ({
	page,
}) => {
	const input = cell(page, 'A1')
	await input.focus()
	await page.keyboard.type('first')
	await page.evaluate(() => window.dispatchEvent(new Event('remote-edit')))
	await expect(cell(page, 'B2')).toHaveValue('Updated elsewhere')
	await expect(input).toBeFocused()
	await expect(input).toHaveValue('first')
	await page.keyboard.press('ArrowLeft')
	await page.keyboard.type('X')
	await page.keyboard.press('Enter')
	await expect(input).toHaveValue('firsXt')
	await expect(cell(page, 'A2')).toBeFocused()
	await page.keyboard.type('cancel')
	await page.keyboard.press('Escape')
	await expect(cell(page, 'A2')).toHaveValue('')
	await go(page, 'BV90:BW91')
	await expect(cell(page, 'BW91')).toBeFocused()
	await page.keyboard.type('fill')
	await page.keyboard.press('Control+Enter')
	await expect(page.locator('body')).toHaveAttribute(
		'data-updates',
		'["fill","fill","fill","fill"]',
	)
})

test('formulas use the current caret and autofit measures distant values', async ({
	page,
}) => {
	await page
		.getByRole('separator', { name: 'Resize column A', exact: true })
		.press('Enter')
	await expect
		.poll(async () =>
			Number(await page.locator('body').getAttribute('data-width')),
		)
		.toBeGreaterThan(150)
	expect(await page.locator('tbody input').count()).toBeLessThan(640)
	await cell(page, 'B1').focus()
	await page.keyboard.type('=12+4')
	await page.keyboard.press('ArrowLeft')
	await page.keyboard.type('3')
	await page.keyboard.press('Enter')
	await expect(page.locator('body')).toHaveAttribute(
		'data-updates',
		'["=12+34"]',
	)
	await expect(cell(page, 'B1')).toHaveValue('46')
})
