/** @jsxImportSource @emotion/react */
import { staticDocumentHead } from '../components/document-head.ts'
import { createFileRoute } from '@tanstack/react-router'
import { NativeAuth } from '../components/native-auth.tsx'
import { LoginPage } from '../pages/login.tsx'
import { loadAuthPage } from '#start/server/auth-page'
export const Route = createFileRoute('/signup')({
	staticData: {
		sessionVerification: 'page-data',
		anonymousDocumentCache: 'marketing',
		shell: { mode: 'auth' },
	},
	head: staticDocumentHead('signup'),
	loaderDeps: ({ search }) => search,
	loader: ({ abortController, location }) =>
		loadAuthPage({
			signal: abortController.signal,
			data: {
				redirectTo: new URLSearchParams(location.searchStr).get('redirectTo'),
				addAccount:
					new URLSearchParams(location.searchStr).get('intent') ===
					'add-account',
			},
		}),
	component: AuthPage,
})
function AuthPage() {
	const data = Route.useLoaderData()
	const { pageLocation: location } = Route.useRouteContext()
	return (
		<NativeAuth mode="signup">
			<LoginPage
				key={location.href}
				mode="signup"
				currentHref={location.href}
				authConfig={data.authConfig}
				adding={data.adding}
				addExpectedActor={data.addExpectedActor}
			/>
		</NativeAuth>
	)
}
