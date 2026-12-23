import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import { spacingTokenCss } from './design-token-css.ts'
let script: string

test.beforeAll(async () => {
	const result = await build({
		stdin: {
			contents: `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { moveTableRow, toggleTableRow } from './packages/worker/start/commands/table-rows.ts'
import { RecordTable } from './packages/worker/start/pages/record-table.tsx'
const rows = Array.from({ length: 30 }, (_, i) => ({
	id: 'm' + i,
	values: { spend: i === 0 ? null : i - 5 },
	cells: { name: 'Member ' + i, spend: i === 0 ? 'n/a' : '$' + (i - 5), actions: <b>Act</b> },
}))
const columns = [{ key: 'name', label: 'Name', primary: true }]
Object.assign(window, { moveTableRow, toggleTableRow })
function Selectable() {
	const [value, onChange] = useState({})
	return (
		<RecordTable
			mode="none"
			ariaLabel="Members"
			rows={rows.slice(0, 3)}
			columns={columns}
			dataControls={{ selection: { value, onChange, canSelect: (row) => row.id !== 'm1', actions: () => null } }}
		/>
	)
}
createRoot(document.getElementById('root')).render(
	location.search === '?select' ? <Selectable /> : location.search === '?create' ? (
		<RecordTable
			mode="expand"
			ariaLabel="Members"
			rows={rows.slice(0, 3)}
			columns={columns}
			createRow={{ href: '/new', label: 'New member' }}
			record={<p>Create form</p>}
			dataControls={{ pageSize: false }}
		/>
	) : location.search === '?unsortable' ? (
		<RecordTable
			mode="none"
			ariaLabel="Members"
			rows={rows.slice(0, 3)}
			columns={columns}
			dataControls={{ sorting: false, initialState: { sorting: [{ id: 'name', desc: false }] } }}
		/>
	) : location.search === '?empty' ? (
		<RecordTable
			mode="none"
			ariaLabel="Members"
			emptyLabel="No members."
			countLabel="0 members"
			rows={[]}
			columns={columns}
			dataControls={{ manual: true, rowCount: 0, exportName: 'members' }}
		/>
	) : location.search === '?server' ? (
		<RecordTable
			mode="none"
			ariaLabel="Members"
			rows={rows.slice(0, 3)}
			columns={columns}
			dataControls={{ manual: true, pageSize: false, exportName: 'all', exportRows: async () => rows }}
		/>
	) :
	<RecordTable
		mode="none"
		ariaLabel="Members"
		emptyLabel="No members."
		rows={rows}
		columns={[
			{ key: 'name', label: 'Name', primary: true },
			{ key: 'spend', label: 'Spend', sortType: 'number' },
			{ key: 'actions', label: 'Actions', sortable: false, searchable: false },
		]}
		dataControls={{ search: { label: 'Search members' }, exportName: 'members', pageSize: location.search === '?all' ? false : undefined }}
	/>,
)`,
			resolveDir: process.cwd(),
			loader: 'tsx',
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		alias: { '#universal': resolve('packages/worker/universal') },
		define: { 'process.env.NODE_ENV': '"production"' },
		plugins: [
			{
				name: 'site-link-stub',
				setup(builder) {
					builder.onResolve({ filter: /site-link\.tsx$/ }, (args) => ({
						path: args.path,
						namespace: 'stub',
					}))
					builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
						loader: 'tsx',
						resolveDir: process.cwd(),
						contents: `export function SiteLink({href,children,resetScroll,...props}){return <a href={href} {...props}>{children}</a>}`,
					}))
				},
			},
		],
	})
	script = result.outputFiles[0]!.text
})

test('a table that owns its state sorts, searches, pages, and exports', async ({
	page,
}) => {
	await page.route('https://grid.test/**', (route) =>
		route.fulfill(
			new URL(route.request().url()).pathname === '/app.js'
				? { contentType: 'application/javascript', body: script }
				: {
						contentType: 'text/html',
						body: `<html><head><style>${spacingTokenCss}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
					},
		),
	)
	await page.goto('https://grid.test/')
	const names = page.locator('tbody td[data-primary]')
	await expect(names).toHaveCount(25)
	await page.getByRole('button', { name: 'Next page' }).click()
	await expect(names).toHaveCount(5)

	// Sorting returns to the first page; natural order puts 2 before 10.
	await page.getByRole('button', { name: 'Name', exact: true }).click()
	await expect(names).toHaveCount(25)
	await expect(names.nth(2)).toHaveText('Member 2')

	const spend = page.getByRole('columnheader', { name: /Spend/ })
	await spend.getByRole('button').click()
	if ((await spend.getAttribute('aria-sort')) !== 'ascending')
		await spend.getByRole('button').click()
	await expect(spend).toHaveAttribute('aria-sort', 'ascending')
	await expect(names.nth(0)).toHaveText('Member 0')
	await expect(names.nth(1)).toHaveText('Member 1')

	const search = page.getByRole('searchbox', { name: 'Search members' })
	await search.fill('member 1 ')
	await expect(names).toHaveCount(11)
	const pending = page.waitForEvent('download')
	await page.getByRole('button', { name: 'Export CSV' }).click()
	const download = await pending
	expect(download.suggestedFilename()).toBe('members.csv')
	const csv = await readFile(await download.path(), 'utf8')
	const lines = csv.split('\r\n')
	expect(lines).toHaveLength(12)
	expect(lines.slice(0, 2)).toEqual(['Name,Spend', 'Member 1,-4'])

	await search.fill('nobody')
	await expect(page.getByText('No rows match.')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Export CSV' })).toBeDisabled()
	await search.fill('')
	await expect(names).toHaveCount(25)

	// Paging off shows every row and no pager.
	await page.goto('https://grid.test/?all')
	await expect(names).toHaveCount(30)
	await expect(page.getByLabel('Rows per page')).toHaveCount(0)

	// An open create form stays first in either direction.
	await page.goto('https://grid.test/?create')
	const sortByName = page.getByRole('button', { name: 'Name', exact: true })
	for (const direction of ['ascending', 'descending']) {
		await sortByName.click()
		await expect(
			page.getByRole('columnheader', { name: /Name/ }),
		).toHaveAttribute('aria-sort', direction)
		await expect(names.first()).toHaveText('New member')
	}

	// A leftover sort is not announced once the list cannot sort.
	await page.goto('https://grid.test/?unsortable')
	const plainHeader = page.getByRole('columnheader', { name: 'Name' })
	await expect(plainHeader).toHaveText('Name')
	await expect(plainHeader).not.toHaveAttribute('aria-sort')

	// A server list exports every matching row, not only the loaded ones.
	await page.goto('https://grid.test/?server')
	await expect(names).toHaveCount(3)
	const all = page.waitForEvent('download')
	await page.getByRole('button', { name: 'Export CSV' }).click()
	const everyRow = await readFile(await (await all).path(), 'utf8')
	expect(everyRow.split('\r\n')).toHaveLength(31)

	// Rows without a link are reached by their checkbox, past any that cannot
	// be selected.
	await page.goto('https://grid.test/?select')
	const box = (index: number) =>
		page.getByRole('checkbox', { name: `Select m${index}` })
	await expect(box(1)).toBeDisabled()
	await page.evaluate('moveTableRow(1)')
	await expect(box(0)).toBeFocused()
	await page.evaluate('moveTableRow(1)')
	await expect(box(2)).toBeFocused()
	await page.evaluate('toggleTableRow()')
	await expect(box(2)).toBeChecked()
	await expect(box(0)).not.toBeChecked()

	// An empty grid has nothing to export, choose, stack, or page.
	await page.goto('https://grid.test/?empty')
	await expect(page.getByText('No members.')).toBeVisible()
	await expect(page.getByText('0 members')).toBeVisible()
	for (const name of ['Export CSV', 'Columns', 'Stack rows'])
		await expect(page.getByRole('button', { name })).toHaveCount(0)
	await expect(page.getByLabel('Rows per page')).toHaveCount(0)
})
