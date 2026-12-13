import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type {
	AdminPlatformFeedbackListItem,
	AdminPlatformFeedbackLoaderData,
} from '#universal/loader-data.ts'
import { WorkspaceLayoutContext } from '../workspace-layout-context.ts'
import { AdminPlatformFeedbackPage } from './admin-platform-feedback.tsx'

async function renderFeedback(details: string) {
	const currentHref = '/admin/platform-feedback?feedbackId=feedback-1'
	const feedback: AdminPlatformFeedbackListItem = {
		id: 'feedback-1',
		submitter_user_id: 'user-1',
		category: 'friction',
		summary_untrusted: 'Submit shows an error',
		status: 'open',
		reviewed_by_user_id: null,
		reviewed_at: null,
		created_at: '2025-01-01T00:00:00.000Z',
		updated_at: '2025-01-01T00:00:00.000Z',
	}
	const payload: AdminPlatformFeedbackLoaderData = {
		ok: true,
		feedback: [feedback],
		selectedFeedback: {
			...feedback,
			details_untrusted: details,
			admin_note: null,
			resolution_note: null,
			resolution_pr_urls: [],
			submitter: null,
		},
		page: 1,
		pageSize: 20,
		total: 1,
		statusFilter: null,
		categoryFilter: null,
	}
	const router = createRouter({
		routeTree: createRootRoute({
			component: () =>
				createElement(
					WorkspaceLayoutContext,
					{ value: true },
					createElement(AdminPlatformFeedbackPage, { payload, currentHref }),
				),
		}),
		history: createMemoryHistory(),
	})
	await router.load()

	return renderToStaticMarkup(createElement(RouterProvider, { router }))
}

test('admin feedback details render Markdown without trusting raw HTML or hiding link destinations', async () => {
	const html = await renderFeedback(
		[
			'**Reproduction**',
			'',
			'1. Run `submit`.',
			'2. Read the error.',
			'',
			'> Request failed.',
			'',
			'[Reference](https://example.com/docs)',
			'',
			'<img src=x onerror=alert(1)>',
			'',
			'[Unsafe](javascript:alert(1))',
		].join('\n'),
	)

	expect(html).toContain('Details (untrusted)')
	expect(html).toContain('<strong>Reproduction</strong>')
	expect(html).toMatch(/<ol[^>]*><li>Run <code[^>]*>submit<\/code>/)
	expect(html).toMatch(/<blockquote[^>]*><p[^>]*>Request failed\./)
	expect(html).toContain('href="https://example.com/docs"')
	expect(html).toContain(
		'>Reference</a> (<bdi dir="ltr">https://example.com/docs</bdi>)',
	)
	expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
	expect(html).not.toContain('<img src=x')
	expect(html).not.toContain('href="javascript:')
})

test('admin feedback shows the original plain text when Markdown renders nothing', async () => {
	const html = await renderFeedback('[reference]: https://example.com/docs')

	expect(html).toMatch(
		/<pre[^>]*>\[reference\]: https:\/\/example\.com\/docs<\/pre>/,
	)
})
