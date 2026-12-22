/** @jsxImportSource @emotion/react */
import { Suspense } from 'react'
import { createFileRoute, notFound } from '@tanstack/react-router'
import { staticDocumentHead } from '../components/document-head.ts'
import { preloadForPage, renderForPage } from '../pages/for/registry.ts'
import { findForAudience } from '#universal/for-audiences.ts'
export const Route = createFileRoute('/for/$audience')({
	staticData: {
		anonymousDocumentCache: 'marketing',
		shell: { gutters: 'page' },
		sessionVerification: 'public',
	},
	beforeLoad: ({ params }) => {
		const audience = findForAudience(params.audience ?? '')
		if (!audience) throw notFound()
		return { audience }
	},
	loader: ({ context }) => preloadForPage(context.audience.slug),
	head: staticDocumentHead('forAudience'),
	component: Page,
})
function Page() {
	const { audience } = Route.useRouteContext()
	return <Suspense fallback={null}>{renderForPage(audience.slug)}</Suspense>
}
