/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { AuthLayout } from '../components/auth-layout.tsx'
import { AccountsPicker } from '../components/account-picker.tsx'
import {
	isMobileAuthCallback,
	parseDesktopAuthRequest,
} from '#app/desktop-auth-request.ts'
import { createFileRoute, useLocation } from '@tanstack/react-router'
import { useHydrated } from '../components/use-hydrated.ts'
import { useState } from 'react'
import {
	loadDesktopLogin,
	approveDesktopLogin,
} from '#start/server/desktop-auth'
export const Route = createFileRoute('/desktop/login')({
	staticData: {
		sessionVerification: 'page-data',
		shell: { mode: 'auth' },
		documentNavigation: true,
	},
	loaderDeps: ({ search }) => search,
	loader: ({ location }) =>
		loadDesktopLogin({
			data: parseDesktopAuthRequest(
				Object.fromEntries(new URLSearchParams(location.searchStr)),
			),
		}),
	component: DesktopLogin,
})
function DesktopLogin() {
	const { email, personId, canChooseAccount } = Route.useLoaderData()
	const { searchStr } = useLocation()
	const hydrated = useHydrated()
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)
	const [done, setDone] = useState(false)
	const [choosing, setChoosing] = useState(false)
	const mobile = isMobileAuthCallback(
		new URLSearchParams(searchStr).get('callback'),
	)
	return (
		<AuthLayout
			title={mobile ? 'Sign in to the Kody app' : 'Sign in to Kody desktop'}
		>
			{choosing ? (
				<AccountsPicker
					expectedActor={personId}
					onBack={() => setChoosing(false)}
					redirectTo={`/desktop/login${searchStr}`}
				/>
			) : done ? (
				<p>You can return to Kody.</p>
			) : (
				<>
					<p>Continue as {email}</p>
					<p>
						{mobile
							? 'Only continue if you opened sign-in from the Kody app on this phone.'
							: 'Only continue if you opened sign-in from Kody on this computer.'}
					</p>
					<Button
						variant="primary"
						size="md"
						disabled={busy || !hydrated}
						onClick={async () => {
							setBusy(true)
							setError('')
							try {
								const { callback } = await approveDesktopLogin({
									data: {
										...parseDesktopAuthRequest(
											Object.fromEntries(
												new URLSearchParams(window.location.search),
											),
										),
										personId,
									},
								})
								setDone(true)
								window.location.assign(callback)
							} catch (error) {
								setError(
									error instanceof Error ? error.message : 'Could not sign in.',
								)
								setBusy(false)
							}
						}}
						pending={busy}
						pendingLabel="Connecting…"
					>
						{mobile ? 'Continue to the Kody app' : 'Continue to Kody desktop'}
					</Button>
					{canChooseAccount && (
						<Button
							variant="secondary"
							size="md"
							disabled={busy || !hydrated}
							onClick={() => setChoosing(true)}
						>
							Use another account
						</Button>
					)}
					{error && <p role="alert">{error}</p>}
				</>
			)}
		</AuthLayout>
	)
}
