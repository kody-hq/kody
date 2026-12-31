/** @jsxImportSource @emotion/react */
import { useContext, useState, type ReactNode } from 'react'
import { parseSessionInfo } from '#client/session.ts'
import { useAppLauncher } from '../app-launch.ts'
import { MobileAppTabs } from '../components/mobile-app.tsx'
import { PackageRepoHeader } from '../components/package-repo-nav.tsx'
import { PackageSourceLines } from '../components/package-source-lines.tsx'
import { plainHighlightedCode } from '#universal/highlighted-code.ts'
import { WorkspaceAppContext } from '../workspace-layout-context.ts'
import { WorkspaceLayout } from '../components/workspace-layout.tsx'
import {
	AppMenu,
	WorkspaceAppViewer,
} from '../components/workspace-app-viewer.tsx'
import { AllowedPackagesPicker } from '../components/allowed-packages-picker.tsx'
import { ProfilePicker } from '../components/profile-picker.tsx'
import { Alert } from '../components/alert.tsx'
import { Disclosure } from '../components/disclosure.tsx'
import {
	AccountPickerPreview,
	AccountsPicker,
} from '../components/account-picker.tsx'
import { OpenInKodyRow } from '../components/open-in-kody-row.tsx'
import { AccountMenu, PhoneAccountGroups } from '../components/org-switcher.tsx'
import { RestartAccountAdd } from '../components/restart-account-add.tsx'
import { BackLink } from '../components/back-link.tsx'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { renderCommunityEmptyState } from '../components/community-empty-state.tsx'
import {
	NativeAuth,
	NativeAuthPreview,
	NativeAuthUpdateRequired,
} from '../components/native-auth.tsx'
import { Checkbox, Radio, Switch } from '../components/choice-controls.tsx'
import { MacNotificationControls } from '../components/mac-notifications.tsx'
import { DesktopMachineCard } from '../components/desktop-machine-panel.tsx'
import {
	Dialog,
	DialogActions,
	type DialogProps,
} from '../components/dialog.tsx'
import { Combobox, type ComboboxOption } from '../components/combobox.tsx'
import { Field } from '../components/field.tsx'
import { HumanCheckHelp } from '../components/device-sign-in-option.tsx'
import { HandleSuggestion } from '../components/handle-suggestion.tsx'
import { Inline, Section, Stack, Toolbar } from '../components/layout.tsx'
import { PageSection } from '../components/page-section.tsx'
import { MediaPlayer } from '../components/media-player.tsx'
import { YouTubeLightPlayer } from '../components/youtube-light-player.tsx'
import samplePoster from '../../../../e2e/fixtures/files/mark.svg?url&no-inline'
import sampleAudio from '../../../../e2e/fixtures/files/tone.wav?url&no-inline'
import sampleVideo from '../../../../e2e/fixtures/files/launch.webm?url&no-inline'
import {
	Input,
	InputAddon,
	InputGroup,
	Select,
	Textarea,
} from '../components/input.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	Menu,
	MenuCheckboxItem,
	MenuContent,
	MenuGroup,
	MenuItem,
	MenuLinkItem,
	MenuSeparator,
	MenuTrigger,
} from '../components/menu.tsx'
import {
	PackageSecurityAuditReport,
	PublicPackageSecurityAuditSection,
} from '../components/package-security-audit-report.tsx'
import { PublishDiffList } from '../components/publish-diff-list.tsx'
import { SiteHeader } from '../components/site-header.tsx'
import { Table } from '../components/table.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { TextLink, textLinkCss } from '../components/text-link.tsx'
import {
	PackageAppHandoffDialog,
	PackageAppInstallDialog,
} from '../components/package-app-install.tsx'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { ProviderMark } from '../components/provider-icons.tsx'
import { IdentityIconMark } from '../components/identity-icon-mark.tsx'
import { Tooltip } from '../components/tooltip.tsx'
import { ExperimentBadge } from '../components/experiment-badge.tsx'
import {
	WorkspaceUploads,
	type UploadJob,
} from '../components/workspace-uploads.tsx'
import { OrganizationRail } from '../components/organization-rail.tsx'
import {
	WorkspaceSwitcher,
	type WorkspaceSwitcherData,
} from '../components/workspace-switcher.tsx'
import { AccountSectionTabs } from './account-section-tabs.tsx'
import { workspaceStartPath } from '#universal/org-pages.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	gradePackageSecurityAuditCriteria,
	packageSecurityAuditCriterionIds,
	packageSecurityAuditRubricVersion,
	type PackageSecurityAuditDetailView,
} from '#universal/package-security-audit-rubric.ts'
import {
	getAccentCalloutCss,
	getCardCss,
	layoutMaxWidths,
	type ButtonSize,
	type ButtonVariant,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'

const galleryAudit: PackageSecurityAuditDetailView = {
	verdict: 'fix_first',
	publishedCommit: '34f338c19f91c698c3a28edd2992e0ab87dcb4e0',
	rubricVersion: packageSecurityAuditRubricVersion,
	criteria: gradePackageSecurityAuditCriteria(
		packageSecurityAuditCriterionIds.map((id) =>
			id === 'hosts'
				? {
						id,
						grade: 'fail',
						evidence: 'src/sync.ts:42',
						fix: 'Allowlist api.usefathom.com before fetching.',
					}
				: id === 'resource-abuse'
					? { id, grade: 'not_checked', note: 'No job config in this version.' }
					: { id, grade: id === 'prior-diff' ? 'not_applicable' : 'pass' },
		),
	),
	metadata: {
		publishedCommit: '34f338c19f91c698c3a28edd2992e0ab87dcb4e0',
		packageVersion: '1.4.0',
		model: 'claude-opus-4',
		harnessName: 'Cursor',
		harnessVersion: '2.1.0',
		sourceCoverage: 'full_source',
		reviewerActor: 'agent',
		requestSource: 'mcp',
		startedAt: '2026-11-29T20:00:00.000Z',
		recordedAt: '2026-11-29T20:12:00.000Z',
	},
}

const variants: Array<ButtonVariant> = [
	'primary',
	'secondary',
	'ghost',
	'danger',
]
const sizes: Array<ButtonSize> = ['xs', 'sm', 'md', 'lg']

function GalleryPackageAccess({
	mode,
}: {
	mode: 'any' | 'empty' | 'selected'
}) {
	const [selected, setSelected] = useState(
		mode === 'selected' ? ['stripe'] : [],
	)
	return (
		<AllowedPackagesPicker
			id={`gallery-access-${mode}`}
			defaultAccessLabel={
				mode === 'selected' ? 'Use default access' : undefined
			}
			options={[
				{ id: 'stripe', label: 'stripe' },
				{ id: 'alerts', label: 'stripe-alerts' },
			]}
			selected={selected}
			showScopeRadios={mode !== 'empty'}
			onChange={setSelected}
			unknownLabel="Unknown package"
			emptyText="No packages selected yet."
		/>
	)
}

const galleryWorkspace: WorkspaceSwitcherData = {
	currentSlug: 'gallery-member',
	organizations: [
		{
			slug: 'gallery-member',
			displayName: null,
			role: 'owner',
			personal: true,
		},
		{
			slug: 'gallery-team',
			displayName: 'Gallery Team',
			role: 'member',
			personal: false,
		},
		{
			slug: 'example',
			displayName: 'Example',
			role: 'owner',
			personal: false,
			avatarUrl: '/images/kody-app-icon.png',
		},
	],
	inviteCount: 0,
	username: 'gallery-member',
	displayName: 'Gallery Member',
	avatarUrl: null,
}

// Exercise image errors locally without a network request.
const unreadableImage = 'data:image/png;base64,AA=='

// Never resolves, so the gallery shows the loading state.
function galleryPendingQuery(name: string) {
	return {
		queryKey: ['ui-gallery', 'page-section', name] as const,
		queryFn: () => new Promise<null>(() => {}),
	}
}

/**
 * One section per shared component. `pnpm run ui:verify` screenshots, scans,
 * and keyboard-tests each `[data-ui-gallery-section]`, so a new component only
 * needs an entry here (and a heading in docs/contributing/ui-components.md).
 */
const uiGallerySections: ReadonlyArray<{
	id: string
	title: string
	render: () => ReactNode
}> = [
	{
		id: 'community-empty-state',
		title: 'Community search miss',
		render: () =>
			renderCommunityEmptyState({
				query: 'reading list digest',
				installOrg: 'example-team',
				createPromptOrg: 'example-team',
				promptOpen: true,
			}),
	},
	{
		id: 'profile-picker',
		title: 'Profile picker',
		render: () => (
			<Stack gap="md">
				<GalleryRow label="Short list, open">
					<GalleryProfilePicker selected="release" />
				</GalleryRow>
				<GalleryRow label="Long list, open along the selected path">
					<GalleryProfilePicker selected="release" extraRoots={12} />
				</GalleryRow>
			</Stack>
		),
	},
	{
		id: 'allowed-packages',
		title: 'Package access',
		render: () => (
			<Stack gap="md">
				<GalleryRow label="Any package">
					<GalleryPackageAccess mode="any" />
				</GalleryRow>
				<GalleryRow label="Restricted, empty">
					<GalleryPackageAccess mode="empty" />
				</GalleryRow>
				<GalleryRow label="Selected packages">
					<GalleryPackageAccess mode="selected" />
				</GalleryRow>
			</Stack>
		),
	},
	{
		id: 'native-auth',
		title: 'Desktop sign-in',
		render: () => (
			<NativeAuthPreview.Provider
				value={{
					supportsCliLogin: true,
					signIn: () => Promise.resolve(),
					cancel: () => Promise.resolve(),
				}}
			>
				<GalleryRow label="Use CLI login">
					<NativeAuth mode="login">{null}</NativeAuth>
				</GalleryRow>
				<GalleryRow label="Add an account">
					<NativeAuth mode="login" adding>
						{null}
					</NativeAuth>
				</GalleryRow>
				<GalleryRow label="Desktop update required">
					<NativeAuthUpdateRequired />
				</GalleryRow>
			</NativeAuthPreview.Provider>
		),
	},
	{
		id: 'mac-notifications',
		title: 'Mac notifications',
		render: () => (
			<Stack gap="md">
				{(['off', 'sound', 'silent'] as const).map((mode) => (
					<MacNotificationControls
						key={mode}
						settings={{
							enabled: mode !== 'off',
							sound: mode === 'sound',
							pending: false,
							save: async () => {},
						}}
					/>
				))}
			</Stack>
		),
	},
	{
		id: 'desktop-machine',
		title: 'Desktop machine',
		render: () => (
			<Stack gap="md">
				{[
					{
						label: 'Current version',
						version: '2.0.0',
						latestVersion: '2.0.0',
						outdated: false,
					},
					{
						label: 'Outdated version',
						version: '1.0.0',
						latestVersion: '2.0.0',
						outdated: true,
					},
					{
						label: 'Unknown version',
						version: null,
						latestVersion: null,
						outdated: false,
					},
				].map(({ label, version, latestVersion, outdated }) => (
					<GalleryRow key={label} label={label}>
						<DesktopMachineCard
							machine={{
								state: {
									name: 'Local runner',
									platform: 'darwin',
									supported: true,
									signedIn: true,
									busy: false,
									commandsEnabled: false,
									hasSetup: true,
									contextId: 'gallery-runner',
									running: true,
									runner: {
										mode: 'service',
										label: 'CLI service',
										canRestart: true,
									},
									autoUpdate: true,
									needsVerification: false,
									blocked: false,
									onboardingSeen: true,
									cliReady: true,
									error: null,
								},
								commands: async () => {},
								forget: () => {},
								open: () => {},
								toggle: async () => {},
								restart: null,
								autoUpdate: async () => {},
								error: null,
								needsAccountOnboarding: false,
							}}
							serverContext={{
								status: 'online',
								canControlDaemon: true,
								canPause: true,
								client: version
									? { name: 'kody-cli', version, latestVersion, outdated }
									: null,
							}}
							daemon={async () => {}}
						/>
					</GalleryRow>
				))}
			</Stack>
		),
	},
	{
		id: 'human-check-help',
		title: 'Human check help',
		render: () => (
			<Stack gap="md">
				<GalleryRow label="With device sign-in">
					<HumanCheckHelp deviceSignIn hidden={false} />
				</GalleryRow>
				<GalleryRow label="Without device sign-in">
					<HumanCheckHelp deviceSignIn={false} hidden={false} />
				</GalleryRow>
				<GalleryRow label="Hidden with space reserved">
					<HumanCheckHelp deviceSignIn={false} />
				</GalleryRow>
			</Stack>
		),
	},
	{
		id: 'button',
		title: 'Button',
		render: () => (
			<>
				{variants.map((variant) => (
					<GalleryRow key={variant} label={variant}>
						{sizes.map((size) => (
							<Button key={size} type="button" variant={variant} size={size}>
								{`${variant} ${size}`}
							</Button>
						))}
						<Button type="button" variant={variant} disabled>
							Disabled
						</Button>
						<Button
							type="button"
							variant={variant}
							iconOnly
							aria-label={`Add (${variant})`}
						>
							{renderIcon('plus')}
						</Button>
					</GalleryRow>
				))}
				<GalleryRow label="link">
					<Button href="/docs" variant="primary">
						Primary link
					</Button>
					<Button href="/docs" variant="secondary">
						Secondary link
					</Button>
				</GalleryRow>
				<GalleryRow label="pending">
					<Button type="button" pending pendingLabel="Saving…">
						Save
					</Button>
				</GalleryRow>
				<GalleryRow label="pending width held">
					<Button type="button" pendingLabel="Saving…">
						Save
					</Button>
					<Button type="button" pending pendingLabel="Saving…">
						Save
					</Button>
					<Button type="button" pendingLabel="Adding…">
						Add to the organization
					</Button>
					<Button type="button" pending pendingLabel="Adding…">
						Add to the organization
					</Button>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'layout',
		title: 'Stack, Inline, Section, Toolbar',
		render: () => (
			<Stack gap="lg">
				<GalleryRow label="Stack gap md">
					<Stack>
						<p css={{ margin: 0 }}>First sibling</p>
						<p css={{ margin: 0 }}>Second sibling</p>
					</Stack>
				</GalleryRow>
				<GalleryRow label="Inline">
					<Inline>
						<Button type="button">Save</Button>
						<Button type="button" variant="secondary">
							Cancel
						</Button>
					</Inline>
				</GalleryRow>
				<Section
					title="Visitors"
					description="A titled block inside a panel."
					actions={
						<Button type="button" size="sm" variant="secondary">
							Export
						</Button>
					}
				>
					<Toolbar
						search={
							<Field label="Search visitors">
								<Input type="search" placeholder="Search usernames" />
							</Field>
						}
						controls={
							<>
								<Button type="button" aria-pressed>
									Sort by credits
								</Button>
								<Button type="button" variant="secondary" aria-pressed={false}>
									Sort by username
								</Button>
							</>
						}
						count="Showing 2 of 2 visitors"
					/>
				</Section>
			</Stack>
		),
	},
	{
		id: 'field',
		title: 'Field, Input, Textarea, Select',
		render: () => (
			<div css={fieldGridCss}>
				<Field label="Default">
					<Input name="gallery-default" placeholder="Placeholder" />
				</Field>
				<Field
					label="With description"
					description="Help text, announced with the control."
				>
					<Input name="gallery-description" defaultValue="Some value" />
				</Field>
				<Field label="Invalid" error="Enter a valid email address.">
					<Input
						name="gallery-error"
						type="email"
						defaultValue="not an email"
					/>
				</Field>
				<Field label="Disabled">
					<Input name="gallery-disabled" defaultValue="Read only" disabled />
				</Field>
				<Field label="Small">
					<Input name="gallery-small" size="sm" placeholder="size=sm" />
				</Field>
				<Field label="Canvas background">
					<Input
						name="gallery-canvas"
						background="canvas"
						placeholder="background=canvas"
					/>
				</Field>
				<Field label="Textarea" description="Grows with rows.">
					<Textarea
						name="gallery-textarea"
						rows={3}
						defaultValue="Multi-line text"
					/>
				</Field>
				<Field label="Select">
					<Select name="gallery-select" defaultValue="team">
						<option value="free">Free</option>
						<option value="team">Team</option>
					</Select>
				</Field>
			</div>
		),
	},
	{
		id: 'input-group',
		title: 'InputGroup, InputAddon',
		render: () => (
			<div css={fieldGridCss}>
				<Field label="Handle">
					<InputGroup>
						<InputAddon aria-hidden="true">kody.codes/@</InputAddon>
						<Input name="gallery-group-default" defaultValue="acme-labs" />
					</InputGroup>
				</Field>
				<Field label="Handle with error" error="Use 3 to 32 characters.">
					<InputGroup>
						<InputAddon aria-hidden="true">kody.codes/@</InputAddon>
						<Input name="gallery-group-error" defaultValue="a" />
					</InputGroup>
				</Field>
				<Field label="Locked repository">
					<InputGroup>
						<InputAddon aria-hidden="true">@jane/</InputAddon>
						<Input
							name="gallery-group-disabled"
							defaultValue="notes"
							disabled
						/>
					</InputGroup>
				</Field>
				<Field label="Small, canvas background">
					<InputGroup size="sm" background="canvas">
						<InputAddon aria-hidden="true">@jane/</InputAddon>
						<Input name="gallery-group-small" placeholder="my-project" />
					</InputGroup>
				</Field>
			</div>
		),
	},
	{
		id: 'choice',
		title: 'Checkbox, Radio, Switch',
		render: () => <ChoiceControlsDemo />,
	},
	{
		id: 'combobox',
		title: 'Combobox',
		render: () => <ComboboxDemo />,
	},
	{
		id: 'dialog',
		title: 'Dialog',
		render: () => (
			<GalleryRow label="open">
				<DialogDemo
					trigger="Rename file"
					title="Rename file"
					description="Names must be unique in this folder."
				>
					<Field label="Name">
						<Input name="gallery-dialog-name" defaultValue="notes.md" />
					</Field>
				</DialogDemo>
				<DialogDemo
					trigger="Quick look"
					aria-label="Quick look"
					dismissOnOutsideClick
				>
					<p css={{ margin: 0 }}>Click outside or press Escape to close.</p>
				</DialogDemo>
				<DialogDemo
					trigger="Delete file"
					role="alertdialog"
					title="Delete notes.md?"
					description="This can't be undone."
					confirm="Delete"
				/>
				<DialogDemo
					trigger="Side panel"
					placement="side"
					size="md"
					title="Details"
				>
					<p css={{ margin: 0 }}>Slides in from the inline end.</p>
				</DialogDemo>
			</GalleryRow>
		),
	},
	{
		id: 'install-app',
		title: 'Install package app',
		render: () => <InstallAppDemo />,
	},
	{
		id: 'restart-account-add',
		title: 'Resume adding an account',
		render: () => (
			<Stack gap="md">
				<GalleryRow label="Sign-in expired">
					<RestartAccountAdd visible disabled={false} onClick={() => {}} />
				</GalleryRow>
				<GalleryRow label="Account created, restored or claimed">
					<RestartAccountAdd
						visible
						completed
						disabled={false}
						onClick={() => {}}
					/>
				</GalleryRow>
				<GalleryRow label="Sign-in pending">
					<RestartAccountAdd visible completed disabled onClick={() => {}} />
				</GalleryRow>
			</Stack>
		),
	},
	{
		id: 'account-switcher',
		title: 'Account menu and picker',
		render: () => (
			<AccountPickerPreview
				value={[
					{
						index: -1,
						targetId: 'current',
						name: 'Gallery Member',
						username: 'gallery-member',
						avatarUrl: null,
						status: 'current',
					},
					{
						index: 0,
						targetId: 'ready',
						name: 'Second Account',
						username: 'gallery-second',
						avatarUrl: null,
						status: 'ready',
					},
					{
						index: 1,
						targetId: 'expired',
						name: 'Expired Account',
						username: 'gallery-expired',
						avatarUrl: null,
						status: 'sign-in-again',
					},
				]}
			>
				<GalleryRow label="avatar menu">
					<AccountMenu
						username="gallery-member"
						displayName="Gallery Member"
						avatarUrl={null}
					/>
				</GalleryRow>
				<GalleryRow label="Mac browser">
					<OpenInKodyRow preview />
				</GalleryRow>
				<GalleryRow label="mobile menu">
					<PhoneAccountGroups
						session={{
							organizations: [],
							inviteCount: 0,
							username: 'gallery-member',
						}}
						currentPathname="/dev/ui"
					/>
				</GalleryRow>
				<GalleryRow label="picker">
					<AccountsPicker expectedActor={null} onBack={() => {}} />
				</GalleryRow>
			</AccountPickerPreview>
		),
	},
	{
		id: 'site-header',
		title: 'Site header',
		render: () => (
			<SiteHeader
				loggedIn={false}
				organizationSession={null}
				displayName=""
				username=""
				avatarUrl={null}
				showAdminLink={false}
				showDemoIndicator={false}
				loginHref="/login"
				currentPathname="/dev/ui"
			/>
		),
	},
	{
		id: 'mobile-app-tabs',
		title: 'Phone navigation',
		render: () => (
			<>
				{(['member', null] as const).map((role) => (
					<GalleryRow
						key={role ?? 'collaborator'}
						label={role ? 'Member' : 'Collaborator'}
					>
						<div
							css={{
								width: 'min(100%, 390px)',
								'--app-tabs-height': '3.5rem',
								'& [data-app-tabs]': { display: 'grid', position: 'static' },
							}}
						>
							<MobileAppTabs
								preview
								session={parseSessionInfo({
									ok: true,
									session: {
										email: 'member@example.com',
										username: 'gallery-member',
										organizations: [{ slug: 'gallery-team', role }],
									},
								})!}
								person={null}
								pathname={
									role ? '/@gallery-team/-/apps' : '/@gallery-team/-/files'
								}
							/>
						</div>
					</GalleryRow>
				))}
			</>
		),
	},
	{
		id: 'workspace-layout',
		title: 'Workspace layout',
		render: () => <GalleryWorkspaceLayout />,
	},
	{
		id: 'workspace-apps',
		title: 'Workspace apps',
		render: () => <GalleryWorkspaceApps />,
	},
	{
		id: 'package-app-links',
		title: 'Package app links',
		render: () => <GalleryPackageAppLinks />,
	},
	{
		id: 'package-source-lines',
		title: 'Source line links',
		render: () => (
			<>
				<GalleryRow label="Plain text">
					<PackageSourceLines
						line={2}
						highlighted={plainHighlightedCode(
							'dist/\ncoverage/\nnode_modules/',
						)}
					/>
				</GalleryRow>
				<GalleryRow label="TypeScript">
					<PackageSourceLines
						wrapLines
						line={3}
						highlighted={{
							lang: 'typescript',
							plain: false,
							code: 'export function total(items: number[]) {\n  const sum = items.reduce((a, b) => a + b, 0)\n  return sum\n}',
							lines: [
								[
									{
										content: 'export function ',
										style: {
											color: colors.primaryText,
											'--highlight-dark': colors.primaryText,
										},
									},
									{ content: 'total(items: number[]) {' },
								],
								[{ content: '  const sum = items.reduce((a, b) => a + b, 0)' }],
								[
									{
										content: '  return ',
										style: {
											color: colors.primaryText,
											'--highlight-dark': colors.primaryText,
										},
									},
									{ content: 'sum' },
								],
								[{ content: '}' }],
							],
						}}
					/>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'workspace-switcher',
		title: 'Workspace switcher',
		render: () => (
			<>
				<GalleryRow label="mobile drawer">
					<details open>
						<summary>Workspace navigation</summary>
						<WorkspaceSwitcher {...galleryWorkspace} placement="drawer" />
					</details>
				</GalleryRow>
				<GalleryRow label="tile strip">
					<div css={{ '& > nav': { height: 'auto' } }}>
						<OrganizationRail
							homeHref={workspaceStartPath(galleryWorkspace.username)}
							data={{ ...galleryWorkspace, currentSlug: 'gallery-team' }}
						/>
					</div>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'menu',
		title: 'Menu',
		render: () => (
			<GalleryRow label="actions">
				<MenuDemo />
			</GalleryRow>
		),
	},
	{
		id: 'provider-mark',
		title: 'Provider mark',
		render: () => (
			<Stack gap="md">
				<GalleryRow label="Uploaded logo">
					<ProviderMark
						providerKey="kody"
						label="Kody"
						logoPath="/images/kody-app-icon.png"
					/>
				</GalleryRow>
				<GalleryRow label="Catalog fallback">
					<ProviderMark
						providerKey="sample"
						label="Sample"
						logoPath={unreadableImage}
						catalogLogoPath={samplePoster}
					/>
				</GalleryRow>
				<GalleryRow label="Brand fallback">
					<ProviderMark
						providerKey="github"
						label="GitHub"
						autoLogoPath={unreadableImage}
						brandFallback
					/>
				</GalleryRow>
				<GalleryRow label="Letter fallback">
					<ProviderMark
						providerKey="sample"
						label="Sample"
						logoPath={unreadableImage}
						brandFallback
					/>
				</GalleryRow>
			</Stack>
		),
	},
	{
		id: 'identity-icon-mark',
		title: 'Identity icon',
		render: () => (
			<GalleryRow label="sidebar">
				<IdentityIconMark
					name="Kody"
					size="rail"
					iconUrl="/images/kody-app-icon.png"
				/>
				<IdentityIconMark name="@gallery/recipes" size="rail" iconUrl={null} />
			</GalleryRow>
		),
	},
	{
		id: 'tooltip',
		title: 'Tooltip',
		render: () => (
			<GalleryRow label="hover or focus">
				<Button
					type="button"
					variant="secondary"
					aria-describedby="gallery-tooltip-top"
				>
					Above
					<Tooltip id="gallery-tooltip-top">Shows on hover and focus.</Tooltip>
				</Button>
				<Button
					type="button"
					variant="ghost"
					iconOnly
					aria-label="Help"
					aria-describedby="gallery-tooltip-bottom"
				>
					{renderIcon('information')}
					<Tooltip id="gallery-tooltip-bottom" side="bottom" align="start">
						Escape hides it until focus leaves.
					</Tooltip>
				</Button>
			</GalleryRow>
		),
	},
	{
		id: 'control-tooltip',
		title: 'Control tooltip',
		render: () => (
			<GalleryRow label="hover or focus">
				<ControlTooltip
					trigger={
						<Button type="button" variant="secondary">
							Editor control
						</Button>
					}
				>
					This hint can extend outside a scrolling panel.
				</ControlTooltip>
			</GalleryRow>
		),
	},
	{
		id: 'icon',
		title: 'Icon',
		render: () => (
			<GalleryRow label="client presence">
				{renderIcon('agent-grok-bot', { title: 'Grok Bot' })}
				{renderIcon('robot', { title: 'Unknown agent' })}
				{renderIcon('terminal', { title: 'Kody CLI' })}
			</GalleryRow>
		),
	},
	{
		id: 'experiment-badge',
		title: 'Experiment badge',
		render: () => (
			<>
				<GalleryRow label="after a link label">
					<a href="#experiment-badge" css={{ color: colors.text }}>
						Files <ExperimentBadge id="gallery-experiment-badge" />
					</a>
				</GalleryRow>
				<GalleryRow label="superscript">
					<a href="#experiment-badge" css={{ color: colors.text }}>
						Execution contexts
						<ExperimentBadge
							id="gallery-experiment-badge-superscript"
							superscript
						/>
					</a>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'tabs',
		title: 'Tabs',
		render: () => (
			<>
				<GalleryRow label="segmented">
					<Tabs defaultActiveTab="html">
						<TabList aria-label="Email body">
							<Tab name="html">HTML</Tab>
							<Tab name="text">Text</Tab>
							<Tab name="source" disabled>
								Source
							</Tab>
						</TabList>
						<TabPanel name="html">Rendered HTML body.</TabPanel>
						<TabPanel name="text">Plain text body.</TabPanel>
						<TabPanel name="source">Raw source.</TabPanel>
					</Tabs>
				</GalleryRow>
				<GalleryRow label="underline">
					<Tabs variant="underline" defaultActiveTab="sharing">
						<TabList aria-label="File settings">
							<Tab name="sharing">Sharing</Tab>
							<Tab name="details">Details</Tab>
						</TabList>
						<TabPanel name="sharing" css={{ paddingBlock: spacing.sm }}>
							People and teams with access.
						</TabPanel>
						<TabPanel name="details" css={{ paddingBlock: spacing.sm }}>
							Type, modified date, and location.
						</TabPanel>
					</Tabs>
				</GalleryRow>
				<GalleryRow label="link row, overflowing">
					<div css={{ width: '15rem', maxWidth: '100%' }}>
						<AccountSectionTabs
							label="Gallery"
							tabs={[
								{ label: 'Overview', href: '#overview', active: false },
								{ label: 'Members', href: '#members', active: false },
								{ label: 'Teams', href: '#teams', active: false },
								{ label: 'Grants', href: '#grants', active: true },
							]}
						/>
					</div>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'badge',
		title: 'Badge',
		render: () => (
			<GalleryRow label="tones">
				{badgeTones.map((tone) => (
					<Badge key={tone} tone={tone}>
						{tone}
					</Badge>
				))}
			</GalleryRow>
		),
	},
	{
		id: 'publish-diff-list',
		title: 'Publish diff list',
		render: () => (
			<PublishDiffList
				files={[
					{
						path: 'src/review\u202E.ts',
						status: 'added',
						patch: '+ export {}',
					},
					{ path: 'src/review\\u202E.ts', status: 'modified', patch: null },
				]}
				omittedCount={1}
			/>
		),
	},
	{
		id: 'security-audit',
		title: 'Security audit report',
		render: () => (
			<>
				<GalleryRow label="approval page">
					<div css={{ width: '100%' }}>
						<PackageSecurityAuditReport audit={galleryAudit} detail />
					</div>
				</GalleryRow>
				<GalleryRow label="public package page">
					<div css={{ width: '100%' }}>
						<PublicPackageSecurityAuditSection audit={galleryAudit} />
					</div>
				</GalleryRow>
				<GalleryRow label="before the rubric">
					<div css={{ width: '100%' }}>
						<PackageSecurityAuditReport
							audit={{ ...galleryAudit, rubricVersion: null, criteria: null }}
						/>
					</div>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'alert',
		title: 'Alert',
		render: () => (
			<>
				<GalleryRow label="info">
					<Alert role="status">Check your email for a sign-in link.</Alert>
				</GalleryRow>
				<GalleryRow label="warning">
					<Alert tone="warning" role="status">
						Conversation paused. You can still read the history.
					</Alert>
				</GalleryRow>
				<GalleryRow label="error">
					<Alert tone="error" role="alert">
						That code expired. Request a new one.
					</Alert>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'page-section',
		title: 'PageSection',
		render: () => (
			<>
				<GalleryRow label="loading, space reserved">
					<Stack gap="sm">
						<p css={{ margin: 0 }}>Content above</p>
						<PageSection
							query={galleryPendingQuery('reserved')}
							label="Reserved gallery section"
							minBlockSize="4rem"
							placeholder={<Alert role="status">Loading section…</Alert>}
						>
							{() => null}
						</PageSection>
						<p css={{ margin: 0 }}>Content below keeps its place</p>
					</Stack>
				</GalleryRow>
				<GalleryRow label="loading, no space reserved">
					<div>
						<p css={{ margin: 0 }}>Content above</p>
						<PageSection
							query={galleryPendingQuery('unreserved')}
							label="Unreserved gallery section"
							minBlockSize="4rem"
							placeholder={null}
							reserveSpace={false}
						>
							{() => null}
						</PageSection>
						<p css={{ margin: 0 }}>Content below sits directly under it</p>
					</div>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'disclosure',
		title: 'Disclosure',
		render: () => (
			<>
				<GalleryRow label="primary, closed">
					<Disclosure summary="Release an older address">
						<p>Hidden until opened.</p>
					</Disclosure>
				</GalleryRow>
				<GalleryRow label="primary, open">
					<Disclosure summary="Change password" open>
						<Field label="New password">
							<Input type="password" />
						</Field>
					</Disclosure>
				</GalleryRow>
				<GalleryRow label="muted">
					<Disclosure summary="How referrals work" tone="muted" open>
						<p css={{ margin: 0 }}>
							You both get a month of Pro after the first paid invoice.
						</p>
					</Disclosure>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'tone-outline',
		title: 'Tone outline',
		render: () => (
			<>
				<GalleryRow label="tones">
					{outlineTones.map((tone) => (
						<div key={tone} css={getCardCss({ outlineTone: tone })}>
							{tone}
						</div>
					))}
				</GalleryRow>
				<GalleryRow label="callout">
					<div css={getAccentCalloutCss()}>
						Kody saves every change below at once.
					</div>
				</GalleryRow>
			</>
		),
	},
	{
		id: 'text-link',
		title: 'TextLink',
		render: () => (
			<GalleryRow label="tones">
				<TextLink href="/docs">Read the docs</TextLink>
				<TextLink tone="muted" href="/privacy">
					Privacy
				</TextLink>
				<p>
					Read the{' '}
					<TextLink tone="prose" href="/terms" reloadDocument>
						terms
					</TextLink>{' '}
					first.
				</p>
				<strong>
					<TextLink tone="inherit" href="/blog">
						Heading link
					</TextLink>
				</strong>
			</GalleryRow>
		),
	},
	{
		id: 'back-link',
		title: 'BackLink',
		render: () => (
			<GalleryRow label="parent">
				<BackLink href="/account/agents">Back to agents</BackLink>
			</GalleryRow>
		),
	},
	{
		id: 'handle-suggestion',
		title: 'HandleSuggestion',
		render: () => <GalleryHandleSuggestion />,
	},
	{
		id: 'media-player',
		title: 'Audio and video player',
		render: () => (
			<Stack>
				<GalleryRow label="Video">
					<GalleryVideo />
				</GalleryRow>
				<GalleryRow label="Audio">
					<MediaPlayer audio src={sampleAudio} name="Test tone" />
				</GalleryRow>
				<GalleryRow label="Live">
					<MediaPlayer live audio src={sampleAudio} name="Live audio sample" />
				</GalleryRow>
				<GalleryRow label="Primary">
					<MediaPlayer primary audio src={sampleAudio} name="Audio review" />
				</GalleryRow>
			</Stack>
		),
	},
	{
		id: 'youtube-light-player',
		title: 'YouTube preview',
		render: () => (
			<Stack>
				{[samplePoster, null].map((poster) => (
					<GalleryRow
						key={poster ?? 'empty'}
						label={poster ? 'With poster' : 'No poster'}
					>
						<div
							css={{
								width: 'min(16rem, 100%)',
								aspectRatio: '16 / 9',
								overflow: 'hidden',
							}}
						>
							<YouTubeLightPlayer
								videoId="QA0xYMAMjEg"
								title={poster ? 'Launch' : 'Video without poster'}
								poster={poster}
							/>
						</div>
					</GalleryRow>
				))}
			</Stack>
		),
	},
	{
		id: 'workspace-uploads',
		title: 'Workspace uploads',
		render: () => (
			<WorkspaceUploads
				previewJobs={(['uploading', 'complete', 'failed'] as const).map(
					(status): UploadJob => ({
						id: status,
						writeId: status,
						actorKey: null,
						org: 'example',
						destination: 'Workspace',
						embed: false,
						name: `${status}.txt`,
						size: 1024,
						status,
						progress:
							status === 'uploading' ? 0.45 : status === 'complete' ? 1 : 0,
						error: status === 'failed' ? 'Connection lost' : undefined,
					}),
				)}
			/>
		),
	},
	{
		id: 'table',
		title: 'Table',
		render: () => (
			<Table>
				<caption>DNS records</caption>
				<thead>
					<tr>
						<th scope="col">Type</th>
						<th scope="col">Name</th>
						<th scope="col">Status</th>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td>CNAME</td>
						<td>docs</td>
						<td>
							<Badge tone="accent">Active</Badge>
						</td>
					</tr>
					<tr>
						<td>TXT</td>
						<td>_kody-verify</td>
						<td>
							<Badge tone="warning">Pending</Badge>
						</td>
					</tr>
				</tbody>
			</Table>
		),
	},
]

const badgeTones = ['neutral', 'accent', 'warning', 'danger'] as const
const outlineTones = ['neutral', 'accent', 'warning', 'danger'] as const

function MenuDemo() {
	const [wrap, setWrap] = useState(true)
	const [last, setLast] = useState('Nothing chosen yet.')
	return (
		<>
			<Menu>
				<MenuTrigger render={<Button type="button" variant="secondary" />}>
					File actions
				</MenuTrigger>
				<MenuContent aria-label="File actions">
					<MenuGroup label="Edit">
						<MenuItem onClick={() => setLast('Renamed.')}>Rename</MenuItem>
						<MenuItem onClick={() => setLast('Duplicated.')}>
							Duplicate
						</MenuItem>
						<MenuItem disabled>Move (no other folders)</MenuItem>
					</MenuGroup>
					<MenuSeparator />
					<MenuCheckboxItem checked={wrap} onCheckedChange={setWrap}>
						Wrap lines
					</MenuCheckboxItem>
					<MenuLinkItem href="/docs">Open docs</MenuLinkItem>
					<MenuSeparator />
					<MenuItem tone="danger" onClick={() => setLast('Deleted.')}>
						Delete
					</MenuItem>
				</MenuContent>
			</Menu>
			<span role="status" css={{ color: colors.textMuted }}>
				{last}
			</span>
		</>
	)
}

const galleryInstallApps = {
	install: () => new Promise<void>((resolve) => setTimeout(resolve, 600)),
}

const galleryInstallTarget = {
	owner: 'kody',
	packageName: 'weather',
	name: 'Weather',
	appOrigin: 'https://weather--kody.kody.run',
	iconUrl: null,
}

function InstallAppDemo() {
	const [open, setOpen] = useState(false)
	const [handoff, setHandoff] = useState(false)
	return (
		<>
			<GalleryRow label="browser handoff">
				<Button
					type="button"
					variant="secondary"
					onClick={() => setHandoff(true)}
				>
					Install Weather from a browser
				</Button>
				{handoff ? (
					<PackageAppHandoffDialog
						install={galleryInstallTarget}
						onClose={() => setHandoff(false)}
					/>
				) : null}
			</GalleryRow>
			<GalleryRow label="dialog">
				<Button type="button" variant="secondary" onClick={() => setOpen(true)}>
					Install Weather
				</Button>
				{open ? (
					<PackageAppInstallDialog
						apps={galleryInstallApps}
						install={galleryInstallTarget}
						openHref="/@kody/packages/weather/open"
						onClose={() => setOpen(false)}
					/>
				) : null}
			</GalleryRow>
		</>
	)
}

type DialogDemoProps = Omit<DialogProps, 'open' | 'onClose' | 'children'> & {
	trigger: string
	confirm?: string
	children?: ReactNode
}

function DialogDemo({ trigger, confirm, children, ...props }: DialogDemoProps) {
	const [open, setOpen] = useState(false)
	const close = () => setOpen(false)
	return (
		<>
			<Button type="button" variant="secondary" onClick={() => setOpen(true)}>
				{trigger}
			</Button>
			<Dialog {...(props as DialogProps)} open={open} onClose={close}>
				{children}
				<DialogActions>
					<Button type="button" variant="secondary" onClick={close}>
						Cancel
					</Button>
					<Button
						type="button"
						variant={props.role === 'alertdialog' ? 'danger' : 'primary'}
						onClick={close}
					>
						{confirm ?? 'Save'}
					</Button>
				</DialogActions>
			</Dialog>
		</>
	)
}

const comboboxPeople: Array<ComboboxOption> = [
	{ id: 'jane', label: 'Jane', keywords: ['jane@acme.example'] },
	{ id: 'sam', label: 'Sam', keywords: ['sam@acme.example'] },
	{ id: 'platform', label: 'Platform team' },
]

function ComboboxDemo() {
	const [value, setValue] = useState('')
	const [typed, setTyped] = useState('')
	const invite = typed.includes('@')
		? [{ id: `invite:${typed}`, label: `Invite ${typed}` }]
		: []
	return (
		<GalleryRow label="searchable">
			<div css={{ minWidth: '18rem' }}>
				<Combobox
					id="gallery-combobox"
					label="Add people"
					placeholder="Name, team, or email"
					value={value}
					options={[...comboboxPeople, ...invite]}
					onChange={setValue}
					onInputValueChange={(next, reason) => {
						if (reason === 'input-change') setTyped(next)
					}}
				/>
			</div>
		</GalleryRow>
	)
}

function ChoiceControlsDemo() {
	const [items, setItems] = useState([true, false])
	const [enabled, setEnabled] = useState(true)
	const all = items.every(Boolean)
		? true
		: items.some(Boolean)
			? 'mixed'
			: false
	return (
		<>
			<GalleryRow label="checkbox">
				<label css={choiceLabelCss}>
					<Checkbox
						checked={all}
						onChange={() => setItems(items.map(() => all !== true))}
					/>
					Select all
				</label>
				{items.map((checked, index) => (
					<label key={index} css={choiceLabelCss}>
						<Checkbox
							checked={checked}
							onChange={(event) =>
								setItems(
									items.map((value, i) =>
										i === index ? event.target.checked : value,
									),
								)
							}
						/>
						{`Item ${index + 1}`}
					</label>
				))}
				<label css={choiceLabelCss}>
					<Checkbox disabled />
					Disabled
				</label>
			</GalleryRow>
			<GalleryRow label="radio">
				<fieldset css={fieldsetCss}>
					<legend css={visuallyHiddenCss}>Plan</legend>
					{['Free', 'Team', 'Enterprise'].map((plan) => (
						<label key={plan} css={choiceLabelCss}>
							<Radio
								name="gallery-plan"
								value={plan}
								defaultChecked={plan === 'Team'}
								disabled={plan === 'Enterprise'}
							/>
							{plan}
						</label>
					))}
				</fieldset>
			</GalleryRow>
			<GalleryRow label="switch">
				<label css={choiceLabelCss}>
					<Switch checked={enabled} onCheckedChange={setEnabled} />
					Email notifications
				</label>
				<Switch
					aria-label="Disabled off"
					checked={false}
					onCheckedChange={() => {}}
					disabled
				/>
				<Switch
					aria-label="Disabled on"
					checked
					onCheckedChange={() => {}}
					disabled
				/>
				<Switch
					aria-label="Some on"
					checked="mixed"
					onCheckedChange={() => {}}
				/>
			</GalleryRow>
		</>
	)
}

export function UiGalleryPage() {
	return (
		<main css={pageCss}>
			<header css={{ display: 'grid', gap: spacing.xs }}>
				<h1 css={{ margin: 0, fontFamily: typography.fontFamilyDisplay }}>
					UI gallery
				</h1>
				<p css={{ margin: 0, color: colors.textMuted }}>
					Every shared component in every variant, size, and state. Dev and
					preview only. The color scheme follows your system setting;{' '}
					<code>npm run ui:verify</code> renders both.
				</p>
			</header>
			<nav aria-label="Components">
				<ul css={tocCss}>
					{uiGallerySections.map((section) => (
						<li key={section.id}>
							<a href={`#${section.id}`} css={textLinkCss()}>
								{section.title}
							</a>
						</li>
					))}
				</ul>
			</nav>
			{uiGallerySections.map((section) => (
				<section
					key={section.id}
					id={section.id}
					data-ui-gallery-section={section.id}
					aria-labelledby={`${section.id}-title`}
					css={sectionCss}
				>
					<h2 id={`${section.id}-title`} css={{ margin: 0 }}>
						{section.title}
					</h2>
					{section.render()}
				</section>
			))}
		</main>
	)
}

function GalleryPackageAppLinks() {
	const launcher = useAppLauncher('gallery-team')
	return (
		<>
			{[launcher.slug, 'gallery-community'].map((username) => {
				const workspace = username === launcher.slug
				return (
					<WorkspaceAppContext.Provider
						key={username}
						value={workspace ? launcher : null}
					>
						<PackageRepoHeader
							username={username}
							kodyId="notes"
							active="repo"
							isPrivate={workspace}
							isListed={!workspace}
							viewerIsOwner={workspace}
							viewerCanManage={workspace}
							repoActions={{
								fork: null,
								publishHref: null,
								packageAppHref: '/@' + username + '/packages/notes/open',
							}}
						/>
					</WorkspaceAppContext.Provider>
				)
			})}
		</>
	)
}

function GalleryWorkspaceLayout() {
	const [open, setOpen] = useState(true)
	return (
		<div
			data-app-interface
			css={{
				minWidth: 0,
				overflow: 'clip',
				'& [data-workspace-layout]': { minHeight: 0 },
				'& [data-workspace-layout] > nav, & [data-workspace-files-content]': {
					height: '26rem',
				},
				'@media (min-width: 601px)': {
					'& [data-workspace-layout] > aside': { height: '26rem' },
				},
			}}
		>
			<WorkspaceLayout
				as="div"
				session={parseSessionInfo({
					ok: true,
					session: {
						email: 'member@example.com',
						username: galleryWorkspace.username,
						organizations: galleryWorkspace.organizations.slice(0, 2),
					},
				})!}
				navigation={{
					rail: 'workspace',
					item: 'apps',
					orgSlug: 'gallery-team',
				}}
				pathname="/@gallery-team/-/apps"
				panel={open ? 'app' : 'page'}
			>
				{open ? (
					<GalleryWorkspacePanel close={() => setOpen(false)} />
				) : (
					<Button onClick={() => setOpen(true)}>Open Notes</Button>
				)}
			</WorkspaceLayout>
		</div>
	)
}

function GalleryWorkspacePanel({ close }: { close: () => void }) {
	const launcher = useContext(WorkspaceAppContext)
	if (!launcher) return null
	return (
		<WorkspaceAppViewer
			launcher={launcher}
			apps={[]}
			selected="notes"
			close={close}
		/>
	)
}

function GalleryWorkspaceApps() {
	const launcher = useAppLauncher('gallery-team')
	const [removed, setRemoved] = useState(true)
	return (
		<>
			<GalleryRow label="Notes">
				<AppMenu
					launcher={launcher}
					app={{
						name: 'Notes',
						kodyId: 'notes',
						iconUrl: null,
						appHref: '/@gallery-team/packages/notes/open',
					}}
				/>
			</GalleryRow>
			<div css={{ '& > section': { height: '9rem' } }}>
				{removed ? (
					<WorkspaceAppViewer
						apps={[]}
						selected="removed"
						launcher={launcher}
						close={() => setRemoved(false)}
					/>
				) : (
					<Button onClick={() => setRemoved(true)}>Show unavailable app</Button>
				)}
			</div>
		</>
	)
}

const galleryProfiles = [
	{ id: 'automation', name: 'Automation', parentProfileId: null },
	{ id: 'ci', name: 'CI', parentProfileId: 'automation' },
	{ id: 'release', name: 'Release', parentProfileId: 'ci' },
	{ id: 'support', name: 'Support', parentProfileId: null },
	{ id: 'triage', name: 'Triage', parentProfileId: 'support' },
]

function GalleryProfilePicker(props: {
	selected: string
	extraRoots?: number
}) {
	const [value, setValue] = useState(props.selected)
	return (
		<ProfilePicker
			label="Connect as"
			profiles={[
				...galleryProfiles,
				...Array.from({ length: props.extraRoots ?? 0 }, (_, index) => ({
					id: `team-${index + 1}`,
					name: `Team ${index + 1}`,
					parentProfileId: null,
				})),
			]}
			value={value}
			onChange={setValue}
		/>
	)
}

function GalleryVideo() {
	const [expanded, setExpanded] = useState(false)
	return (
		<>
			<MediaPlayer
				src={sampleVideo}
				name="Launch"
				onExpand={(video) => {
					video.pause()
					setExpanded(true)
				}}
			/>
			{expanded && (
				<Dialog
					open
					size="lg"
					title="Launch"
					onClose={() => setExpanded(false)}
				>
					<MediaPlayer primary src={sampleVideo} name="Launch" />
					<DialogActions>
						<Button onClick={() => setExpanded(false)}>Close</Button>
					</DialogActions>
				</Dialog>
			)}
		</>
	)
}

function GalleryRow(props: { label: string; children: ReactNode }) {
	return (
		<div css={rowCss}>
			<span css={rowLabelCss}>{props.label}</span>
			<div css={rowItemsCss}>{props.children}</div>
		</div>
	)
}

const pageCss = {
	display: 'grid',
	gap: spacing.xl,
	maxWidth: layoutMaxWidths.extended,
	margin: '0 auto',
	padding: `${spacing.xl} 0`,
}

const fieldGridCss = {
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fill, minmax(16rem, 1fr))',
	gap: spacing.lg,
}

const choiceLabelCss = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.sm,
}

const fieldsetCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	gap: spacing.md,
	margin: 0,
	padding: 0,
	border: 'none',
}

const tocCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	gap: spacing.md,
	margin: 0,
	padding: 0,
	listStyle: 'none',
}

const sectionCss = {
	display: 'grid',
	gap: spacing.md,
	padding: spacing.lg,
	border: `1px solid ${colors.border}`,
	borderRadius: '16px',
	backgroundColor: colors.surface,
}

const rowCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(6rem, max-content) 1fr',
	alignItems: 'center',
	gap: spacing.md,
	'@media (max-width: 640px)': { gridTemplateColumns: '1fr' },
}

const rowLabelCss = {
	fontSize: '0.85rem',
	fontFamily: typography.fontFamilyMono,
	color: colors.textMuted,
}

const rowItemsCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
}

function GalleryHandleSuggestion() {
	const [applied, setApplied] = useState<string | null>(null)
	return (
		<>
			<GalleryRow label="default">
				<p>
					Username can only use a-z letters, numbers, and hyphens.
					<HandleSuggestion suggestion="jane-doe" onApply={setApplied} />
				</p>
			</GalleryRow>
			<GalleryRow label="disabled">
				<p>
					Username can only use a-z letters, numbers, and hyphens.
					<HandleSuggestion
						suggestion="jane-doe-2"
						onApply={setApplied}
						disabled
					/>
				</p>
			</GalleryRow>
			<p>{applied ? `Applied ${applied}.` : 'Nothing applied yet.'}</p>
		</>
	)
}
