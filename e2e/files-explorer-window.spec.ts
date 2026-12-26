import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { build } from 'esbuild'

// The real Files page over a generated workspace. Server functions never settle.
const fixture = `
import '@tanstack/redact/_all'
import { useState } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { createMemoryHistory, createRootRouteWithContext, createRoute, createRouter, RouterProvider, useSearch } from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { FilesPage } from './packages/worker/start/pages/files.tsx'
import { WorkspaceUploads } from './packages/worker/start/components/workspace-uploads.tsx'
import { SidebarPreferencesProvider } from './packages/worker/start/components/sidebar-preferences.tsx'
import { parseSidebarPreferences } from './packages/worker/universal/sidebar-preferences.ts'
const params = new URLSearchParams(location.search)
const access = { comment: true, write: true, delete: true, manage_access: true }
const at = '2026-07-04T12:45:00.000Z'
// Every twentieth item is a folder that holds the next nineteen.
const files = Array.from({ length: Number(params.get('files')) }, (_, index) => ({
	id: 'item-' + index,
	name: index % 20 ? 'Note ' + index + '.txt' : 'Folder ' + String(index).padStart(5, '0'),
	mediaType: index % 20 ? 'text/plain' : 'application/vnd.kody.directory',
	parentId: index % 20 ? 'item-' + (index - (index % 20)) : undefined,
	metadataVersion: 1, revisionId: 'revision-' + index, createdAt: at, updatedAt: at, revisions: [], access,
}))
// A name with no spaces, as an export or a hash often has.
if (params.has('long')) files.push({ ...files[1], id: 'long', name: 'L'.repeat(Number(params.get('long'))) + '.txt', parentId: undefined })
function Page() {
	const { file } = useSearch({ strict: false })
	const [collapsed, setCollapsed] = useState(new Set(['system:packages']))
	const selected = files.find((item) => item.id === file)
	return <FilesPage key={file} collapsed={collapsed} onToggleBranch={(id) => setCollapsed((previous) => {
		const next = new Set(previous)
		if (!next.delete(id)) next.add(id)
		return next
	})} data={{
		enabled: true, files, trashed: [], embeds: [], can_create: true, writes_enabled: true, canManageStorage: true,
		collaborationEnabled: false, personId: 'person', orgSlug: 'acme', head: {},
		storage: { usedBytes: 1, includedBytes: 1e9, external: false },
		selected: selected && { file: { ...selected, content: 'Hello', encoding: 'utf8' }, access },
	}} />
}
async function app() {
	const queryClient = new QueryClient()
	const root = createRootRouteWithContext()({})
	const page = createRoute({ getParentRoute: () => root, path: '/@{$orgSlug}/-/files', validateSearch: (search) => search, beforeLoad: ({ location }) => ({ actorKey: 'actor', pageLocation: { href: location.href } }), component: Page })
	const router = createRouter({ routeTree: root.addChildren([page]), context: { queryClient }, history: createMemoryHistory({ initialEntries: ['/@acme/-/files' + (params.has('open') ? '?file=' + params.get('open') : '')] }) })
	await router.load()
	return <QueryClientProvider client={queryClient}><RouterProvider router={router} InnerWrap={({ children }) => <SidebarPreferencesProvider value={parseSidebarPreferences(document.cookie)}><WorkspaceUploads>{children}</WorkspaceUploads></SidebarPreferencesProvider>} /></QueryClientProvider>
}
const container = document.getElementById('root')
if (params.has('hydrate')) {
	container.innerHTML = renderToString(await app())
	window.serverRows = container.querySelectorAll('nav[aria-label="Pages and files"] [data-workspace-item]').length
	window.hydrationErrors = []
	hydrateRoot(container, await app(), { onRecoverableError: (error) => window.hydrationErrors.push(String(error)) })
} else createRoot(container).render(await app())
`
let script: string
test.beforeAll(async () => {
	const result = await build({
		stdin: { contents: fixture, resolveDir: process.cwd(), loader: 'jsx' },
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'esm',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		loader: { '.wasm': 'empty', '.svg': 'dataurl', '.woff2': 'empty' },
		alias: {
			'#universal': resolve('packages/worker/universal'),
			// The app ships Redact in place of React.
			'react/jsx-runtime': '@tanstack/redact/jsx-runtime',
			'react/compiler-runtime': '@tanstack/redact/compiler-runtime',
			react: '@tanstack/redact',
			'react-dom/client': '@tanstack/redact/dom-client',
			'react-dom/server': '@tanstack/redact/server',
			'react-dom': '@tanstack/redact/dom',
		},
		define: {
			'process.env.NODE_ENV': '"production"',
			'import.meta.env': '{}',
		},
		plugins: [
			{
				name: 'server-functions',
				setup(builder) {
					builder.onResolve(
						{
							filter:
								/\?url$|^#start\/server\/|^#worker|^cloudflare:|^node:|^virtual:/,
						},
						({ path }) => ({ path, namespace: 'stub' }),
					)
					builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
						loader: 'js',
						contents: `module.exports = new Proxy({}, { get: (_, key) => key === '__esModule' ? false : () => new Promise(() => {}) })`,
					}))
				},
			},
		],
	})
	script = result.outputFiles[0]!.text
})

async function openPage(page: Page, query: string) {
	await page.route('https://files.test/**', (route) =>
		route.fulfill(
			new URL(route.request().url()).pathname === '/app.js'
				? { contentType: 'application/javascript', body: script }
				: {
						contentType: 'text/html; charset=utf-8',
						body: '<!doctype html><html lang="en"><body style="margin:0"><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
					},
		),
	)
	await page.goto(`https://files.test/?${query}`)
}

async function openWorkspace(page: Page, query: string, withExplorer = true) {
	await openPage(page, query)
	const explorer = page.getByRole('navigation', { name: 'Pages and files' })
	if (withExplorer)
		await expect(
			explorer.locator('[data-workspace-item]').first(),
		).toBeAttached()
	return {
		explorer,
		rows: explorer.locator('[data-workspace-item]'),
		row: (name: string) => explorer.getByRole('link', { name, exact: true }),
		scrollTo: (top: number) =>
			explorer.evaluate(async (nav, value) => {
				nav.parentElement!.scrollTop = value
				// The rows follow on the scroll event, in the next frame.
				for (let frame = 0; frame < 2; frame++)
					await new Promise(requestAnimationFrame)
			}, top),
	}
}

test('the Files browser links to Trash while the explorer is hidden', async ({
	page,
}) => {
	await openPage(page, 'files=40')
	const trash = page
		.getByRole('region', { name: 'Document' })
		.getByRole('link', { name: 'Trash', exact: true })
	await expect(trash).toBeVisible()
	await expect(trash).toHaveAttribute('href', '/@acme/-/files?trash=1')
})

test('Move stays disabled until another destination is chosen', async ({
	page,
}) => {
	await openWorkspace(page, 'files=60&open=item-0', false)
	await page.getByRole('button', { name: 'Detailed list', exact: true }).click()
	await page
		.getByRole('row')
		.filter({ hasText: 'Note 3.txt' })
		.getByRole('link', { name: 'Note 3.txt' })
		.click({ button: 'right' })
	await page.getByRole('menuitem', { name: 'Move to…' }).click()
	const dialog = page.getByRole('dialog', { name: 'Move to Note 3.txt' })
	const destination = dialog.getByRole('combobox', { name: 'Destination' })
	await expect(destination).toHaveValue('item-0')
	const move = dialog.getByRole('button', { name: 'Move', exact: true })
	await expect(move).toBeDisabled()
	await destination.selectOption({ label: 'Folder 00020' })
	await expect(move).toBeEnabled()
	await destination.selectOption({ label: 'Folder 00000' })
	await expect(move).toBeDisabled()
})

test('a large workspace renders a window of rows and keeps the open file, focus, and keyboard order', async ({
	page,
}) => {
	const { explorer, rows, row, scrollTo } = await openWorkspace(
		page,
		'files=2000&open=item-1510',
	)
	const open = row('Note 1510.txt')
	await expect(open).toBeInViewport({ ratio: 0.9 })
	await expect(open).toHaveAttribute('aria-current', 'page')
	expect(await rows.count()).toBeLessThan(80)
	expect(await page.evaluate(() => window.scrollY)).toBe(0)
	const item = explorer.getByRole('listitem').filter({
		has: page.locator('[data-workspace-item="item-1510"]'),
	})
	await expect(item).toHaveAttribute('aria-setsize', '2000')
	// Names sort as text, so the test reads the position of its neighbor.
	const position = Number(await item.getAttribute('aria-posinset'))
	const after = explorer.locator(`[aria-posinset="${position + 1}"]`)

	// Focus survives leaving the window, and Tab continues from that row.
	await open.focus()
	await scrollTo(0)
	await expect(row('Folder 00000')).toBeInViewport()
	await expect(open).not.toBeInViewport()
	await expect(open).toBeFocused()
	await page.keyboard.press('Tab')
	await expect(after.getByRole('link')).toBeFocused()
	await expect(after).toBeInViewport()
	await page.keyboard.press('Shift+Tab')
	await expect(open).toBeFocused()

	// Folders still open from the keyboard and keep focus.
	await scrollTo(0)
	const collapse = explorer.getByRole('button', {
		name: 'Collapse Folder 00000',
	})
	await collapse.press('Enter')
	const expand = explorer.getByRole('button', { name: 'Expand Folder 00000' })
	await expect(expand).toBeFocused()
	await expect(item).toHaveAttribute('aria-setsize', '1981')

	// A search reaches rows outside the window and names their folder.
	await page
		.getByRole('searchbox', { name: 'Find pages and files' })
		.fill('note 777')
	await expect(rows).toHaveCount(1)
	await expect(rows).toHaveText('Note 777.txtFolder 00760')
})

test('Escape from a list row menu opened on a plain cell returns focus to the row', async ({
	page,
}) => {
	await openWorkspace(page, 'files=40&open=item-0', false)
	await page.getByRole('button', { name: 'Detailed list', exact: true }).click()
	const row = page.getByRole('row').filter({ hasText: 'Note 3.txt' })
	await row.getByRole('cell').nth(1).click({ button: 'right' })
	await expect(page.getByRole('menu')).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(page.getByRole('menu')).toHaveCount(0)
	await expect(row.getByRole('link', { name: 'Note 3.txt' })).toBeFocused()
})

test('the Detailed list names the type of a file', async ({ page }) => {
	await page.addInitScript(() =>
		localStorage.setItem('kody.files.view', 'list'),
	)
	await page.setViewportSize({ width: 1280, height: 800 })
	await openPage(page, 'files=40&open=item-0')
	const table = page.getByRole('table', { name: 'Workspace items' })
	await expect(
		table
			.getByRole('row')
			.filter({ hasText: 'Note 1.txt' })
			.locator('td[data-label="Type"]'),
	).toHaveText('Text')
})

test('files dropped on a folder that started outside the window go into it', async ({
	page,
}, testInfo) => {
	const { explorer, rows, row, scrollTo } = await openWorkspace(
		page,
		'files=2000&open=item-1',
	)
	const upload = testInfo.outputPath('dropped.txt')
	await writeFile(upload, 'dropped')
	const box = (await explorer.locator('xpath=..').boundingBox())!
	const session = await page.context().newCDPSession(page)
	const drag = (type: 'dragEnter' | 'dragOver' | 'drop', y: number) =>
		session.send('Input.dispatchDragEvent', {
			type,
			x: box.x + 80,
			y,
			data: { items: [], files: [upload], dragOperationsMask: 1 },
		})
	const target = row('Folder 00200')
	await expect(target).toHaveCount(0)

	// Holding the drag at the bottom edge scrolls the explorer.
	await drag('dragEnter', box.y + 100)
	await expect(async () => {
		await drag('dragOver', box.y + box.height - 4)
		await expect(target).toBeInViewport({ ratio: 0.9, timeout: 50 })
	}).toPass({ intervals: [20], timeout: 20_000 })
	// Aim again until the edge scrolling has stopped under the pointer.
	const hint = page.getByText('Upload to Folder 00200')
	let y = 0
	await expect(async () => {
		y = (await target.boundingBox())!.y + 10
		await drag('dragOver', y)
		await expect(hint).toBeVisible({ timeout: 100 })
	}).toPass({ intervals: [50], timeout: 5000 })
	expect(await rows.count()).toBeLessThan(80)

	await drag('drop', y)
	await expect(page.getByRole('region', { name: 'Uploads' })).toContainText(
		'Folder 00200',
	)

	// A row the list jumps away from still gets its leave event. The page counts
	// them to know when the drag has left, so a lost one strands the hint.
	await page.evaluate(() => {
		let inside = 0
		addEventListener('dragenter', () => inside++, true)
		addEventListener('dragleave', () => inside--, true)
		Reflect.set(window, 'dragsInside', () => inside)
	})
	await scrollTo(0)
	await drag('dragEnter', box.y + 200)
	for (const top of [6000, 0, 9000]) {
		await scrollTo(top)
		await drag('dragOver', box.y + 200)
	}
	expect(
		await page.evaluate(() =>
			(Reflect.get(window, 'dragsInside') as () => number)(),
		),
	).toBe(1)
})

test('the Detailed list on a phone sorts by size and by date', async ({
	page,
}) => {
	await page.addInitScript(() =>
		localStorage.setItem('kody.files.view', 'list'),
	)
	await page.setViewportSize({ width: 390, height: 844 })
	await openPage(page, 'files=40')
	const table = page.getByRole('table', { name: 'Workspace items' })
	const heading = (name: string) => table.getByRole('columnheader', { name })
	const row = table.getByRole('row').filter({ hasText: 'Folder 00020' })
	// The fixture's files have no size, so the cell is read by its display.
	const cell = (label: string) => row.locator(`td[data-label="${label}"]`)
	await expect(heading('Type')).toBeHidden()
	await expect(heading('Modified')).toBeInViewport({ ratio: 1 })
	await expect(cell('Modified')).toHaveCSS('display', 'flex')
	await expect(cell('Size')).toHaveCSS('display', 'none')

	// The value beside the name follows the sort.
	await heading('Size').getByRole('button').click()
	await expect(heading('Size')).toHaveAttribute('aria-sort', 'ascending')
	await expect(cell('Size')).toHaveCSS('display', 'flex')
	await expect(cell('Modified')).toHaveCSS('display', 'none')
	await heading('Modified').getByRole('button').click()
	await expect(heading('Modified')).toHaveAttribute('aria-sort', 'ascending')
	await expect(cell('Modified')).toHaveCSS('display', 'flex')
	expect(
		await page.evaluate(
			() =>
				document.documentElement.scrollWidth -
				document.documentElement.clientWidth,
		),
	).toBe(0)
})

test('a large workspace hydrates its server rows in place', async ({
	page,
}) => {
	const { explorer, rows, row } = await openWorkspace(
		page,
		'files=2000&open=item-1510&hydrate',
	)
	await expect(row('Note 1510.txt')).toBeInViewport({ ratio: 0.9 })
	const result = await page.evaluate(() => ({
		errors: Reflect.get(window, 'hydrationErrors') as Array<string>,
		serverRows: Reflect.get(window, 'serverRows') as number,
	}))
	expect(result.errors).toEqual([])
	expect(result.serverRows).toBeLessThan(80)
	expect(result.serverRows).toBeGreaterThan(20)

	// The menu acts on its own row, and closing it returns to that row.
	const open = row('Note 1510.txt')
	await open.focus()
	await page.keyboard.press('Shift+F10')
	await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(open).toBeFocused()
	expect(await rows.count()).toBeLessThan(80)
	await expect(explorer.getByRole('list')).toHaveCount(1)
})

// The saved view is in the cookie, so the server renders the browser itself.
for (const view of ['columns', 'icons', 'list', 'gallery'])
	test(`the ${view} view hydrates its server items in place`, async ({
		page,
	}) => {
		await page.context().addCookies([
			{
				name: 'kody-sidebar',
				url: 'https://files.test/',
				value: encodeURIComponent(
					JSON.stringify({
						files: {
							view,
							thumbnailSize: 132,
							columnWidth: 220,
							columnWidths: [],
						},
						viewport: 1920,
					}),
				),
			},
		])
		await page.setViewportSize({ width: 1920, height: 900 })
		await openPage(page, 'files=2000&hydrate')
		const items = page.locator('[data-browser-item], tbody tr')
		await expect(items.first()).toBeVisible()
		// The first measure replaces the server window with the real one.
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						document.querySelector(
							'[data-virtual-collection], [aria-label="Gallery filmstrip"], [aria-label="Workspace items rows"]',
						)?.clientHeight,
				),
			)
			.toBeGreaterThan(0)
		await page.evaluate(() => new Promise(requestAnimationFrame))
		expect(
			await page.evaluate(() => Reflect.get(window, 'hydrationErrors')),
		).toEqual([])
	})

test('an ordinary workspace renders every row', async ({ page }) => {
	const { explorer, rows } = await openWorkspace(page, 'files=300&open=item-1')
	await expect(rows).toHaveCount(300)
	await expect(explorer.getByRole('list')).toHaveCount(0)
})

test('a long name in the Detailed list leaves the other columns on screen', async ({
	page,
}) => {
	await page.addInitScript(() =>
		localStorage.setItem('kody.files.view', 'list'),
	)
	await page.setViewportSize({ width: 1280, height: 800 })
	await openPage(page, 'files=40&long=160')
	const table = page.getByRole('table', { name: 'Workspace items' })
	const name = table.getByText(`${'L'.repeat(160)}.txt`)
	await expect(name).toBeVisible()
	await expect(
		table.getByRole('columnheader', { name: 'Modified' }),
	).toBeInViewport({ ratio: 1 })
	expect(
		await name.evaluate((element) => element.scrollWidth > element.clientWidth),
	).toBe(true)
	await expect(name).toHaveAttribute('title', `${'L'.repeat(160)}.txt`)
})

test('an empty folder offers a new page and an upload into that folder', async ({
	page,
}, testInfo) => {
	// An open folder shows the browser, without the explorer.
	await openWorkspace(page, 'files=1&open=item-0', false)
	const empty = page.getByRole('region', { name: 'Preview Folder 00000' })
	await expect(empty.getByRole('link', { name: 'New page' })).toHaveAttribute(
		'href',
		/[?&]parent=item-0(&|$)/,
	)
	const upload = testInfo.outputPath('first.txt')
	await writeFile(upload, 'first')
	const chooser = page.waitForEvent('filechooser')
	await empty.getByRole('button', { name: 'Upload files' }).click()
	await (await chooser).setFiles(upload)
	await expect(page.getByRole('region', { name: 'Uploads' })).toContainText(
		'Folder 00000',
	)
})
