/** @jsxImportSource @emotion/react */
import { rejectActionPageHead } from '../action-page-method.ts'
import { createFileRoute, useLocation } from '@tanstack/react-router'
import { loadVerifyEmail } from '#start/server/action-page'
import { VerifyEmailRoute } from '../pages/verify-email.tsx'

export const Route = createFileRoute('/verify-email')({
	staticData: { sessionVerification: 'page-data' },
	server: { handlers: { HEAD: rejectActionPageHead } },
	preload: false,
	staleTime: Infinity,
	shouldReload: false,
	loaderDeps: ({ search }) => search,
	loader: ({ location }) => {
		const search = new URLSearchParams(location.searchStr)
		return loadVerifyEmail({
			data: {
				token: search.get('token'),
				redirectTo: search.get('redirectTo'),
			},
		})
	},
	head: ({ loaderData }) => ({
		meta: [{ title: loaderData?.title ?? 'Kody' }],
	}),
	component: Page,
})
function Page() {
	const data = Route.useLoaderData()
	const searchStr = useLocation({ select: (location) => location.searchStr })
	const redirectTo = new URLSearchParams(searchStr).get('redirectTo')
	return <VerifyEmailRoute data={data} redirectTo={redirectTo} />
}
