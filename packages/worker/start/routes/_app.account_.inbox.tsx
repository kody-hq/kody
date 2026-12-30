/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { loadInboxPage } from '#start/server/account-collections'
import { staticDocumentHead } from '../components/document-head.ts'
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { AccountInboxPage } from '../pages/account-inbox.tsx'

const pageQuery = createPageQuery('loadInboxPage', loadInboxPage, {
	staleTime: 10_000,
})

export const Route = createFileRoute('/_app/account_/inbox')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'account', item: 'inbox' },
	},
	context: () => ({ pageQueryInput: {} }),
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: staticDocumentHead('accountInbox'),
	component: Page,
})

function Page() {
	const { actorKey, pageQueryInput, pageLocation } = Route.useRouteContext()
	const { data } = usePageQuery(pageQuery(actorKey, pageQueryInput))
	return <AccountInboxPage payload={data} currentHref={pageLocation.href} />
}
