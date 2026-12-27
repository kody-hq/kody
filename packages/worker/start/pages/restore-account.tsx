/** @jsxImportSource @emotion/react */
import { useCallback, useRef, useState, type CSSProperties } from 'react'
import { useServerFn } from '@tanstack/react-start'
import type { CSSObject } from '@emotion/react'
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
		<div ref={trackLifecycle} css={layoutCss}>
			{renderLoginVisualPanel('returning')}
			<div css={panelCss}>
				{renderMobileBrand()}
				<div css={cardCss}>
					<header
						data-rise
						style={{ '--rise': '0' } as CSSProperties}
						css={headCss}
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
						style={{ '--rise': '1' } as CSSProperties}
						css={actionsCss}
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
							<p role="alert" data-tone="error" css={formMessageCss}>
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
							pending={pending === 'restore'}
							pendingLabel="Restoring…"
						>
							Restore my account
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
							style={{ '--rise': '2' } as CSSProperties}
							css={footCss}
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
									<div css={confirmRowCss}>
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
										css={linkButtonCss}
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
				<div css={cornerCss}>
					<SiteLink href="/">&larr; Back to Kody</SiteLink>
				</div>
			</div>
		</div>
	)
}

const mobileMq = '@media (max-width: 900px)'

const layoutCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
	width: '100%',
	[mobileMq]: { gridTemplateColumns: '1fr' },
}

const panelCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	justifyContent: 'center',
	gap: spacing.xl,
	padding: `clamp(${spacing.lg}, 4vw, ${spacing['2xl']})`,
	position: 'relative',
	backgroundColor: colors.surface,
	[mobileMq]: {
		justifyContent: 'flex-start',
		paddingTop: `clamp(${spacing.xl}, 6vw, ${spacing['2xl']})`,
	},
}

const cardCss: CSSObject = {
	width: 'min(100%, 400px)',
	marginInline: 'auto',
	display: 'flex',
	flexDirection: 'column',
	gap: spacing.lg,
}

const headCss: CSSObject = {
	...stackCss('md'),
	'& h1': {
		margin: 0,
		fontSize: 'clamp(1.9rem, 3vw, 2.3rem)',
		fontWeight: 760,
		letterSpacing: '-0.025em',
		lineHeight: 1.05,
	},
	'& p': { margin: 0, color: colors.textMuted },
	'& strong': { color: colors.text, overflowWrap: 'anywhere' },
	[mobileMq]: { textAlign: 'center' },
}

const actionsCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	gap: spacing.md,
}

const footCss: CSSObject = {
	...stackCss('md'),
	borderTop: `1px solid ${colors.border}`,
	paddingTop: spacing.lg,
	'& p': {
		margin: 0,
		fontSize: '0.95rem',
		color: colors.textMuted,
		textAlign: 'center',
	},
	'& summary': {
		fontSize: '0.95rem',
		color: colors.textMuted,
		textAlign: 'center',
		cursor: 'pointer',
	},
	'& details p': { marginTop: spacing.md },
	'& details form': {
		display: 'flex',
		justifyContent: 'center',
		marginTop: spacing.md,
	},
}

const confirmRowCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	justifyContent: 'center',
	gap: spacing.sm,
}

const linkButtonCss: CSSObject = {
	appearance: 'none',
	border: 0,
	padding: 0,
	background: 'none',
	font: 'inherit',
	color: colors.primaryText,
	textDecoration: 'underline',
	textDecorationThickness: '1.5px',
	textUnderlineOffset: '3px',
	cursor: 'pointer',
	'&:disabled': { cursor: 'default', opacity: 0.7 },
}

const cornerCss: CSSObject = {
	position: 'absolute',
	top: 'clamp(1rem, 2.5vw, 1.8rem)',
	right: 'clamp(1rem, 2.5vw, 1.8rem)',
	fontSize: '0.92rem',
	'& > a': { color: colors.textMuted, textDecoration: 'none' },
	'& > a:hover': { color: colors.text },
	[mobileMq]: { display: 'none' },
}
