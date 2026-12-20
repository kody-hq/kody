import { css } from '@tokenami/css'
import { orgRoleManagesMembers } from '#universal/org-roles.ts'
import { Button } from '../components/button.tsx'
import { useContext, type ReactNode } from 'react'
import { WorkspaceLayoutContext } from '../workspace-layout-context.ts'
import {
	profilePageCss,
	profileLayoutCss,
} from '../components/profile-layout.ts'
import { renderOrgIdentity } from '../components/profile-identity.tsx'
import { SiteLink } from '../components/site-link.tsx'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import {
	teamOrgManagementItems,
	workspaceLandingItem,
} from '#client/routes/account-rail.ts'
import { type IconName, renderIcon } from '../components/icon.tsx'
import {
	orgBillingPath,
	orgIdentity,
	orgRoleLabel,
	orgMembersPath,
	orgResourcePath,
	orgRoleManagesBilling,
	orgSettingsPath,
} from '#universal/org-pages.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
/**
 * Main column of a non-personal organization's home. Repositories,
 * connections, secrets, jobs, and the other org sections read that org.
 * Grant-only collaborators see what was shared with them instead of member
 * management.
 */
function renderOrgHomeMain(input: {
	showNavigation: boolean
	slug: string
	handle: string
	role: OrgRole | null
}) {
	const collaborator = input.role === null
	const manageItems = teamOrgManagementItems({
		orgSlug: input.slug,
		role: input.role,
	})
	const homeItems =
		manageItems.length > 0
			? [workspaceLandingItem(input.slug), ...manageItems]
			: []
	return (
		<div {...css(mainCss)} data-testid="org-home">
			{input.showNavigation && homeItems.length > 0 ? (
				<nav
					aria-label={`${input.handle} sections`}
					data-testid="org-home-nav"
					{...css(navCss)}
				>
					<p {...css(navEyebrowCss)}>Organization</p>
					<ul {...css(navListCss)}>
						{homeItems.map((item) => (
							<li key={item.href}>
								<SiteLink
									href={item.href}
									data-testid={`org-home-nav-${item.label.toLowerCase()}`}
									className={navLinkClass}
								>
									<span aria-hidden="true" {...css(navIconCss)}>
										{renderIcon(item.icon, { size: '1.1rem' })}
									</span>
									{item.label}
								</SiteLink>
							</li>
						))}
					</ul>
				</nav>
			) : null}
			<h2 {...css(headingCss)}>Get started</h2>
			<ul {...css(stepListCss)}>
				{collaborator
					? renderStep({
							icon: 'key',
							title: 'Use what was shared with you',
							body: `${input.handle} shared specific resources with you. To use them, connect an agent and choose ${input.handle} on the approval screen.`,
							action: (
								<Button
									href={orgResourcePath(input.slug, 'agents')}
									variant="secondary"
								>
									Connect an agent
								</Button>
							),
						})
					: orgRoleManagesMembers(input.role)
						? renderStep({
								icon: 'users',
								title: 'Invite members and share access',
								body: `Add people to ${input.handle} and choose their role. You can also update the organization's profile.`,
								action: (
									<div className={stepActionsClass}>
										<Button
											href={orgMembersPath(input.slug)}
											variant="secondary"
										>
											Members
										</Button>
										<Button
											href={orgSettingsPath(input.slug)}
											variant="secondary"
										>
											Settings
										</Button>
									</div>
								),
							})
						: renderStep({
								icon: 'users',
								title: 'View members and the organization profile',
								body: `See who is in ${input.handle} and open the organization's profile. Only an Owner can invite people or edit settings.`,
								action: (
									<div className={stepActionsClass}>
										<Button
											href={orgMembersPath(input.slug)}
											variant="secondary"
										>
											Members
										</Button>
										<Button
											href={orgSettingsPath(input.slug)}
											variant="secondary"
										>
											Settings
										</Button>
									</div>
								),
							})}
				{orgRoleManagesBilling(input.role)
					? renderStep({
							icon: 'wallet',
							title: 'Billing and seats',
							body: `Subscribe ${input.handle} to Kody Pro, billed per seat: every owner and member is one. Invoices and the payment method live there too.`,
							action: (
								<Button
									href={orgBillingPath(input.slug)}
									data-testid="org-home-billing"
									variant="secondary"
								>
									Open billing
								</Button>
							),
						})
					: null}
				{/* Grant-only collaborators open Agents only (orgSectionDenial);
            members get the full workspace. The collaborator CTA above already
            covers Agents, so skip this step for them. */}
				{collaborator
					? null
					: renderStep({
							icon: 'box',
							title: 'Repositories, agents, credentials, and jobs',
							body: `${input.handle} has its own repositories, connected agents, credentials, and jobs, separate from your personal account.`,
							action: (
								<div className={stepActionsClass}>
									<Button
										href={orgResourcePath(input.slug, 'repositories')}
										variant="secondary"
									>
										Repositories
									</Button>
									<Button
										href={orgResourcePath(input.slug, 'jobs')}
										variant="secondary"
									>
										Jobs
									</Button>
									<Button
										href={orgResourcePath(input.slug, 'agents')}
										variant="secondary"
									>
										Agents
									</Button>
									<Button
										href={orgResourcePath(input.slug, 'credentials')}
										variant="secondary"
									>
										Credentials
									</Button>
								</div>
							),
						})}
			</ul>
		</div>
	)
}
function renderStep(input: {
	icon: IconName
	title: string
	body: string
	action: ReactNode | null
}) {
	return (
		<li {...css(stepCss)}>
			<span aria-hidden="true" {...css(stepIconCss)}>
				{renderIcon(input.icon, { size: '1.25rem' })}
			</span>
			<div {...css(stepCopyCss)}>
				<h3 {...css(stepTitleCss)}>{input.title}</h3>
				<p {...css(stepBodyCss)}>{input.body}</p>
				{input.action ? <div>{input.action}</div> : null}
			</div>
		</li>
	)
}
const mainCss = { '--display': 'grid', '--gap': spacing.lg, '--min-width': '0' }
const navCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.lg,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
}
const navEyebrowCss = {
	'--margin': 0,
	'--font-size': '0.72rem',
	'--font-weight': 650,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
	'--color': colors.textMuted,
}
const navListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
}
const [navLinkClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--font-size': '0.95rem',
	'--font-weight': 600,
	'--hover_border-color': 'var(--color_primary)',
	'--hover_color': 'var(--color_primary-text)',
})()
const navIconCss = { '--display': 'inline-flex', '--color': colors.primaryText }
const headingCss = {
	'--margin': 0,
	'--font-family': typography.fontFamilyDisplay,
	'--font-size': '1.375rem',
	'--font-weight': 600,
	'--letter-spacing': '-0.018em',
	'--color': colors.text,
}
const stepListCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.md,
}
const stepCss = {
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': spacing.md,
	'--padding': spacing.lg,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
}
const stepIconCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--flex-shrink': 0,
	'--width': '2.5rem',
	'--height': '2.5rem',
	'--border-radius': radius.full,
	'--background-color': colors.primarySoftest,
	'--color': colors.primaryText,
}
const stepCopyCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--min-width': '0',
}
const [stepActionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
})()
const stepTitleCss = {
	'--margin': 0,
	'--font-size': '0.9375rem',
	'--font-weight': 600,
	'--color': colors.text,
}
const stepBodyCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--max-width': '60ch',
}

export function OrgHomePage({
	org,
	publicPageHref,
}: {
	org: {
		slug: string
		displayName: string | null
		avatarUrl?: string | null
		role: OrgRole | null
	}
	/** Link to the public `/@slug` page; null while the org is private. */
	publicPageHref?: string | null
}) {
	const inWorkspace = useContext(WorkspaceLayoutContext)
	const identity = orgIdentity(
		{ ...org, personal: false },
		{
			displayName: '',
			avatarUrl: null,
		},
	)
	return (
		<section {...css(profilePageCss)} data-testid="org-page">
			<div
				{...css(
					profileLayoutCss,
					inWorkspace && { '--grid-template-columns': 'minmax(0, 1fr)' },
				)}
			>
				{renderOrgIdentity({
					name: identity.name,
					handle: identity.handle,
					avatarName: identity.avatarName,
					avatarUrl: identity.avatarUrl,
					role: orgRoleLabel(org.role),
					publicPageHref,
				})}
				{renderOrgHomeMain({
					showNavigation: !inWorkspace,
					slug: org.slug,
					handle: identity.handle,
					role: org.role,
				})}
			</div>
		</section>
	)
}
