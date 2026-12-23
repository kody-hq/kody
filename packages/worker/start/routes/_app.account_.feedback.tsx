import { createFileRoute } from '@tanstack/react-router'
import { loadPlatformFeedbackPage } from '#start/server/platform-feedback'
import { AccountFeedbackList } from '../pages/account-feedback.tsx'

export const Route = createFileRoute('/_app/account_/feedback')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'account', item: 'feedback' },
	},
	validateSearch: (search: Record<string, unknown>): { page: number } => ({
		page:
			Number.isSafeInteger(search.page) && Number(search.page) > 0
				? Number(search.page)
				: 1,
	}),
	loaderDeps: ({ search }) => search,
	loader: ({ deps }) => loadPlatformFeedbackPage({ data: deps }),
	head: () => ({ meta: [{ title: 'Feedback' }] }),
	component: Page,
})

function Page() {
	return <AccountFeedbackList data={Route.useLoaderData()} />
}
