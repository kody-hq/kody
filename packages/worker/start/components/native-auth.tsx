/** @jsxImportSource @emotion/react */
import { Button } from './button.tsx'
import { AuthLayout } from './auth-layout.tsx'
import {
	createContext,
	useContext,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from 'react'
import { cancelAddAccount } from '#start/server/browser-account-switch'
import type { DesktopShell } from '../desktop-shell.ts'
import { desktopNeedsUpdateForSignIn } from '../desktop-client-version.ts'
const subscribe = () => () => {}
export const NativeAuthPreview =
	createContext<DesktopShell['authentication']>(undefined)
export function NativeAuth({
	mode,
	adding = false,
	children,
}: {
	mode: 'login' | 'signup'
	adding?: boolean
	children: ReactNode
}) {
	const preview = useContext(NativeAuthPreview)
	const bridge = useSyncExternalStore(
		subscribe,
		() =>
			window.kodyDesktop?.authentication ?? window.kodyMobile?.authentication,
		() => undefined,
	)
	const auth = preview ?? bridge
	const [busy, setBusy] = useState<'login' | 'signup' | 'cli' | null>(null)
	const [error, setError] = useState('')
	const outdated = useSyncExternalStore(
		subscribe,
		() => desktopNeedsUpdateForSignIn(navigator.userAgent),
		() => false,
	)
	if (!auth || (adding && !auth.supportsCliLogin)) return children
	if (outdated && !preview) return <NativeAuthUpdateRequired />
	async function signIn(method: 'login' | 'signup' | 'cli') {
		if (!auth) return
		setBusy(method)
		setError('')
		try {
			await auth.signIn(method, adding)
		} catch (error) {
			setError(error instanceof Error ? error.message : 'Could not sign in.')
		} finally {
			setBusy(null)
		}
	}
	return (
		<AuthLayout
			title={
				adding
					? 'Add an account'
					: mode === 'signup'
						? 'Create your account'
						: 'Welcome back'
			}
			visitor={mode === 'signup' ? 'new' : 'returning'}
		>
			<Button
				variant="primary"
				size="md"
				disabled={!!busy}
				onClick={() => void signIn(mode)}
			>
				{busy === mode
					? 'Waiting for your browser…'
					: 'Continue in your browser'}
			</Button>
			{mode === 'login' && auth.supportsCliLogin && (
				<Button
					variant="secondary"
					size="md"
					disabled={!!busy}
					onClick={() => void signIn('cli')}
				>
					{busy === 'cli' ? 'Checking your CLI login…' : 'Use CLI login'}
				</Button>
			)}
			{busy && (
				<Button
					variant="secondary"
					size="md"
					onClick={() => void auth.cancel()}
				>
					Cancel
				</Button>
			)}
			{adding && !busy && (
				<Button
					variant="secondary"
					size="md"
					onClick={() => {
						if (preview) return
						void cancelAddAccount().then(
							({ location }) => window.location.assign(location),
							() => setError('Could not cancel. Reload and try again.'),
						)
					}}
				>
					Back to your account
				</Button>
			)}
			{error && <p role="alert">{error}</p>}
		</AuthLayout>
	)
}

/** Desktop builds before 0.1.270 cannot import the HTTPS session cookie. */
export function NativeAuthUpdateRequired() {
	return (
		<AuthLayout
			title="Update Kody to sign in"
			description="This version of the Kody app can't finish browser sign-in."
		>
			<p>
				If Kody already downloaded an update, choose File › Updates › Restart to
				update. Otherwise, download the latest version and replace this one.
			</p>
			<Button variant="primary" size="md" href="/download">
				Download Kody
			</Button>
		</AuthLayout>
	)
}
