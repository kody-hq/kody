import { randomUUID } from 'node:crypto'
import { connectAppMcpClient } from '../tools/mcp-oauth-client.ts'
import {
	expect,
	test,
	waitForClientHydration,
	type Response,
} from './playwright-utils.ts'

const isFilesPageRead = (url: string) => {
	const id = new URL(url).pathname.match(/^\/_serverFn\/([^/]+)$/)?.[1]
	return Boolean(
		id &&
		Buffer.from(id, 'base64url')
			.toString()
			.includes('"export":"loadFilesPage_createServerFn_handler"'),
	)
}

test('opening files keeps the list on screen without downloading it again, and still picks up changes made elsewhere', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const username = `open-list-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await using mcp = await connectAppMcpClient(baseURL!, owner)
	// The same account acting from somewhere other than this browser tab.
	const elsewhere = async (code: string, params: unknown = {}) => {
		const result = await mcp.client.callTool({
			name: 'execute',
			arguments: {
				code: `import { kody } from 'kody:runtime'\nexport default async function main(input) { ${code} }`,
				params,
			},
		})
		expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
		return (result.structuredContent as { result: unknown }).result
	}
	const ids = {
		alpha: randomUUID(),
		bravo: randomUUID(),
		charlie: randomUUID(),
		delta: randomUUID(),
	}
	await elsewhere(
		`for (const [name, file_id] of Object.entries(input))
			await kody.fileCreate({ file_id, write_id: crypto.randomUUID(), name: name + '-listed.md', content: 'Text of ' + name + '.' })`,
		ids,
	)

	// Only capture the opens whose payloads we check. History navigation can
	// leave a read in flight when reload discards the old document’s bodies.
	const pending: Array<Promise<{ url: string; body: string }>> = []
	const captureRead = (response: Response) => {
		if (!isFilesPageRead(response.url())) return
		pending.push(
			response.text().then((body) => ({ url: response.url(), body })),
		)
	}
	const settled = async () => {
		await page.waitForLoadState('networkidle')
		return Promise.all(pending.splice(0, pending.length))
	}

	await login({ ...owner, mode: 'login' })
	// A deep link straight onto a file carries the list in the document.
	await page.goto(`/@${username}/-/files?file=${ids.alpha}`)
	await waitForClientHydration(page)
	const explorer = page.getByRole('navigation', { name: 'Pages and files' })
	const row = (name: string) =>
		explorer.getByRole('link', { name: `${name}-listed.md`, exact: true })
	await expect(page.getByText('Text of alpha.')).toBeVisible()
	await expect(page).toHaveTitle('alpha-listed.md | Kody')
	for (const name of ['alpha', 'bravo', 'charlie', 'delta'])
		await expect(row(name)).toBeVisible()
	await page.waitForLoadState('networkidle')

	// Opening another file reads that file, not the list.
	page.on('response', captureRead)
	await row('bravo').click()
	await expect(page.getByText('Text of bravo.')).toBeVisible()
	await expect(page).toHaveTitle('bravo-listed.md | Kody')
	const opened = await settled()
	expect(opened.length).toBeGreaterThan(0)
	for (const read of opened) {
		expect(read.body).toContain('bravo-listed.md')
		expect(read.body).not.toContain('charlie-listed.md')
		expect(read.body).not.toContain('delta-listed.md')
	}
	for (const name of ['alpha', 'bravo', 'charlie', 'delta'])
		await expect(row(name)).toBeVisible()
	await expect(row('bravo')).toHaveAttribute('aria-current', 'page')

	// A file created and one renamed elsewhere arrive with the next open.
	await elsewhere(
		`await kody.fileCreate({ file_id: crypto.randomUUID(), write_id: crypto.randomUUID(), name: 'echo-listed.md', content: 'Text of echo.' })
		const { files } = await kody.fileList({})
		const delta = files.find((file) => file.id === input.delta)
		await kody.fileManage({ file_id: delta.id, operation_id: crypto.randomUUID(), expected_version: delta.metadataVersion ?? 0, action: 'rename', name: 'foxtrot-listed.md' })`,
		ids,
	)
	await row('charlie').click()
	await expect(page.getByText('Text of charlie.')).toBeVisible()
	await expect(row('echo')).toBeVisible()
	await expect(row('foxtrot')).toBeVisible()
	await expect(row('delta')).toHaveCount(0)
	const changed = await settled()
	page.off('response', captureRead)
	expect(changed.some((read) => read.body.includes('echo-listed.md'))).toBe(
		true,
	)

	// Back and Forward show each file with the current list.
	await page.goBack()
	await expect(page.getByText('Text of bravo.')).toBeVisible()
	await expect(row('bravo')).toHaveAttribute('aria-current', 'page')
	await expect(row('echo')).toBeVisible()
	await settled()
	await page.goForward()
	await expect(page.getByText('Text of charlie.')).toBeVisible()
	await expect(row('foxtrot')).toBeVisible()
	await settled()

	// A reload on the file URL starts over from the whole list.
	await page.reload()
	await waitForClientHydration(page)
	await expect(page.getByText('Text of charlie.')).toBeVisible()
	for (const name of ['alpha', 'bravo', 'charlie', 'echo', 'foxtrot'])
		await expect(row(name)).toBeVisible()
	await page.waitForLoadState('networkidle')

	// A second tab has its own list and sees a file trashed elsewhere.
	await elsewhere(
		`const { files } = await kody.fileList({})
		const alpha = files.find((file) => file.id === input.alpha)
		await kody.fileManage({ file_id: alpha.id, operation_id: crypto.randomUUID(), expected_version: alpha.metadataVersion ?? 0, action: 'trash' })`,
		ids,
	)
	const second = await page.context().newPage()
	await second.goto(`/@${username}/-/files?file=${ids.bravo}`)
	const secondExplorer = second.getByRole('navigation', {
		name: 'Pages and files',
	})
	await expect(second.getByText('Text of bravo.')).toBeVisible()
	await expect(
		secondExplorer.getByRole('link', { name: 'echo-listed.md', exact: true }),
	).toBeVisible()
	await expect(
		secondExplorer.getByRole('link', { name: 'alpha-listed.md', exact: true }),
	).toHaveCount(0)
	await second.close()

	// The first tab drops the trashed file on its next open.
	await expect(row('alpha')).toBeVisible()
	await row('bravo').click()
	await expect(page.getByText('Text of bravo.')).toBeVisible()
	await expect(row('alpha')).toHaveCount(0)
	await expect(row('echo')).toBeVisible()
	await settled()
})

test('opening an older file keeps its neighbors and search reaches past the first 100', async ({
	page,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const username = `older-files-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await using mcp = await connectAppMcpClient(baseURL!, owner)
	const documents = Array.from({ length: 103 }, (_, index) => ({
		file_id: randomUUID(),
		name: `Invoice ${String(index).padStart(3, '0')}.md`,
	}))
	for (let start = 0; start < documents.length; start += 16) {
		const result = await mcp.client.callTool({
			name: 'execute',
			arguments: {
				code: `import { kody } from 'kody:runtime'
					export default async function main(input) {
						for (const doc of input.documents)
							await kody.fileCreate({ ...doc, write_id: crypto.randomUUID(), content:'Payment for '+doc.name })
					}`,
				params: { documents: documents.slice(start, start + 16) },
			},
		})
		expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
	}
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files?file=${documents.at(-1)!.file_id}`)
	await waitForClientHydration(page)
	const explorer = page.getByRole('navigation', { name: 'Pages and files' })
	const invoice = (index: number) =>
		explorer.getByRole('link', { name: documents[index]!.name, exact: true })
	const search = page.getByRole('searchbox', { name: 'Find pages and files' })
	await expect(invoice(3)).toBeVisible()
	await expect(invoice(0)).toHaveCount(0)
	await search.fill('Invoice 000')
	await expect(invoice(0)).toBeVisible()
	await search.clear()
	await expect(invoice(0)).toHaveCount(0)
	const more = page.getByRole('button', {
		name: 'Load more files',
		exact: true,
	})
	await more.click()
	await invoice(0).click()
	await expect(
		page.getByText('Payment for Invoice 000.md', { exact: true }),
	).toBeVisible()
	await expect(invoice(1)).toBeVisible()
	await expect(more).toHaveCount(0)
	await invoice(1).click()
	await expect(
		page.getByText('Payment for Invoice 001.md', { exact: true }),
	).toBeVisible()
	await expect(invoice(0)).toBeVisible()
})
