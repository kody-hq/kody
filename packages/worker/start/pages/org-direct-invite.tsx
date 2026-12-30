/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import { useRouteContext } from '@tanstack/react-router'
import { useState } from 'react'
import type { OrgDirectInviteLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import {
	cardCss,
	nativeDisclosureCss,
	pageDescriptionCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { buildPendingVerificationPath } from '#client/routes/pending-verification-path.ts'
import { AccountsPicker } from '../components/account-picker.tsx'
import { Button } from '../components/button.tsx'
import { stackCss } from '../components/layout.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { TextLink } from '../components/text-link.tsx'
import { useHomeHref } from '../components/use-home-href.ts'
import { UserAvatar } from '../components/user-avatar.tsx'
import {
	renderPendingInviteActions,
	usePendingInviteActions,
} from './pending-invite-actions.tsx'

type ReadyInvite = Extract<OrgDirectInviteLoaderData, { ok: true }>

export function OrgDirectInvitePage({
	data,
}: {
	data: OrgDirectInviteLoaderData
}) {
	const homeHref = useHomeHref()
	if (!data.ok)
		return (
			<section css={pageCss} data-testid="org-direct-invite-unusable">
				<header css={pageHeaderCss}>
					<h1 css={pageTitleCss}>Invite</h1>
					<p css={pageDescriptionCss}>This invite cannot be used.</p>
				</header>
				<div css={[cardCss, stackCss('lg')]}>
					<p role="alert" css={bodyCss}>
						{data.error}
					</p>
					<p css={bodyCss}>
						<TextLink tone="muted" href={homeHref}>
							Go home
						</TextLink>
					</p>
				</div>
			</section>
		)
	return <ReadyInvitePage data={data} />
}

function ReadyInvitePage({ data }: { data: ReadyInvite }) {
	const name = data.org.displayName?.trim() || data.org.slug
	const here = routes.orgDirectInvite.href({ token: data.token })
	return (
		<section
			css={pageCss}
			data-testid="org-direct-invite"
			data-viewer-state={data.viewer?.state ?? 'signed_out'}
		>
			<header css={pageHeaderCss}>
				<h1 css={pageTitleCss}>You're invited to {name}</h1>
				<p css={pageDescriptionCss}>This invite is for {data.addressedTo}.</p>
			</header>
			<div css={[cardCss, stackCss('lg')]}>
				<div css={orgRowCss}>
					<UserAvatar
						displayName={name}
						avatarUrl={data.org.avatarUrl}
						size={56}
						variant="well"
					/>
					<div css={orgTextCss}>
						<p css={orgNameCss}>{data.label}</p>
						<p css={mutedCss}>
							{name} (@{data.org.slug})
							{data.teamNames.length
								? ` · Teams: ${data.teamNames.join(', ')}`
								: ''}
						</p>
					</div>
				</div>
				<ViewerActions data={data} here={here} />
				<details css={nativeDisclosureCss}>
					<summary>Details</summary>
					<dl css={detailListCss}>
						<div>
							<dt>For</dt>
							<dd>{data.addressedTo}</dd>
						</div>
						{data.invitedBy ? (
							<div>
								<dt>Invited by</dt>
								<dd>{data.invitedBy}</dd>
							</div>
						) : null}
						<div>
							<dt>Expires</dt>
							<dd>{formatTimestampDate(data.expiresAt)}</dd>
						</div>
					</dl>
				</details>
			</div>
		</section>
	)
}

function ViewerActions({ data, here }: { data: ReadyInvite; here: string }) {
	const { actorKey } = useRouteContext({ from: '__root__' })
	const actions = usePendingInviteActions()
	const [choosingAccount, setChoosingAccount] = useState(false)
	const viewer = data.viewer
	if (!viewer) {
		const redirect = encodeURIComponent(here)
		return (
			<div css={actionsCss}>
				<Button
					href={`/login?redirectTo=${redirect}`}
					variant="primary"
					size="md"
				>
					Sign in to accept
				</Button>
				<Button
					href={`/signup?redirectTo=${redirect}`}
					variant="secondary"
					size="md"
				>
					Create an account
				</Button>
			</div>
		)
	}
	switch (viewer.state) {
		case 'wrong_account':
			return (
				<div css={stackCss('md')}>
					<p role="alert" css={bodyCss} data-testid="org-direct-invite-wrong">
						You're signed in as {viewer.label}, but this invite is for{' '}
						{data.addressedTo}. Switch to that account, or add it, and you'll
						come back here to accept.
					</p>
					{choosingAccount ? (
						<AccountsPicker
							expectedActor={actorKey}
							onBack={() => setChoosingAccount(false)}
							redirectTo={here}
						/>
					) : (
						<div css={actionsCss}>
							<Button
								type="button"
								variant="primary"
								size="md"
								data-testid="org-direct-invite-switch"
								onClick={() => setChoosingAccount(true)}
							>
								Switch account
							</Button>
						</div>
					)}
				</div>
			)
		case 'verify_email':
			return (
				<div css={stackCss('md')}>
					<p role="alert" css={bodyCss}>
						Verify your email to answer this invite.
					</p>
					<div css={actionsCss}>
						<Button
							href={buildPendingVerificationPath(here)}
							variant="primary"
							size="md"
						>
							Verify email
						</Button>
					</div>
				</div>
			)
		case 'already_member':
			return (
				<div css={stackCss('md')}>
					<p role="status" css={bodyCss}>
						You're already a member of this organization. Accepting still
						applies the role and access in this invite.
					</p>
					<InviteButtons data={data} actions={actions} />
				</div>
			)
		case 'can_accept':
			return (
				<div css={stackCss('md')}>
					<p css={mutedCss}>Signed in as {viewer.label}.</p>
					<InviteButtons data={data} actions={actions} />
				</div>
			)
		default: {
			const exhaustive: never = viewer.state
			throw new Error(`Unknown invite viewer state: ${String(exhaustive)}`)
		}
	}
}

function InviteButtons({
	data,
	actions,
}: {
	data: ReadyInvite
	actions: ReturnType<typeof usePendingInviteActions>
}) {
	const settled = actions.message !== null && actions.tone === 'info'
	return (
		<>
			{actions.message ? (
				<p
					role={actions.tone === 'error' ? 'alert' : 'status'}
					css={actions.tone === 'error' ? errorCss : bodyCss}
				>
					{actions.message}
				</p>
			) : null}
			{settled ? (
				<p css={bodyCss}>
					<TextLink href={data.org.homeHref}>Open {data.org.slug}</TextLink>
				</p>
			) : (
				renderPendingInviteActions(
					{ source: 'invite', id: data.inviteId },
					actions,
				)
			)}
		</>
	)
}

const pageCss: CSSObject = {
	...stackedPageCss,
	width: '100%',
	maxWidth: '36rem',
	marginInline: 'auto',
}

const bodyCss: CSSObject = {
	margin: 0,
	color: colors.text,
	fontSize: typography.fontSize.base,
	lineHeight: 1.5,
}

const mutedCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const errorCss: CSSObject = { ...bodyCss, color: colors.danger }

const orgRowCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
}

const orgTextCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
}

const orgNameCss: CSSObject = {
	margin: 0,
	fontWeight: 650,
	fontSize: typography.fontSize.lg,
}

const actionsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
	alignItems: 'center',
}

const detailListCss: CSSObject = {
	margin: 0,
	display: 'grid',
	gap: spacing.sm,
	'& dt': { fontSize: typography.fontSize.sm, color: colors.textMuted },
	'& dd': { margin: 0, color: colors.text, overflowWrap: 'anywhere' },
}
