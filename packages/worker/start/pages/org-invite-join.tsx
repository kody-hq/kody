/** @jsxImportSource @emotion/react */
import { useHomeHref } from '../components/use-home-href.ts'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import {
	joinOrganization,
	declineOrganizationInvite,
} from '#start/server/join-organization'
import { captureClientException } from '#client/sentry-client.ts'
import { inviteLinkOfferCopy } from '#universal/invite-link-offer-copy.ts'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import type { CSSObject } from '@emotion/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { isRedirect, useRouter, useRouteContext } from '@tanstack/react-router'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { buildErrorAgentPrompt } from '#universal/error-agent-prompt.ts'
import { renderIcon } from '../components/icon.tsx'
import { UserAvatar } from '../components/user-avatar.tsx'
import { stackCss } from '../components/layout.tsx'
import type { OrgInviteJoinLoaderData } from '#universal/loader-data.ts'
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
import { permissionsMutationOptions } from '../permissions-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'

function inviteErrorPrompt(error: string, slug?: string) {
	return buildErrorAgentPrompt({
		activity: slug
			? 'Joining an organization from an invite link.'
			: 'Opening an organization invite link.',
		errorCode: slug ? 'org_invite_join_failed' : 'org_invite_unusable',
		errorMessage: error,
		ids: { path: '/join', ...(slug ? { orgSlug: slug } : {}) },
		likelyCause: slug
			? 'The invite could not be accepted (expired, already used, or permission issue).'
			: 'The invite expired, was revoked, or the token is invalid.',
		nextSteps: [
			'Ask the org owner to send a fresh invite.',
			'Confirm I am signed in as the invited email.',
		],
		kodyTools: ['search({ entity: "guide:organizations" })'],
		docs: ['search({ entity: "guide:organizations" })'],
	})
}
export function OrgInviteJoinPage({ data }: { data: OrgInviteJoinLoaderData }) {
	const homeHref = useHomeHref()
	const router = useRouter(),
		client = useQueryClient(),
		capture = useSubmitterScope()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const mutation = useMutation({
		mutationFn: async ({
			token,
			action,
		}: {
			action: 'accept' | 'decline'
			token: string
			actorKey: string | null
		}) => {
			const result =
				action === 'decline'
					? await declineOrganizationInvite({ data: token })
					: await joinOrganization({ data: token })
			return {
				needsLogin: false,
				alreadyMember: 'alreadyMember' in result ? result.alreadyMember : false,
				redirectTo: result.redirectTo,
			}
		},
		...permissionsMutationOptions(client, actorKey),
	})
	function reconcileFailedAcceptance(error: unknown, active: () => boolean) {
		if (!active() || isRedirect(error)) return
		// This entry read also records a pending invitation. Reconcile acceptance failures
		// (including committed writes whose response was lost), but do not rerun
		// it for a decline whose response could be lost and recreate its pending row.
		// Per-call mutation callbacks do not await returned promises.
		void router
			.invalidate({ filter: (match) => match.routeId === '/join/$token' })
			.catch(captureClientException)
	}
	if (!data.ok)
		return (
			<section css={pageCss}>
				<header css={pageHeaderCss}>
					<h1 css={pageTitleCss}>Invite link</h1>
					<p css={pageDescriptionCss}>This invite link cannot be used.</p>
				</header>
				<div css={[cardCss, stackCss('lg')]}>
					<p role="alert" css={bodyCss}>
						{data.error}
					</p>
					<ErrorAgentPromptButton prompt={inviteErrorPrompt(data.error)} />
					<p css={footerCss}>
						<TextLink tone="muted" href={homeHref}>
							Go home
						</TextLink>
					</p>
				</div>
			</section>
		)
	const copy = inviteLinkOfferCopy(data)
	const name = data.org.displayName?.trim() || data.org.slug
	const loginHref = `/login?redirectTo=${encodeURIComponent(routes.orgInviteJoin.href({ token: data.token }))}`,
		signupHref = `/signup?redirectTo=${encodeURIComponent(routes.orgInviteJoin.href({ token: data.token }))}`
	const message =
		mutation.error?.message ??
		(mutation.isSuccess && !mutation.data.needsLogin
			? mutation.data.alreadyMember
				? copy.satisfied
				: mutation.variables.action === 'decline'
					? 'Invite declined.'
					: 'Invite accepted.'
			: null)
	return (
		<section
			css={pageCss}
			data-testid="org-invite-join"
			data-invite-kind={data.offer.kind}
		>
			<header css={pageHeaderCss}>
				<h1 css={pageTitleCss}>{copy.title}</h1>
				<p css={pageDescriptionCss}>
					{data.alreadyMember ? copy.satisfied : copy.description}
				</p>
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
						<p css={orgNameCss}>{copy.subject}</p>
						<p css={orgDetailCss}>{copy.subjectDetail}</p>
					</div>
				</div>
				{copy.notice && !data.alreadyMember ? (
					<p css={noticeCss} data-testid="org-invite-join-notice">
						{copy.notice}
					</p>
				) : null}
				{message ? (
					<>
						<p
							role={mutation.error ? 'alert' : 'status'}
							css={mutation.error ? errorMessageCss : infoMessageCss}
						>
							{message}
						</p>
						{mutation.error ? (
							<ErrorAgentPromptButton
								prompt={inviteErrorPrompt(message, data.org.slug)}
							/>
						) : null}
					</>
				) : null}
				{data.alreadyMember ? (
					<p css={footerCss}>
						<Button
							href={copy.openHref}
							variant="primary"
							size="md"
							css={linkButtonCss}
						>
							{copy.openLabel}
						</Button>
					</p>
				) : data.authenticated ? (
					<div css={actionsCss}>
						<Button
							type="button"
							disabled={mutation.isPending || mutation.isSuccess}
							data-testid="org-invite-join-confirm"
							pending={
								mutation.isPending && mutation.variables.action === 'accept'
							}
							pendingLabel="Accepting…"
							variant="primary"
							size="md"
							css={iconButtonCss}
							onClick={() => {
								const active = capture()
								mutation.mutate(
									{ token: data.token, actorKey, action: 'accept' },
									{
										onError: (error) =>
											reconcileFailedAcceptance(error, active),
										onSuccess: (result) => {
											if (active())
												void router.navigate({
													href: result.needsLogin
														? loginHref
														: result.redirectTo,
												})
										},
									},
								)
							}}
						>
							{renderIcon('plus', { size: '1.05rem' })}
							{copy.acceptLabel}
						</Button>
						<Button
							type="button"
							disabled={mutation.isPending || mutation.isSuccess}
							data-testid="org-invite-join-decline"
							variant="secondary"
							size="md"
							onClick={() => {
								const active = capture()
								mutation.mutate(
									{ token: data.token, actorKey, action: 'decline' },
									{
										onSuccess: (result) => {
											if (active())
												void router.navigate({ href: result.redirectTo })
										},
									},
								)
							}}
							pending={
								mutation.isPending && mutation.variables.action === 'decline'
							}
							pendingLabel="Declining…"
						>
							Decline
						</Button>
					</div>
				) : (
					<div css={actionsCss}>
						<Button
							href={loginHref}
							variant="primary"
							size="md"
							css={linkButtonCss}
						>
							Sign in to accept
						</Button>
						<Button
							href={signupHref}
							variant="secondary"
							size="md"
							css={linkSecondaryButtonCss}
						>
							Create an account
						</Button>
					</div>
				)}
				<details
					css={nativeDisclosureCss}
					data-testid="org-invite-join-details"
				>
					<summary>Details</summary>
					<dl css={detailListCss}>
						<div>
							<dt>Organization</dt>
							<dd>
								{name} (@{data.org.slug})
							</dd>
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
const pageCss: CSSObject = {
	...stackedPageCss,
	// Same centered reading column as other public pages (support, verify-email).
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

const footerCss: CSSObject = {
	margin: 0,
}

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

const orgDetailCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const actionsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	gap: spacing.sm,
	alignItems: 'center',
}

const infoMessageCss: CSSObject = {
	margin: 0,
	color: colors.text,
}

const errorMessageCss: CSSObject = {
	margin: 0,
	color: colors.danger,
}

const noticeCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.5,
}

const detailListCss = {
	margin: 0,
	display: 'grid',
	gap: spacing.sm,
	'& dt': {
		fontSize: typography.fontSize.sm,
		color: colors.textMuted,
	},
	'& dd': {
		margin: 0,
		color: colors.text,
		overflowWrap: 'anywhere' as const,
	},
}

const iconButtonCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.xs,
}

const linkButtonCss = {
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	textDecoration: 'none',
	'&:link, &:visited, &:hover, &:active, &:focus, &:focus-visible': {
		textDecoration: 'none',
	},
}

const linkSecondaryButtonCss = {
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	textDecoration: 'none',
	'&:link, &:visited, &:hover, &:active, &:focus, &:focus-visible': {
		textDecoration: 'none',
	},
}
