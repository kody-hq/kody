/** @jsxImportSource @emotion/react */
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { AccountNotificationsPage } from '../pages/account-notifications.tsx'
import { loadNotificationsPage } from '#start/server/notification-settings'
const pageQuery = createPageQuery(
	'loadNotificationsPage',
	loadNotificationsPage,
	{
		staleTime: 60_000,
	},
)

export const Route = createFileRoute('/_app/account_/notifications')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'account', item: 'notifications' },
	},
	context: () => ({ pageQueryInput: {} }),
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: () => ({ meta: [{ title: 'Notifications' }] }),
	component: Page,
})
function Page() {
	const { payload } = usePageData()
	const { pageLocation: location } = Route.useRouteContext()
	return (
		<AccountNotificationsPage payload={payload} currentHref={location.href} />
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
