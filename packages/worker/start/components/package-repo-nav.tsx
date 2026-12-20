import { css } from '@tokenami/css'
import { revealCurrentTab } from './reveal-current-tab.ts'
import { useContext, type CSSProperties, type ReactNode } from 'react'
import { PackageCommands } from '../commands/package-commands.tsx'
import { packageCollaboratorsHref } from '#universal/package-collaborators.ts'
import { SiteLink } from './site-link.tsx'
import { Badge } from './badge.tsx'
import { IdentityIconMark } from './identity-icon-mark.tsx'
import {
	getPackageSettingsHref,
	getPackageTreeHref,
} from '#universal/package-files.ts'
import type { PackageRepoActions } from '#universal/package-repo-actions.ts'
import { usePackageInstall } from '../use-package-install.ts'
import {
	PackageInstallContext,
	renderPackageRepoActions,
} from './package-title-actions.tsx'
import { PackageFollowContext } from './package-follow-context.ts'
import {
	PackageFollowPanel,
	PackageFollowProvider,
} from './package-follow-panel.tsx'
import { renderInstallStrip } from './community-detail-sections.tsx'
import {
	type PackageCredentialsTab,
	packageCredentialsTabHref,
	packageCredentialsTabLabel,
	packageCredentialsTabs,
} from '#universal/package-credentials-page.ts'
import { renderPackageStatusSignifiers } from './package-status-signifiers.tsx'
import {
	underlineLinkTabCss,
	underlineLinkTabsCss,
} from '#universal/styles/style-primitives.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import { withInstallOrg } from '#universal/community-search.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

type PackageRepoNavActive =
	| 'repo'
	| 'files'
	| 'merge-requests'
	| 'settings'
	| 'collaborators'
	| 'connected-people'
	/** Forks has no tab of its own; it is reached from the Forks count. */
	| 'forks'
	| PackageCredentialsTab

function renderPackageRepoNav(input: {
	username: string
	kodyId: string
	filesHref: string
	viewerCanManage: boolean
	/** Saved packages the viewer's org owns: credential and trigger tabs. */
	showCredentialTabs: boolean
	openMergeRequestCount?: number
	/** Saved packages the viewer may manage access to (`package:manage_access`). */
	showCollaboratorsTab: boolean
	/** Manage on a package with an app: who signed in with Kody. */
	showConnectedPeopleTab: boolean
	/** Defaults to true. Pass false only to hide Files intentionally. */
	showFilesNav?: boolean
	active: PackageRepoNavActive
	installOrg?: string | null
}) {
	const repoHref = withInstallOrg(
		routes.communityPackage.href({
			username: input.username,
			kodyId: input.kodyId,
		}),
		input.installOrg,
	)
	const settingsHref = getPackageSettingsHref({
		username: input.username,
		kodyId: input.kodyId,
	})
	const showFilesNav = input.showFilesNav !== false
	const { openMergeRequestCount } = input
	return (
		<nav
			aria-label="Repository"
			data-testid="package-repo-nav"
			ref={revealCurrentTab}
			{...css(underlineLinkTabsCss)}
		>
			<SiteLink
				href={repoHref}
				aria-current={input.active === 'repo' ? 'page' : undefined}
				data-testid="package-repo-nav-repo"
				{...css(underlineLinkTabCss)}
			>
				Repo
			</SiteLink>
			{showFilesNav ? (
				<SiteLink
					href={withInstallOrg(input.filesHref, input.installOrg)}
					aria-current={input.active === 'files' ? 'page' : undefined}
					data-testid="package-repo-nav-files"
					{...css(underlineLinkTabCss)}
				>
					Files
				</SiteLink>
			) : null}
			{openMergeRequestCount !== undefined ? (
				<SiteLink
					href={withInstallOrg(
						routes.communityPackageMergeRequests.href(input),
						input.installOrg,
					)}
					data-testid="package-repo-nav-merge-requests"
					aria-current={input.active === 'merge-requests' ? 'page' : undefined}
					{...css(underlineLinkTabCss)}
				>
					Merge requests
					{openMergeRequestCount > 0 ? (
						<Badge
							tone="accent"
							role="img"
							aria-label={`${openMergeRequestCount} open merge request${openMergeRequestCount === 1 ? '' : 's'}`}
							data-testid="package-open-merge-request-count"
							{...css({ '--margin-inline-start': spacing.xs })}
						>
							{openMergeRequestCount}
						</Badge>
					) : null}
				</SiteLink>
			) : null}
			{input.showCredentialTabs
				? packageCredentialsTabs.map((tab) => (
						<SiteLink
							key={tab}
							href={packageCredentialsTabHref({
								username: input.username,
								kodyId: input.kodyId,
								tab,
							})}
							aria-current={input.active === tab ? 'page' : undefined}
							data-testid={`package-repo-nav-${tab}`}
							{...css(underlineLinkTabCss)}
						>
							{packageCredentialsTabLabel(tab)}
						</SiteLink>
					))
				: null}
			{input.showCollaboratorsTab ? (
				<SiteLink
					href={packageCollaboratorsHref({
						username: input.username,
						kodyId: input.kodyId,
					})}
					aria-current={input.active === 'collaborators' ? 'page' : undefined}
					data-testid="package-repo-nav-collaborators"
					{...css(underlineLinkTabCss)}
				>
					Collaborators
				</SiteLink>
			) : null}
			{input.showConnectedPeopleTab ? (
				<SiteLink
					href={routes.communityPackageConnectedPeople.href({
						username: input.username,
						kodyId: input.kodyId,
					})}
					aria-current={
						input.active === 'connected-people' ? 'page' : undefined
					}
					data-testid="package-repo-nav-connected-people"
					{...css(underlineLinkTabCss)}
				>
					Connected people
				</SiteLink>
			) : null}
			{input.viewerCanManage ? (
				<SiteLink
					href={settingsHref}
					aria-current={input.active === 'settings' ? 'page' : undefined}
					data-testid="package-repo-nav-settings"
					{...css(underlineLinkTabCss)}
				>
					Settings
				</SiteLink>
			) : null}
		</nav>
	)
}

type PackageRepoHeaderProps = {
	username: string
	kodyId: string
	isPrivate: boolean
	isListed?: boolean
	/** Defaults to true (saved package). Plain repos pass false. */
	hasPackage?: boolean
	viewerIsOwner: boolean
	viewerCanManage: boolean
	/** Shows the Collaborators tab. Defaults to false. */
	viewerCanManageAccess?: boolean
	/** Shows the Connected people tab. Defaults to false. */
	viewerCanSeeConnectedPeople?: boolean
	openMergeRequestCount?: number
	active: PackageRepoNavActive
	filesHref?: string
	listingId?: string | null
	defaultBranch?: string | null
	description?: string
	ownerProfilePublic?: boolean
	iconUrl?: string | null
	iconName?: string
	iconTestId?: string
	animate?: boolean
	repoActions: PackageRepoActions | null
	/** Picked install org (`?org=`), kept on tab and catalog links. */
	installOrg?: string | null
}

export function PackageRepoHeader(input: PackageRepoHeaderProps) {
	const install = useContext(PackageInstallContext)
	const follow = useContext(PackageFollowContext)
	const header = install ? (
		<PackageRepoChrome {...input} />
	) : (
		<PackageRepoChromeWithInstall {...input} />
	)
	if (follow || !input.repoActions?.follow) return header
	return (
		<PackageFollowProvider
			username={input.username}
			kodyId={input.kodyId}
			follow={input.repoActions.follow}
		>
			{header}
			<PackageFollowPanel />
		</PackageFollowProvider>
	)
}

function PackageRepoChromeWithInstall(input: PackageRepoHeaderProps) {
	const install = usePackageInstall(input.repoActions?.fork ?? null)
	return (
		<PackageInstallContext.Provider value={install.context}>
			<PackageRepoChrome
				{...input}
				installOrg={input.installOrg ?? install.org}
			/>
			{input.repoActions?.fork?.loggedIn ? renderInstallStrip(install) : null}
		</PackageInstallContext.Provider>
	)
}

function PackageRepoChrome(input: PackageRepoHeaderProps) {
	const actions = renderPackageRepoActions(input.repoActions)
	const backHref = input.viewerIsOwner
		? orgResourcePath(input.username, 'repositories')
		: withInstallOrg(routes.community.href(), input.installOrg)
	const backLabel = input.viewerIsOwner ? 'Repositories' : 'Public packages'
	const profileHref =
		input.ownerProfilePublic === false
			? null
			: routes.profile.href({ username: input.username })
	const rise = (step: string) =>
		input.animate ? ({ '--rise': step } as CSSProperties) : undefined
	const isListed = input.isListed === true
	const hasPackage = input.hasPackage !== false
	const filesHref =
		input.filesHref ??
		getPackageTreeHref({ ...input, ref: input.defaultBranch ?? undefined })
	const nav = renderPackageRepoNav({
		username: input.username,
		kodyId: input.kodyId,
		filesHref,
		installOrg: input.installOrg,
		viewerCanManage: input.viewerCanManage,
		showCredentialTabs: input.viewerIsOwner && hasPackage,
		openMergeRequestCount: input.openMergeRequestCount,
		showCollaboratorsTab: input.viewerCanManageAccess === true && hasPackage,
		showConnectedPeopleTab:
			input.viewerCanSeeConnectedPeople === true && hasPackage,
		active: input.active,
	})

	return (
		<div data-testid="package-repo-chrome" className={chromeClass}>
			<PackageCommands {...input} filesHref={filesHref} />
			<SiteLink
				data-rise={input.animate || undefined}
				href={backHref}
				data-testid="package-repo-back"
				{...css(backLinkCss, rise('0'))}
			>
				← {backLabel}
			</SiteLink>
			<header
				data-rise={input.animate || undefined}
				{...css(headCss, rise('1'))}
			>
				<IdentityIconMark
					name={input.iconName ?? input.kodyId}
					iconUrl={input.iconUrl ?? null}
					size="detail"
					testId={
						input.iconTestId ??
						(isListed
							? 'community-listing-icon-detail'
							: 'package-identity-icon-detail')
					}
				/>
				<h1 className={titleClass}>
					{profileHref ? (
						<SiteLink href={profileHref} className={ownerLinkClass}>
							@{input.username}
						</SiteLink>
					) : (
						<span data-testid="community-detail-owner-private">
							@{input.username}
						</span>
					)}
					<span {...css(slashCss)}>/</span>
					<span data-testid="package-title-name" className={titleNameClass}>
						<span {...css(titleLeafCss)}>{input.kodyId}</span>
						{renderPackageStatusSignifiers({
							isPrivate: input.isPrivate,
							isListed,
							hasPackage,
						})}
					</span>
				</h1>
			</header>
			{input.description ? (
				<p
					data-rise={input.animate || undefined}
					{...css(descriptionCss, rise('2'))}
				>
					{input.description}
				</p>
			) : null}
			{actions ? (
				<div
					data-rise={input.animate || undefined}
					{...css(navRowCss, narrowNavRowCss, rise('3'))}
				>
					{nav}
				</div>
			) : null}
			{actions ? (
				<div
					data-rise={input.animate || undefined}
					role="group"
					aria-label="Repository actions"
					data-testid="package-repo-actions"
					{...css(actionsCss, rise('2'))}
				>
					{actions}
				</div>
			) : null}
			<div
				data-rise={input.animate || undefined}
				{...css(navRowCss, actions ? wideNavRowCss : undefined, rise('3'))}
			>
				{nav}
			</div>
		</div>
	)
}

const backLinkCss = {
	'--grid-area': 'back',
	'--justify-self': 'start',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--min-height': '1.5rem',
	'--gap': spacing.sm,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.primaryText,
	'--text-decoration': 'none',
	'--hover_color': colors.text,
}

/**
 * Title with labeled actions at its end on wide screens. On narrow screens
 * the actions go after the tabs so they do not shift repository navigation.
 */
const [chromeClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--grid-template-areas':
		'"back back" "head actions" "description description" "nav nav"',
	'--column-gap': 'var(--space_lg)',
	'--align-items': 'center',
	'--tablet_grid-template-columns': 'minmax(0, 1fr)',
	'--tablet_grid-template-areas': '"back" "head" "description" "nav" "actions"',
})()

const headCss = {
	'--grid-area': 'head',
	'--margin-top': spacing.lg,
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--min-width': '0',
}

const [titleClass] = css.compose({
	'--margin': 0,
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
	'--font-size': 'clamp(1.5rem, 3.6vw, 2rem)',
	'--font-weight': 760,
	'--letter-spacing': '-0.024em',
	'--line-height': 1.15,
	'--overflow-wrap': 'anywhere',
	'--min-width': '0',
})()

// Keep the leaf name with its status icons. A wrap between them parks the
// verify/fork control on the package mark, where it reads as a badge.
const [titleNameClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--flex-wrap': 'nowrap',
	'--min-width': '0',
	'--max-width': '100%',
})()

const titleLeafCss = { '--min-width': '0', '--overflow-wrap': 'anywhere' }

const slashCss = { '--color': colors.textMuted, '--font-weight': 500 }

const [ownerLinkClass] = css.compose({
	'--color': 'var(--color_text)',
	'--font-weight': 550,
	'--text-decoration': 'none',
	'--hover_color': 'var(--color_primary-text)',
})()

const descriptionCss = {
	'--grid-area': 'description',
	'--margin': `${spacing.sm} 0 0`,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.base,
	'--max-width': '62ch',
}

/**
 * Body under the package tab row. Owns the gap below the tabs and the stack
 * gap between blocks, so tab pages render bare cards and sections.
 */
export function PackageRepoTabPanel(props: { children: ReactNode }) {
	return (
		<div data-package-tab-panel className={packageRepoTabPanelClass}>
			{props.children}
		</div>
	)
}

const [packageRepoTabPanelClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr)',
	'--align-content': 'start',
	'--gap': 'var(--space_lg)',
	'--margin-top': 'var(--space_xl)',
	'--min-width': '0',
	'--{&>*}_margin-block': 0,
	'--mobile_gap': 'var(--space_md)',
	'--mobile_margin-top': 'var(--space_lg)',
})()

const navRowCss = {
	'--grid-area': 'nav',
	'--margin-top': spacing.lg,
	'--min-width': '0',
}

const narrowNavRowCss = { '--display': 'none', '--tablet_display': 'block' }

const wideNavRowCss = { '--tablet_display': 'none' }

const actionsCss = {
	'--grid-area': 'actions',
	'--position': 'relative',
	'--margin-top': spacing.lg,
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
}
