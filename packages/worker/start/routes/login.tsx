/** @jsxImportSource @emotion/react */
import { staticDocumentHead } from '../components/document-head.ts'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { navigateAfterAccountChange } from '../account-change.ts'
import { AuthLayout } from '../components/auth-layout.tsx'
import { Button } from '../components/button.tsx'
import { NativeAuth } from '../components/native-auth.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import { LoginPage } from '../pages/login.tsx'
import { loadAuthPage } from '#start/server/auth-page'
import { loginDocumentPost } from '#start/server/auth-document-protocol'
import { switchAccount } from '#start/server/browser-account-switch'
export const Route = createFileRoute('/login')({
	server: { handlers: { POST: loginDocumentPost } },
	staticData: {
		sessionVerification: 'page-data',
		anonymousDocumentCache: 'marketing',
		shell: { mode: 'auth' },
	},
	head: staticDocumentHead('login'),
	loaderDeps: ({ search }) => search,
	loader: ({ abortController, location }) => {
		const params = new URLSearchParams(location.searchStr)
		return loadAuthPage({
			signal: abortController.signal,
			data: {
				redirectTo: params.get('redirectTo'),
				addAccount: params.get('intent') === 'add-account',
				switchAccount: params.get('switchAccount'),
			},
		})
	},
	component: AuthPage,
})
function AuthPage() {
	const data = Route.useLoaderData()
	const { pageLocation: location } = Route.useRouteContext()
	if (data.accountLink) return <ConfirmAccountLink {...data.accountLink} />
	return (
		<NativeAuth mode="login" adding={data.adding}>
			<LoginPage
				key={location.href}
				mode="login"
				currentHref={location.href}
				authConfig={data.authConfig}
				adding={data.adding}
				addExpectedActor={data.addExpectedActor}
				continueAccounts={data.continueAccounts}
			/>
		</NativeAuth>
	)
}

function ConfirmAccountLink({
	currentUsername,
	targetUsername,
	choice,
}: NonNullable<Awaited<ReturnType<typeof loadAuthPage>>['accountLink']>) {
	const hydrated = useHydrated()
	// The browser keeps the fragment across the redirect to this page.
	const href = choice.link.destination + (hydrated ? window.location.hash : '')
	const activate = useServerFn(switchAccount)
	const change = useMutation({
		mutationFn: () => activate({ data: choice }),
		onSuccess: () => navigateAfterAccountChange(href),
	})
	return (
		<AuthLayout
			title="Choose an account"
			description="Switching closes your open apps in other Kody tabs."
		>
			<Button
				type="button"
				css={accountChoiceCss}
				disabled={!hydrated || change.isPending}
				onClick={() => change.mutate()}
			>
				{change.isPending ? 'Switching…' : `Switch to @${targetUsername}`}
			</Button>
			<Button
				variant="secondary"
				css={accountChoiceCss}
				href={href}
				reloadDocument
				aria-disabled={change.isPending}
				onClick={(event) => {
					if (change.isPending) event.preventDefault()
				}}
			>
				Keep using @{currentUsername}
			</Button>
			{change.error ? <p role="alert">{change.error.message}</p> : null}
		</AuthLayout>
	)
}

const accountChoiceCss = {
	whiteSpace: 'normal',
	overflowWrap: 'anywhere',
} as const
