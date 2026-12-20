import { css, type TokenamiProperties } from '@tokenami/css'
import { pageDescriptionCss } from '#universal/styles/style-primitives.ts'
import { Badge } from '../components/badge.tsx'
import { Button } from './button.tsx'

import { workspaceLandingItem } from '#client/routes/account-rail.ts'
import { buildAuthLink } from '#client/auth-links.ts'
import { formatCommunityPublishedDate } from '#universal/community-display.ts'
import type { ProfileShellLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

import { UserAvatar } from './user-avatar.tsx'

const profilePagePath = (username: string) => routes.profile.href({ username })

export function renderProfileIdentity(
	shell: ProfileShellLoaderData,
	options?: {
		workspaceOrgSlug?: string | null
		/** Members of a public team org get a way back to its home. */
		orgHomeHref?: string | null
	},
) {
	const workspaceSlug = options?.workspaceOrgSlug?.trim() || shell.username
	const isOrg = shell.ownerKind === 'org'
	const orgHomeHref = isOrg ? options?.orgHomeHref : null
	return (
		<header className={identityClass} data-testid="profile-identity">
			<div className={avatarWrapClass}>
				<UserAvatar
					displayName={shell.displayName}
					avatarUrl={shell.avatarUrl}
					size={{ narrow: 72, wide: 160 }}
					variant="well"
					testId="profile-avatar"
				/>
			</div>
			<div className={identityCopyClass}>
				<div className={nameRowClass}>
					<h1 className={displayNameClass} data-testid="profile-display-name">
						{shell.displayName}
					</h1>
					{shell.isSelf && shell.visibility === 'private' ? (
						<Badge tone="accent" data-testid="profile-private-badge">
							Private
						</Badge>
					) : null}
					{isOrg ? (
						<Badge tone="accent" data-testid="profile-org-badge">
							Organization
						</Badge>
					) : null}
				</div>
				<p {...usernameProps} data-testid="profile-username">
					@{shell.username}
				</p>
				{shell.bio ? (
					<p className={bioClass} data-testid="profile-bio">
						{shell.bio}
					</p>
				) : null}
				<p className={joinedClass} data-testid="profile-joined">
					{isOrg ? 'Created' : 'Joined'}{' '}
					{formatCommunityPublishedDate(shell.joinedAt)}
				</p>
				{orgHomeHref ? (
					<div
						className={actionsClass}
						data-testid="profile-org-member-actions"
					>
						<p className={guestCtaCopyClass}>
							You're a member. Everyone sees this public page.
						</p>
						<Button
							href={orgHomeHref}
							data-testid="profile-org-home"
							variant="secondary"
						>
							Organization home
						</Button>
						<Button
							href={workspaceLandingItem(shell.username).href}
							variant="secondary"
						>
							Workspace
						</Button>
					</div>
				) : null}
				{shell.isSelf ? (
					<div className={actionsClass} data-testid="profile-actions">
						<Button
							href={workspaceLandingItem(workspaceSlug).href}
							data-testid="profile-workspace"
							variant="secondary"
						>
							Workspace
						</Button>
						<Button href={routes.account.href()} variant="secondary">
							Account settings
						</Button>
					</div>
				) : null}
				{!shell.loggedIn
					? renderProfileLoggedOutCtas(profilePagePath(shell.username))
					: null}
			</div>
		</header>
	)
}

export function renderOrgIdentity(input: {
	name: string
	handle: string
	avatarName: string
	avatarUrl?: string | null
	role: string
	/** Set when the org's page at `/@slug` is public. */
	publicPageHref?: string | null
}) {
	return (
		<header className={identityClass} data-testid="org-identity">
			<div className={avatarWrapClass}>
				<UserAvatar
					displayName={input.avatarName}
					avatarUrl={input.avatarUrl ?? null}
					size={{ narrow: 72, wide: 160 }}
					variant="well"
				/>
			</div>
			<div className={identityCopyClass}>
				<div className={nameRowClass}>
					<h1 className={displayNameClass}>{input.name}</h1>
					<Badge tone="accent" data-testid="org-role">
						{input.role}
					</Badge>
				</div>
				<p {...usernameProps}>{input.handle}</p>
				{input.publicPageHref ? (
					<div className={actionsClass}>
						<Button
							href={input.publicPageHref}
							data-testid="org-public-page"
							variant="secondary"
						>
							View public page
						</Button>
					</div>
				) : null}
			</div>
		</header>
	)
}

function renderProfileLoggedOutCtas(returnTo: string) {
	return (
		<div {...css(guestCtaCss)} data-testid="profile-guest-cta">
			<p className={guestCtaCopyClass}>
				Log in or sign up to fork these packages.
			</p>
			<p className={guestCtaActionsClass}>
				<Button
					href={buildAuthLink(routes.login.href(), returnTo)}
					variant="secondary"
					size="lg"
				>
					Log in
				</Button>
				<Button
					href={buildAuthLink(routes.signup.href(), returnTo)}
					variant="primary"
					size="lg"
				>
					Sign up
				</Button>
			</p>
		</div>
	)
}

const [identityClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
})()

const [avatarWrapClass] = css.compose({
	'--line-height': 0,
	'--width': 'fit-content',
})()

const [identityCopyClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--min-width': '0',
})()

const [nameRowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--flex-wrap': 'wrap',
})()

const [displayNameClass] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_display)',
	'--font-size': 'clamp(1.65rem, 3vw, 2.15rem)',
	'--font-weight': 740,
	'--letter-spacing': '-0.022em',
	'--line-height': 1.12,
	'--color': 'var(--color_text)',
	'--overflow-wrap': 'anywhere',
})()

const usernameProps = css(pageDescriptionCss, {
	'--font-size': typography.fontSize.lg,
	'--color': colors.textMuted,
})

const [bioClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text)',
	'--max-width': '42ch',
	'--text-wrap': 'pretty',
	'--overflow-wrap': 'anywhere',
})()

const [joinedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const [actionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const guestCtaCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
} satisfies TokenamiProperties

const [guestCtaCopyClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--max-width': '36ch',
})()

const [guestCtaActionsClass] = css.compose({
	'--margin': 0,
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
	'--{&_a}_text-decoration': 'none',
	'--{&_a}_width': 'fit-content',
})()
