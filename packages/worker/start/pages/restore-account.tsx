import { css, type TokenamiProperties } from '@tokenami/css'
import { useCallback, useRef, useState, type CSSProperties } from 'react'
import { useServerFn } from '@tanstack/react-start'

import {
	leaveAccountRecovery,
	restoreDeletedAccount,
} from '#start/server/auth-mutations'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { stackCss } from '../components/layout.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import {
	formMessageCss,
	renderLoginVisualPanel,
	renderMobileBrand,
} from './login-sections.tsx'

type PendingAction = 'restore' | 'sign-out' | 'new-account'

const deletionDateFormat = new Intl.DateTimeFormat('en-US', {
	dateStyle: 'long',
	timeZone: 'UTC',
})

/** The UTC calendar day the deleted account is removed for good. */
function formatAccountDeletionDate(iso: string) {
	return deletionDateFormat.format(new Date(iso))
}

/**
 * Shown to a person who signed in to an account they deleted. They hold no
 * session here: the only ways forward are restoring, signing out, or (for a
 * provider sign-in) releasing the deleted account to start a new one.
 */
export function RestoreAccountPage(props: {
	csrf: string
	email: string
	username: string
	deletionDate: string
	canStartNewAccount: boolean
}) {
	const restore = useServerFn(restoreDeletedAccount)
	const leave = useServerFn(leaveAccountRecovery)
	const hydrated = useHydrated()
	const lifecycle = useRef<AbortController | null>(null)
	const trackLifecycle = useCallback((node: HTMLDivElement | null) => {
		if (!node) return
		const controller = new AbortController()
		lifecycle.current = controller
		return () => controller.abort()
	}, [])
	const [pending, setPending] = useState<PendingAction | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [confirmingNewAccount, setConfirmingNewAccount] = useState(false)
	const busy = pending !== null

	async function run(action: PendingAction) {
		if (pending) return
		setPending(action)
		setError(null)
		try {
			const signal = lifecycle.current?.signal
			const payload =
				action === 'restore'
					? await restore({ signal, data: { csrf: props.csrf } })
					: await leave({
							signal,
							data: {
								csrf: props.csrf,
								startNewAccount: action === 'new-account',
							},
						})
			if (!payload) return
			if (payload.successful && typeof payload.redirectTo === 'string') {
				window.location.assign(payload.redirectTo)
				return
			}
			setError(
				typeof payload.error === 'string'
					? payload.error
					: 'Something went wrong. Please try again.',
			)
			setPending(null)
		} catch {
			if (lifecycle.current?.signal.aborted) return
			setError('Network error. Please try again.')
			setPending(null)
		}
	}

	return (
		<div ref={trackLifecycle} {...css(layoutCss)}>
			{renderLoginVisualPanel('returning')}
			<div {...css(panelCss)}>
				{renderMobileBrand()}
				<div {...css(cardCss)}>
					<header
						data-rise
						{...css(headCss, { '--rise': '0' } as CSSProperties)}
					>
						<h1>Restore your account?</h1>
						<p data-testid="restore-account-summary">
							You deleted the account for <strong>{props.email}</strong>. It is
							scheduled for permanent deletion on{' '}
							<strong>
								<time dateTime={props.deletionDate}>
									{formatAccountDeletionDate(props.deletionDate)}
								</time>
							</strong>
							.
						</p>
						<p>
							Restore it to get back your packages, secrets, and settings. Until
							you do, you are not signed in.
						</p>
					</header>

					{/* Without the page JavaScript this posts as a plain form. */}
					<form
						method="post"
						action="/restore-account"
						data-rise
						{...css(actionsCss, { '--rise': '1' } as CSSProperties)}
						onSubmit={(event) => {
							event.preventDefault()
							const submitter = (event.nativeEvent as SubmitEvent).submitter
							void run(
								submitter instanceof HTMLButtonElement &&
									submitter.value === 'sign-out'
									? 'sign-out'
									: 'restore',
							)
						}}
					>
						<input type="hidden" name="csrf" value={props.csrf} />
						{error ? (
							<p role="alert" data-tone="error" {...css(formMessageCss)}>
								{error}
							</p>
						) : null}
						<Button
							type="submit"
							name="intent"
							value="restore"
							variant="primary"
							size="lg"
							disabled={busy}
							aria-busy={pending === 'restore'}
						>
							{pending === 'restore' ? 'Restoring…' : 'Restore my account'}
						</Button>
						<Button
							type="submit"
							name="intent"
							value="sign-out"
							variant="secondary"
							size="lg"
							disabled={busy}
							aria-busy={pending === 'sign-out'}
						>
							{pending === 'sign-out' ? 'Signing out…' : 'Sign out'}
						</Button>
					</form>

					{props.canStartNewAccount ? (
						<footer
							data-rise
							{...css(footCss, { '--rise': '2' } as CSSProperties)}
						>
							{!hydrated ? (
								// Without the page JavaScript the confirm step is a
								// disclosure around a plain form post.
								<details>
									<summary>Want a fresh start instead?</summary>
									<p>
										Starting a new account gives up @{props.username} and
										everything in it for good. This cannot be undone.
									</p>
									<form method="post" action="/restore-account">
										<input type="hidden" name="csrf" value={props.csrf} />
										<Button
											type="submit"
											name="intent"
											value="new-account"
											variant="danger"
											size="sm"
										>
											Give it up and start new
										</Button>
									</form>
								</details>
							) : confirmingNewAccount ? (
								<>
									<p>
										Starting a new account gives up @{props.username} and
										everything in it for good. This cannot be undone.
									</p>
									<div {...css(confirmRowCss)}>
										<Button
											type="button"
											variant="danger"
											size="sm"
											disabled={busy}
											aria-busy={pending === 'new-account'}
											onClick={() => void run('new-account')}
										>
											{pending === 'new-account'
												? 'Starting over…'
												: 'Give it up and start new'}
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy}
											onClick={() => setConfirmingNewAccount(false)}
										>
											Cancel
										</Button>
									</div>
								</>
							) : (
								<p>
									Want a fresh start instead?{' '}
									{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- inline text link inside a sentence */}
									<button
										type="button"
										disabled={busy}
										{...css(linkButtonCss)}
										onClick={() => setConfirmingNewAccount(true)}
									>
										Start a new account
									</button>
									.
								</p>
							)}
						</footer>
					) : null}
				</div>
				<div {...css(cornerCss)}>
					<SiteLink href="/">&larr; Back to Kody</SiteLink>
				</div>
			</div>
		</div>
	)
}

const layoutCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) minmax(0, 1fr)',
	'--width': '100%',
	'--max-900_grid-template-columns': '1fr',
}

const panelCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--justify-content': 'center',
	'--gap': spacing.xl,
	'--padding': `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	'--position': 'relative',
	'--background-color': colors.surface,
	'--max-900_justify-content': 'flex-start',
	'--max-900_padding-top': `clamp(${spacing.xl}, 6vw, ${spacing['2xl']})`,
}

const cardCss: TokenamiProperties = {
	'--width': 'min(100%, 400px)',
	'--margin-inline': 'auto',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': spacing.lg,
}

const headCss: TokenamiProperties = css(stackCss('md'), {
	'--{&_h1}_margin': 0,
	'--{&_h1}_font-size': 'clamp(1.9rem, 3vw, 2.3rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.025em',
	'--{&_h1}_line-height': 1.05,
	'--{&_p}_margin': 0,
	'--{&_p}_color': colors.textMuted,
	'--{&_strong}_color': colors.text,
	'--{&_strong}_overflow-wrap': 'anywhere',
	'--max-900_text-align': 'center',
}).style

const actionsCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-direction': 'column',
	'--gap': spacing.md,
}

const footCss: TokenamiProperties = css(stackCss('md'), {
	'--border-top': `1px solid ${colors.border}`,
	'--padding-top': spacing.lg,
	'--{&_p}_margin': 0,
	'--{&_p}_font-size': '0.95rem',
	'--{&_p}_color': colors.textMuted,
	'--{&_p}_text-align': 'center',
	'--{&_summary}_font-size': '0.95rem',
	'--{&_summary}_color': colors.textMuted,
	'--{&_summary}_text-align': 'center',
	'--{&_summary}_cursor': 'pointer',
	'--{&_details_p}_margin-top': spacing.md,
	'--{&_details_form}_display': 'flex',
	'--{&_details_form}_justify-content': 'center',
	'--{&_details_form}_margin-top': spacing.md,
}).style

const confirmRowCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'center',
	'--gap': spacing.sm,
}

const linkButtonCss: TokenamiProperties = {
	'--appearance': 'none',
	'--border': '0',
	'--padding': 0,
	'--background': 'none',
	'--color': colors.primaryText,
	'--text-decoration': 'underline',
	'--text-decoration-thickness': '1.5px',
	'--text-underline-offset': '3px',
	'--cursor': 'pointer',
	'--disabled_cursor': 'default',
	'--disabled_opacity': 0.7,
}

const cornerCss: TokenamiProperties = {
	'--position': 'absolute',
	'--top': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--right': 'clamp(1rem, 2.5vw, 1.8rem)',
	'--font-size': '0.92rem',
	'--{&>a}_color': colors.textMuted,
	'--{&>a}_text-decoration': 'none',
	'--{&>a:hover}_color': colors.text,
	'--max-900_display': 'none',
}
