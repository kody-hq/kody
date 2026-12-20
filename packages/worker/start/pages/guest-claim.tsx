import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'

import { AuthLayout } from '../components/auth-layout.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Alert } from '../components/alert.tsx'
import { TextLink } from '../components/text-link.tsx'
import type {
	GuestClaimPageData,
	GuestClaimPageError,
	GuestComesWithCounts,
} from '#start/server/guest-claim'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { formatGuestDate } from './guest-banner.tsx'
import { Input } from '../components/input.tsx'
import { UsernameChoiceField } from '../components/username-choice-field.tsx'
import { useState } from 'react'

const errorCopy: Record<GuestClaimPageError, string> = {
	email_invalid: 'That does not look like an email address.',
	code_missing: 'Start again with your email to get a new code.',
	code_invalid: 'That code did not match. Check the email and try again.',
	code_expired: 'That code expired. Send a new one.',
	too_many_attempts: 'Too many wrong codes. Send a new one.',
	send_failed: 'Kody could not send the email. Try again in a minute.',
	rate_limited:
		'Too many codes were sent. Wait an hour, or claim with GitHub or Google.',
	already_claimed: 'This guest account was already claimed.',
	deleted: 'This guest account was deleted.',
	username_invalid:
		'Usernames use letters, numbers, and dashes. Try a different one.',
	username_taken: 'That username is taken. Try a different one.',
	email_taken:
		'That email already has a Kody account. Choose "I already have an account" instead.',
	no_account:
		'No Kody account uses that email yet. Make a new account instead.',
	merge_blocked:
		'Something in this guest account cannot move into that account. Make a new account instead.',
	no_verified_email:
		'That sign-in did not share a verified email. Try another way.',
	account_unavailable: 'That account cannot take a claim right now.',
	provider_unavailable: 'That sign-in option is not available right now.',
}

const pillLabels: Array<[keyof GuestComesWithCounts, string, string]> = [
	['packages', 'package', 'packages'],
	['memories', 'memory', 'memories'],
	['jobs', 'job', 'jobs'],
	['runs', 'run of history', 'runs of history'],
]

/** "Comes with you" pills. Empty categories get no pill; all empty hides it. */
function ComesWithYou(props: { counts: GuestComesWithCounts }) {
	const pills = pillLabels.flatMap(([key, one, many]) => {
		const value = props.counts[key] ?? 0
		return value > 0 ? [`${value} ${value === 1 ? one : many}`] : []
	})
	if (pills.length === 0) return null
	return (
		<section aria-label="Comes with you" {...css(comesWithCss)}>
			<h2 {...css(sectionLabelCss)}>Comes with you</h2>
			<ul {...css(pillListCss)}>
				{pills.map((label) => (
					<li key={label} className={pillClass}>
						{label}
					</li>
				))}
			</ul>
		</section>
	)
}

export function GuestClaimRoute(props: { data: GuestClaimPageData }) {
	const { data } = props
	if (data.kind === 'not_found') {
		return (
			<AuthLayout
				title="This claim link is not active"
				description="The guest account was already claimed or has been deleted."
			>
				<Button
					href="/login"
					variant="primary"
					size="md"
					{...css(primaryButtonCss)}
				>
					Log in
				</Button>
			</AuthLayout>
		)
	}
	if (data.kind === 'claimed') return <GuestClaimed data={data} />
	return <GuestClaimForms data={data} />
}

function GuestClaimed(props: {
	data: Extract<GuestClaimPageData, { kind: 'claimed' }>
}) {
	const { data } = props
	return (
		<AuthLayout
			title="Your account is claimed"
			description={
				data.mode === 'merge'
					? 'Everything from the guest account moved into your account.'
					: data.username
						? `Welcome to Kody, ${data.username}. Your guest work is now yours to keep.`
						: 'Your guest work is now yours to keep.'
			}
		>
			<div className={stackClass}>
				<span {...css(checkBadgeCss)} aria-hidden="true">
					{renderIcon('check', { size: '1.4rem' })}
				</span>
				<ComesWithYou counts={data.comesWith} />
				<ul {...css(checkListCss)}>
					<li className={checkItemClass}>
						{renderIcon('check', { size: '1rem' })}
						<span>
							Your connected agents keep working. No need to reconnect or log in
							again.
						</span>
					</li>
					{data.mode === 'merge' ? null : (
						<li className={checkItemClass}>
							{renderIcon('check', { size: '1rem' })}
							<span>Your $5 welcome credits are on the account.</span>
						</li>
					)}
				</ul>
				<Button
					href="/account"
					variant="primary"
					size="md"
					{...css(primaryButtonCss)}
				>
					Go to your account
				</Button>
			</div>
		</AuthLayout>
	)
}

function GuestClaimForms(props: {
	data: Extract<GuestClaimPageData, { kind: 'claim' }>
}) {
	const { data } = props
	const [username, setUsername] = useState('')
	const action = `/claim/${encodeURIComponent(data.code)}`
	const status =
		data.phase === 'active'
			? `Full access until ${formatGuestDate(data.fullAccessUntil)} MT. Claim it to keep everything.`
			: `Full access ended, so this account is read-only. It will be deleted on ${formatGuestDate(data.deleteAt)} MT unless you claim it.`
	return (
		<AuthLayout title="Claim your guest account" description={status}>
			<div className={stackClass}>
				{data.phase === 'hold' ? (
					<p role="status" {...css(holdNoticeCss)}>
						Read-only hold. Delete date: {formatGuestDate(data.deleteAt)} MT
					</p>
				) : null}
				{data.error ? (
					<Alert tone="error" role="alert">
						{errorCopy[data.error]}
					</Alert>
				) : null}
				<ComesWithYou counts={data.comesWith} />
				{data.step === 'code' ? (
					<form method="post" action={action} className={formClass}>
						<input type="hidden" name="action" value="email_finish" />
						<input type="hidden" name="email" value={data.codeEmail ?? ''} />
						<label className={labelClass}>
							<span>
								Enter the code sent to {data.codeEmail || 'your email'}
							</span>
							<Input
								name="code"
								inputMode="numeric"
								autoComplete="one-time-code"
								pattern="[0-9]*"
								maxLength={6}
								required
								defaultValue={data.devCode ?? ''}
							/>
						</label>
						<Button
							type="submit"
							variant="primary"
							size="md"
							{...css(primaryButtonCss)}
						>
							Finish claiming
						</Button>
						<TextLink
							tone="muted"
							href={action}
							{...css({ '--justify-self': 'center', '--line-height': 1.5 })}
						>
							Use a different email
						</TextLink>
					</form>
				) : (
					<>
						{data.signedInAccount ? (
							<form method="post" action={action} className={cardClass}>
								<input type="hidden" name="action" value="merge_signed_in" />
								<h2 className={sectionTitleClass}>
									Move it into {data.signedInAccount.username}
								</h2>
								<p className={mutedClass}>
									Packages, memories, jobs, and run history move into your
									account. Name clashes get a new name. The agent connection
									that created this guest keeps working and will act as{' '}
									{data.signedInAccount.username} with access to that account,
									including its packages, secrets, email and jobs.
								</p>
								<Button
									type="submit"
									variant="primary"
									size="md"
									{...css(primaryButtonCss)}
								>
									Move everything into this account
								</Button>
							</form>
						) : null}
						<section className={cardClass} aria-labelledby="claim-new">
							<h2 id="claim-new" className={sectionTitleClass}>
								Make a new account
							</h2>
							<form
								method="post"
								action={action}
								className={formClass}
								noValidate
							>
								<input type="hidden" name="action" value="email_start" />
								<input type="hidden" name="mode" value="new" />
								<UsernameChoiceField
									inputId="guest-claim-username"
									value={username}
									onChange={setUsername}
								/>
								<label className={labelClass}>
									<span>Email</span>
									<Input
										name="email"
										type="email"
										autoComplete="email"
										required
									/>
								</label>
								<Button
									type="submit"
									variant="primary"
									size="md"
									{...css(primaryButtonCss)}
								>
									Email me a code
								</Button>
							</form>
							<ProviderButtons action={action} providers={data.providers} />
						</section>
						<section className={cardClass} aria-labelledby="claim-existing">
							<h2 id="claim-existing" className={sectionTitleClass}>
								I already have an account
							</h2>
							<form method="post" action={action} className={formClass}>
								<input type="hidden" name="action" value="email_start" />
								<input type="hidden" name="mode" value="merge" />
								<label className={labelClass}>
									<span>Account email</span>
									<Input
										name="email"
										type="email"
										autoComplete="email"
										required
									/>
								</label>
								<Button
									type="submit"
									variant="secondary"
									size="md"
									{...css(secondaryButtonCss)}
								>
									Email me a code
								</Button>
							</form>
							<ProviderButtons action={action} providers={data.providers} />
						</section>
						<p className={mutedClass}>
							Claiming keeps your connected agents working. No need to reconnect
							or log in again.
						</p>
					</>
				)}
			</div>
		</AuthLayout>
	)
}

function ProviderButtons(props: {
	action: string
	providers: { github: boolean; google: boolean }
}) {
	const options = [
		props.providers.github ? (['github', 'GitHub'] as const) : null,
		props.providers.google ? (['google', 'Google'] as const) : null,
	].filter((value) => value !== null)
	if (options.length === 0) return null
	return (
		<div {...css(providerRowCss)}>
			{options.map(([provider, label]) => (
				<form key={provider} method="post" action={props.action}>
					<input type="hidden" name="action" value="provider" />
					<input type="hidden" name="provider" value={provider} />
					<Button
						type="submit"
						variant="secondary"
						size="md"
						{...css(providerButtonCss)}
					>
						Continue with {label}
					</Button>
				</form>
			))}
		</div>
	)
}

const primaryButtonCss = { '--width': '100%' }
const secondaryButtonCss = { '--width': '100%' }
const providerButtonCss = { '--width': '100%' }
const [stackClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_lg)',
})()
const [formClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()
const [cardClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_lg)',
	'--border': '1px solid var(--color_border)',
	'--border-radius': 'var(--radius_lg)',
	'--background': 'var(--color_background)',
})()
const [sectionTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
})()
const sectionLabelCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.textMuted,
}
const [labelClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_medium)',
})()
const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--line-height': 1.5,
})()
const holdNoticeCss: TokenamiProperties = {
	'--margin': 0,
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.warning}`,
	'--color': colors.warningText,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
}
const comesWithCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.sm,
}
const pillListCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
}
const [pillClass] = css.compose({
	'--padding': 'var(--space_xs) var(--space_md)',
	'--border-radius': 'var(--radius_full)',
	'--background': 'var(--color_primary-softest)',
	'--color': 'var(--color_primary-text)',
	'--border': '1px solid var(--color_primary-soft)',
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_medium)',
})()
const providerRowCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fit, minmax(10rem, 1fr))',
	'--gap': spacing.sm,
}
const checkBadgeCss: TokenamiProperties = {
	'--justify-self': 'center',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '2.75rem',
	'--height': '2.75rem',
	'--border-radius': radius.full,
	'--background': colors.primarySoft,
	'--color': colors.primaryText,
}
const checkListCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
}
const [checkItemClass] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_sm)',
	'--align-items': 'flex-start',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--{&_svg}_color': 'var(--color_primary)',
	'--{&_svg}_flex': 'none',
	'--{&_svg}_margin-top': 'var(--space_xs)',
})()
