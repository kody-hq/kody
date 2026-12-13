import { createElement } from 'react'
import { expect, test } from 'vitest'
import {
	contextFixture,
	pageFixture,
} from '../test-support/execution-contexts-fixtures.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { ExecutionContextsRoute } from './execution-contexts.tsx'

const path = '/@jane/-/execution-contexts'

function render(payload: ReturnType<typeof pageFixture>) {
	const currentHref = payload.cursor ? `${path}?cursor=${payload.cursor}` : path
	return renderStartPage(
		createElement(ExecutionContextsRoute, {
			payload,
			selectedId: null,
			currentHref,
		}),
		currentHref,
	)
}

test('a list that fits on one page renders no pagination controls', async () => {
	const html = await render(pageFixture())
	expect(html).toContain('my-laptop')
	expect(html).not.toContain('execution-contexts-pagination')
})

test('the first page names off-page chain entries and links to the next page and back', async () => {
	const late = contextFixture({ id: 'ec_late', name: 'late-box' })
	const firstPage = pageFixture({
		nextCursor: 'page2',
		chain: {
			entries: [{ kind: 'context', id: late.id, usable: true }],
			strict: true,
			updatedAt: null,
			updatedBy: null,
		},
		chainContexts: [late],
	})
	const first = await render(firstPage)
	expect(first).toContain('late-box')
	expect(first).not.toContain('No context in your chain is online')
	expect(first).toContain(`href="${path}?cursor=page2"`)
	expect(first).not.toContain('First page')

	const last = await render({
		...firstPage,
		cursor: 'page2',
		nextCursor: null,
		contexts: [late],
		chainContexts: [],
	})
	expect(last).toContain('First page')
	expect(last).toContain(`href="${path}"`)
	expect(last).not.toContain('Next page')
})
