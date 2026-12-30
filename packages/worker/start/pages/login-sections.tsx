/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { minPasswordLength } from '@kody-internal/shared/password-policy.ts'
import { PasswordRevealInput } from '../components/password-reveal-input.tsx'
import type { CSSObject } from '@emotion/react'
import type { CSSProperties, FormEvent } from 'react'
import { KodyMark } from '../components/kody-mark.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import {
	fieldErrorProps,
	invalidFieldsForMessage,
} from '#client/form-error-fields.ts'
import { HeroStage } from '../components/hero-stage.tsx'
import { honeypotFieldName } from '#universal/public-form-protection.ts'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { renderIcon } from '../components/icon.tsx'
import {
	turnstileWidgetClassName,
	type LoginTurnstileStatus,
} from '#client/public-form-protection.ts'
import {
	colors,
	transitions,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	fieldCss,
	fieldLabelCss,
	fieldLabelRowCss,
	getFieldControlCss,
	getLanternGlowCss,
	getSwapLabelCss,
	hoverMq,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'
import { UsernameChoiceField } from '../components/username-choice-field.tsx'
import type { AuthStatus } from './login.tsx'
import { Input } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { HumanCheckHelp } from '../components/device-sign-in-option.tsx'

const motionOk = '@media (prefers-reduced-motion: no-preference)'
const mobileMq = '@media (max-width: 900px)'

function renderBrand(
	extraCss: CSSObject,
	options: { decorative?: boolean } = {},
) {
	return (
		<SiteLink
			href="/"
			// Inside the aria-hidden visual panel the brand is decorative;
			// keeping it out of the tab order avoids focusing content that
			// assistive tech cannot see.
			tabIndex={options.decorative ? -1 : undefined}
			css={extraCss}
		>
			<KodyMark size={34} />
			<span>Kody</span>
		</SiteLink>
	)
}

export function renderMobileBrand() {
	return renderBrand(authBrandMobileCss)
}

export type AuthVisitor = 'returning' | 'new'

const authGreetings: Record<AuthVisitor, { title: string; body: string }> = {
	returning: {
		title: 'Good to see you.',
		body: 'Your packages, jobs, and memory: right where you left them.',
	},
	new: {
		title: 'Make yourself at home.',
		body: 'Memory, secrets, and packages your agents can carry everywhere.',
	},
}

export function renderLoginVisualPanel(visitor: AuthVisitor = 'returning') {
	const greeting = authGreetings[visitor]
	return (
		<aside data-parallax-scope aria-hidden="true" css={authVisualCss}>
			{renderBrand(authBrandCss, { decorative: true })}
			<div css={authSceneCss}>
				<div css={authStageWrapCss}>
					<HeroStage size="auth" alt="" />
				</div>
				<p css={authGreetingCss}>{greeting.title}</p>
				<p css={authGreetingSubCss}>{greeting.body}</p>
			</div>
			<p css={authFactCss}>
				Fully isolated per user. Your capabilities are yours alone.
			</p>
		</aside>
	)
}

// Only edits to text-like fields clear a submit error; toggling the
// Remember me checkbox does not change the credentials that failed.
function isTextEntryTarget(target: EventTarget | null) {
	if (target instanceof HTMLTextAreaElement) return true
	if (!(target instanceof HTMLInputElement)) return false
	return target.type !== 'checkbox' && target.type !== 'radio'
}

function renderStatusMessage(
	handleId: string,
	status: AuthStatus,
	message: string | null,
	reserveLines = 0,
) {
	const reserve = reserveLines > 0
	return (
		<>
			{/*
			 * A live region only announces text that changes while the
			 * region is already in the accessibility tree, so the announcer
			 * stays mounted for the life of the form. Errors use `alert`
			 * (assertive); everything else stays `status`. It is out of
			 * flow, so it costs no flex gap while empty.
			 */}
			<p
				id={`${handleId}-form-status`}
				role={status === 'error' ? 'alert' : 'status'}
				css={visuallyHiddenCss}
			>
				{message ?? ''}
			</p>
			{/*
			 * The visible copy is hidden from assistive tech so the same
			 * sentence is not announced twice, and stays conditional unless
			 * the form reserves lines to keep the submit button from shifting.
			 */}
			<p
				aria-hidden="true"
				data-tone={status === 'error' ? 'error' : 'info'}
				hidden={message || reserve ? undefined : true}
				css={[formMessageCss, reserve && { minBlockSize: `${reserveLines}lh` }]}
			>
				{message ?? ''}
			</p>
		</>
	)
}

export type LoginFormSharedProps = {
	handleId: string
	turnstileSiteKey: string | null
	status: AuthStatus
	message: string | null
	isSubmitting: boolean
	isInteractive: boolean
	onFieldEdit: () => void
}

export function AuthForm({
	onTurnstileMount,
	...props
}: LoginFormSharedProps & {
	isSignup: boolean
	signupUsername: string
	signupEmail: string
	usernameConfirming: boolean
	onSignupUsernameInput: (value: string) => void
	onSignupEmailInput: (value: string) => void
	submitLabel: string
	submitBusyLabel: string
	requiresRestart?: boolean
	reserveMessageLines?: number
	onSubmit: (event: FormEvent<HTMLFormElement>) => void
	onPasskeySignIn: () => void
	onTurnstileMount?: (node: HTMLDivElement | null) => (() => void) | undefined
	turnstileStatus?: 'loading' | LoginTurnstileStatus
	deviceSignIn?: boolean
	onRetryTurnstile?: () => void
}) {
	const statusId = `${props.handleId}-form-status`
	const invalidFields = invalidFieldsForMessage(props.status, props.message, [
		'email',
		'password',
		'username',
	])
	const humanCheckMessages = {
		loading: 'Loading the human check…',
		pending: 'Complete the human check to continue.',
		ready: '',
		error: props.deviceSignIn
			? 'The human check could not run. Retry it, or use Sign in with another device below.'
			: 'The human check could not run. Retry it, or open this page in another browser.',
		slow: props.deviceSignIn
			? 'The human check is taking longer than usual. You can keep waiting, retry it, or use Sign in with another device below.'
			: 'The human check is taking longer than usual. You can keep waiting or retry it.',
	}
	const humanCheckStatus = props.isInteractive
		? props.turnstileStatus
		: undefined
	const showHumanCheckRetry =
		humanCheckStatus === 'slow' || humanCheckStatus === 'error'
	return (
		<form
			aria-busy={props.isSubmitting}
			key="authentication"
			data-public-auth-form
			data-rise
			method="post"
			noValidate
			style={{ '--rise': '1' } as CSSProperties}
			css={authFormCss}
			onSubmit={props.onSubmit}
			onInput={(event) => {
				if (isTextEntryTarget(event.target)) props.onFieldEdit()
			}}
		>
			<Input
				type="text"
				name={honeypotFieldName}
				tabIndex={-1}
				aria-hidden="true"
				readOnly
				{...passwordManagerIgnoreProps}
				css={{
					position: 'absolute',
					left: '-10000px',
					width: '1px',
					height: '1px',
					overflow: 'hidden',
				}}
			/>
			{props.isSignup ? (
				<UsernameChoiceField
					value={props.signupUsername}
					onChange={props.onSignupUsernameInput}
					autoFocus
					inputId={`${props.handleId}-username`}
					confirming={props.usernameConfirming}
					disabled={props.isSubmitting}
					invalid={invalidFields.has('username')}
					statusId={statusId}
				/>
			) : null}
			<div css={fieldCss}>
				<label htmlFor={`${props.handleId}-email`} css={fieldLabelCss}>
					Email
				</label>
				{props.isSignup ? (
					<Input
						id={`${props.handleId}-email`}
						type="email"
						name="email"
						required
						autoComplete="email"
						placeholder="you@yourdomain.dev"
						value={props.signupEmail}
						onChange={(event) =>
							props.onSignupEmailInput(event.currentTarget.value)
						}
						{...fieldErrorProps('email', invalidFields, statusId)}
						background="canvas"
					/>
				) : (
					<Input
						id={`${props.handleId}-email`}
						type="email"
						name="email"
						required
						autoFocus
						// Login uses username so vault entries that store the email
						// in the username field (1Password's default) can autofill.
						autoComplete="username"
						placeholder="you@yourdomain.dev"
						{...fieldErrorProps('email', invalidFields, statusId)}
						background="canvas"
					/>
				)}
			</div>
			<div css={fieldCss}>
				{props.isSignup ? (
					<label htmlFor={`${props.handleId}-password`} css={fieldLabelCss}>
						Password
					</label>
				) : (
					<div css={fieldLabelRowCss}>
						<label htmlFor={`${props.handleId}-password`} css={fieldLabelCss}>
							Password
						</label>
						<TextLink tone="prose" href="/reset-password" css={fieldAsideCss}>
							Forgot password?
						</TextLink>
					</div>
				)}
				<PasswordRevealInput
					id={`${props.handleId}-password`}
					name="password"
					required
					minLength={props.isSignup ? minPasswordLength : undefined}
					autoComplete={props.isSignup ? 'new-password' : 'current-password'}
					placeholder={
						props.isSignup
							? `At least ${minPasswordLength} characters`
							: undefined
					}
					data-field-ring
					{...fieldErrorProps('password', invalidFields, statusId)}
					css={authInputCss}
				/>
			</div>
			{props.turnstileSiteKey ? (
				<div>
					<div
						ref={onTurnstileMount}
						className={turnstileWidgetClassName}
						data-sitekey={props.turnstileSiteKey}
					/>
					<div css={turnstileStatusCss}>
						{Object.entries(humanCheckMessages).map(([status, message]) => (
							<p
								key={status}
								aria-hidden="true"
								css={[formMessageCss, { visibility: 'hidden' }]}
							>
								{message}
							</p>
						))}
						<p role="status" css={formMessageCss}>
							{humanCheckStatus ? humanCheckMessages[humanCheckStatus] : null}
						</p>
						<HumanCheckHelp deviceSignIn={Boolean(props.deviceSignIn)} />
					</div>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						aria-hidden={!showHumanCheckRetry || undefined}
						disabled={!showHumanCheckRetry}
						css={{ visibility: showHumanCheckRetry ? undefined : 'hidden' }}
						onClick={props.onRetryTurnstile}
					>
						Retry human check
					</Button>
				</div>
			) : null}
			{props.isSignup ? (
				<label css={rememberCss}>
					<Checkbox name="marketingEmailOptIn" css={rememberInputCss} />
					<span>Send me Kody marketing emails, like What's New in Kody</span>
				</label>
			) : (
				<label css={rememberCss}>
					<Checkbox name="rememberMe" defaultChecked css={rememberInputCss} />
					<span>Remember me on this device</span>
				</label>
			)}
			{renderStatusMessage(
				props.handleId,
				props.status,
				props.message,
				props.reserveMessageLines,
			)}
			{/*
			 * Sign-in submit works before (or without) hydration: the form posts
			 * to `/login` as plain HTML (ADR 0094). Sign-up has no plain HTML
			 * handler, so it waits for the page JavaScript.
			 */}
			<Button
				type="submit"
				disabled={
					props.requiresRestart ||
					props.isSubmitting ||
					(Boolean(props.turnstileSiteKey) &&
						props.isInteractive &&
						props.turnstileStatus !== 'ready') ||
					(props.isSignup && !props.isInteractive)
				}
				variant="primary"
				size="lg"
				css={authSubmitCss}
			>
				<span
					data-swap-label
					data-active={props.isSubmitting ? undefined : true}
					aria-hidden={props.isSubmitting ? 'true' : undefined}
				>
					{props.submitLabel}
				</span>
				<span
					data-swap-label
					data-active={props.isSubmitting ? true : undefined}
					aria-hidden={props.isSubmitting ? undefined : 'true'}
				>
					{props.submitBusyLabel}
				</span>
			</Button>
			{props.isSignup ? <SignupConsent /> : null}
			{!props.isSignup ? (
				<Button
					type="button"
					disabled={
						props.requiresRestart || !props.isInteractive || props.isSubmitting
					}
					variant="secondary"
					size="lg"
					onClick={props.onPasskeySignIn}
				>
					{renderIcon('key', { size: '17' })}
					Sign in with a passkey
				</Button>
			) : null}
		</form>
	)
}

export function SignupConsent() {
	return (
		<p css={signupConsentCss}>
			By creating an account you agree to the{' '}
			<SiteLink href="/terms">Terms of Service</SiteLink> and acknowledge the{' '}
			<SiteLink href="/privacy">Privacy Policy</SiteLink>.
		</p>
	)
}

/* Brand panel: same flat canvas, shirt fabric across the whole panel, the
   layered lantern stage doing the welcoming. */
const authVisualCss: CSSObject = {
	position: 'relative' as const,
	display: 'flex',
	flexDirection: 'column' as const,
	justifyContent: 'space-between',
	gap: spacing.xl,
	padding: `clamp(${spacing.lg}, 3vw, ${spacing['2xl']})`,
	borderRight: `1px solid ${colors.border}`,
	backgroundColor: colors.background,
	overflow: 'hidden',
	// See `pageHeadCss`: `isolate` keeps the fabric behind the panel content
	// without dropping it behind this panel's own background.
	isolation: 'isolate' as const,
	'&::before': {
		content: '""',
		position: 'absolute' as const,
		zIndex: -1,
		inset: 0,
		background: `radial-gradient(ellipse 70% 62% at 50% 52%, oklch(from ${colors.text} l c h / 0.06), transparent 78%)`,
		maskImage: 'var(--kody-pattern)',
		maskPosition: 'center',
		maskSize: '340px',
		maskRepeat: 'repeat',
		WebkitMaskImage: 'var(--kody-pattern)',
		WebkitMaskPosition: 'center',
		WebkitMaskSize: '340px',
		WebkitMaskRepeat: 'repeat',
		pointerEvents: 'none' as const,
	},
	[mobileMq]: {
		display: 'none',
	},
}

const brandBaseCss: CSSObject = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.sm,
	font: `700 1.25rem/1 ${typography.fontFamilyDisplay}`,
	color: colors.text,
	textDecoration: 'none',
	letterSpacing: '-0.01em',
	'&:hover': { color: colors.text },
}

const authBrandCss: CSSObject = {
	...brandBaseCss,
	position: 'relative' as const,
	alignSelf: 'flex-start',
}

/* The brand only shows inside the form panel once the visual panel is gone. */
const authBrandMobileCss: CSSObject = {
	...brandBaseCss,
	display: 'none',
	[mobileMq]: {
		display: 'inline-flex',
		marginInline: 'auto',
	},
}

const authSceneCss: CSSObject = {
	position: 'relative' as const,
	textAlign: 'center' as const,
	marginInline: 'auto',
	width: '100%',
}

/* The lantern casts its light here too. */
const authStageWrapCss: CSSObject = {
	position: 'relative' as const,
	width: 'min(100%, 440px)',
	marginInline: 'auto',
	/* On short viewports the stage shrinks before anything clips. */
	'@media (min-width: 901px) and (max-height: 820px)': {
		width: 'min(100%, 340px)',
	},
	...getLanternGlowCss({ maxWidth: '160px' }),
}

const authGreetingCss: CSSObject = {
	margin: `${spacing.lg} auto 0`,
	font: `800 clamp(1.7rem, 2.4vw, 2.1rem)/1.1 ${typography.fontFamilyDisplay}`,
	letterSpacing: '-0.02em',
	color: colors.text,
}

const authGreetingSubCss: CSSObject = {
	margin: `${spacing.sm} auto 0`,
	color: colors.textMuted,
	maxWidth: '34ch',
}

const authFactCss: CSSObject = {
	position: 'relative' as const,
	margin: 0,
	textAlign: 'center' as const,
	fontSize: '0.92rem',
	color: colors.textMuted,
}

const authFormCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column' as const,
	gap: spacing.md,
}

/* Fields sit on the lighter surface, so they take the canvas tone and read
   as wells in both themes. */
const authInputCss = getFieldControlCss({ background: 'canvas' })

const fieldAsideCss: CSSObject = {
	fontSize: '0.88rem',
}

const signupConsentCss: CSSObject = {
	margin: 0,
	fontSize: '0.85rem',
	lineHeight: 1.5,
	color: colors.textMuted,
	'& a': {
		color: colors.textMuted,
		textDecoration: 'underline',
		textDecorationThickness: '1.5px',
		textUnderlineOffset: '3px',
	},
	'& a:hover': { color: colors.text },
}

const rememberCss: CSSObject = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.sm,
	fontSize: '0.95rem',
	color: colors.text,
	cursor: 'pointer',
	alignSelf: 'flex-start',
}

const rememberInputCss: CSSObject = {
	width: '1.1em',
	height: '1.1em',
	margin: 0,
	accentColor: colors.primary,
	cursor: 'pointer',
}

/* Status/error line. The `success-in` keyframes live in public/styles.css
   inside the reduced-motion-gated block, so the entrance simply no-ops when
   motion is off. */
export const formMessageCss: CSSObject = {
	margin: 0,
	fontSize: '0.95rem',
	lineHeight: 1.5,
	textAlign: 'left' as const,
	color: colors.textMuted,
	'& a': {
		color: colors.primaryText,
		textDecorationThickness: '1.5px',
		textUnderlineOffset: '3px',
	},
	'& a:hover': { color: colors.text },
	'&[data-tone="error"]': {
		color: colors.error,
	},
	[motionOk]: {
		'&:not([hidden])': {
			animation: `success-in 250ms ${transitions.easeOut} both`,
		},
	},
}

const turnstileStatusCss: CSSObject = {
	display: 'grid',
	'& > p': { gridArea: '1 / 1' },
}

const authSubmitCss = [
	getSwapLabelCss(),
	{
		marginTop: spacing.xs,
		'&:disabled, &[aria-disabled="true"]': {
			opacity: 0.7,
			cursor: 'progress',
			transform: 'none',
		},
		[hoverMq]: {
			'&[aria-disabled="true"]:hover, &[aria-disabled="true"]:active': {
				transform: 'none',
				boxShadow: 'none',
			},
		},
	},
]
