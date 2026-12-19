import { createFileRoute } from '@tanstack/react-router'
import { loadPlatformFeedbackDetail } from '#start/server/platform-feedback'
import { AccountFeedbackDetail } from '../pages/account-feedback.tsx'

export const Route = createFileRoute('/_app/account_/feedback_/$feedbackId')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'account', item: 'feedback' },
	},
	loader: ({ params }) => loadPlatformFeedbackDetail({ data: params }),
	head: () => ({ meta: [{ title: 'Feedback details' }] }),
	component: Page,
})

function Page() {
	return <AccountFeedbackDetail feedback={Route.useLoaderData()} />
}
