import { css, type TokenamiProperties } from '@tokenami/css'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { PackageCustomDomainsSection } from '../components/custom-domain-status.tsx'
import {
	setPackageVisibility,
	setPackageInternetVisible,
	setPackageCodemodsOptOut,
	setPackageRedirectToApp,
} from '#start/server/package-mutations'
import { buildPackageAppOpenPath } from '@kody-internal/shared/public-urls.ts'

import { type ReactNode, useState } from 'react'
import { usePackageMutation } from '../package-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { TextLink } from '../components/text-link.tsx'
import { routes } from '#universal/routes.ts'
import {
	internetVisibleConfirmStep,
	type InternetVisibleConfirmStep,
} from '#universal/package-settings-page.ts'

import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	ForkAheadLink,
	ForkOutdatedCopyButton,
} from '../components/fork-outdated-copy-button.tsx'
import { renderIcon } from '../components/icon.tsx'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import {
	AccountManagementPanel,
	accountDisclosureCss,
	IdValue,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { RecordChips } from './record-table.tsx'
import { AccountPackageDeleteDialog } from './account-package-delete-dialog.tsx'
import {
	PackagePublishingPanel,
	visibilityAudienceCopy,
} from './account-package-publishing-panel.tsx'
import { AccountPackageForkAdoption } from './account-package-fork-adoption.tsx'
import { PackageCapabilityAllowanceCallout } from './package-capability-allowance-callout.tsx'
import { PackageCookieWarningsCallout } from './package-cookie-warnings-callout.tsx'
import { PackageHeldForApprovalCallout } from './package-held-for-approval-callout.tsx'
import { PackageUnmappableCredentialsCallout } from './package-unmappable-credentials-callout.tsx'
import type { AccountPackageDetail } from '#universal/loader-data.ts'
import { Input } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

function PackageAppLinks(props: { openHref: string | null }) {
	if (!props.openHref) return 'No app'
	return (
		<a
			href={props.openHref}
			data-testid="open-package-app"
			{...css(packageAppLinkCss)}
		>
			{renderIcon('share', { size: '1em' })} Open Package App
		</a>
	)
}

const packageAppLinkCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': spacing.xs,
	'--color': colors.primaryText,
	'--font-weight': typography.fontWeight.semibold,
	'--text-decoration': 'none',
	'--hover_color': colors.text,
} as const

function isPackageLocked(lockedAt: string | null | undefined) {
	return typeof lockedAt === 'string' && lockedAt.trim().length > 0
}

export function AccountPackageOwnerDetails(props: {
	ownerUsername: string
	packageDetail: AccountPackageDetail
	lockInFlight: boolean
	viewerCanPublish: boolean
	viewerCanDelete: boolean
	viewerCanAdoptCommunityFork: boolean
	onToggleLock: () => void
	/**
	 * Server-built Open app href. Omitted in unit renders, which fall back to
	 * the path mount. Null means the package has no app link.
	 */
	packageAppHref?: string | null
	/** Credits panel, shown under the overview. */
	usage?: ReactNode
	/** Webhooks panel, shown after publishing and before the fork and delete panels. */
	webhooks?: ReactNode
}) {
	const visibilityMutation = usePackageMutation(
		props.packageDetail.id,
		setPackageVisibility,
		'set-visibility',
	)
	const internetMutation = usePackageMutation(
		props.packageDetail.id,
		setPackageInternetVisible,
		'set-internet-visible',
	)
	const codemodsMutation = usePackageMutation(
		props.packageDetail.id,
		setPackageCodemodsOptOut,
		'set-codemods-opt-out',
	)
	const redirectMutation = usePackageMutation(
		props.packageDetail.id,
		setPackageRedirectToApp,
		'set-redirect-to-app',
	)
	const capture = useSubmitterScope()
	const [confirmName, setConfirmName] = useState('')
	const visibilityPending =
		visibilityMutation.pendingAction === 'set-visibility'
	const [visibilityMessage, setVisibilityMessage] = useState<string | null>(
		null,
	)
	const collaboratorsHref = routes.communityPackageCollaborators.href({
		username: props.ownerUsername,
		kodyId: props.packageDetail.kodyId,
	})

	async function submitVisibility(
		packageDetail: AccountPackageDetail,
		visibility: 'public' | 'private',
	) {
		if (visibilityPending) return
		if (confirmName.trim() !== packageDetail.kodyId) {
			setVisibilityMessage(
				visibility === 'public'
					? `Type ${packageDetail.kodyId} to make this package forkable. Anyone will be able to read and fork the default branch on /community.`
					: `Type ${packageDetail.kodyId} to turn off forkable. Public URLs will 404; existing forks keep their copies.`,
			)

			return
		}
		setVisibilityMessage(null)

		const isCurrent = capture()
		try {
			await visibilityMutation.submit({
				packageId: props.packageDetail.id,
				visibility,
				confirmName: confirmName.trim(),
			})
			if (!isCurrent()) return
			setConfirmName('')
		} catch (error) {
			if (!isCurrent()) return
			setVisibilityMessage(
				error instanceof Error
					? error.message
					: 'Could not update package visibility.',
			)
		}
	}

	const [internetVisibleConfirmName, setInternetVisibleConfirmName] =
		useState('')
	const [internetVisibleMessage, setInternetVisibleMessage] = useState<
		string | null
	>(null)
	const [internetVisibleApprovalUrl, setInternetVisibleApprovalUrl] = useState<
		string | null
	>(null)
	const [ownerDataConfirmed, setOwnerDataConfirmed] = useState(false)
	const ownerDataWarning = internetVisibleConfirmStep(props.packageDetail)
	const internetVisibleState = internetMutation.isPending
		? 'submitting'
		: 'idle'
	const codemodsOptedOut = props.packageDetail.codemodsOptedOutAt != null
	const codemodsPending = codemodsMutation.isPending
	const [codemodsMessage, setCodemodsMessage] = useState<string | null>(null)
	async function submitCodemodsOptOut(optedOut: boolean) {
		if (codemodsPending) return
		const isCurrent = capture()
		setCodemodsMessage(null)
		try {
			await codemodsMutation.submit({
				packageId: props.packageDetail.id,
				optedOut,
			})
			if (!isCurrent()) return
		} catch (error) {
			if (!isCurrent()) return
			setCodemodsMessage(
				error instanceof Error
					? error.message
					: 'Could not update Kody migration settings.',
			)
		}
	}
	const redirectPageToApp = props.packageDetail.redirectPageToApp
	const redirectPending = redirectMutation.isPending
	const [redirectMessage, setRedirectMessage] = useState<string | null>(null)
	async function submitRedirectToApp(next: boolean) {
		if (redirectPending) return
		const isCurrent = capture()
		setRedirectMessage(null)
		try {
			await redirectMutation.submit({
				packageId: props.packageDetail.id,
				redirectPageToApp: next,
			})
		} catch (error) {
			if (!isCurrent()) return
			setRedirectMessage(
				error instanceof Error
					? error.message
					: 'Could not update the package page setting.',
			)
		}
	}
	async function submitInternetVisible(
		packageDetail: AccountPackageDetail,
		internetVisible: boolean,
	) {
		if (visibilityMutation.isPending || internetMutation.isPending) return
		setInternetVisibleApprovalUrl(null)
		if (internetVisibleConfirmName.trim() !== packageDetail.kodyId) {
			setInternetVisibleMessage(
				internetVisible
					? `Type ${packageDetail.kodyId} to continue. You will review credentials before the app is served publicly.`
					: `Type ${packageDetail.kodyId} to turn off internet-visible serving.`,
			)
			return
		}
		if (internetVisible && ownerDataWarning && !ownerDataConfirmed) {
			setInternetVisibleMessage(
				'Confirm that anyone on the internet could use this app as the person it runs as before continuing.',
			)
			return
		}
		const isCurrent = capture()
		setInternetVisibleMessage(null)
		try {
			await internetMutation.submit({
				packageId: props.packageDetail.id,
				internetVisible,
				confirmName: internetVisibleConfirmName.trim(),
			})
			if (!isCurrent()) return
			setInternetVisibleConfirmName('')
			setOwnerDataConfirmed(false)
		} catch (error) {
			if (!isCurrent()) return
			setInternetVisibleMessage(
				error instanceof Error
					? error.message
					: 'Could not update internet-visible setting.',
			)
			if (
				error instanceof Error &&
				'approvalUrl' in error &&
				typeof error.approvalUrl === 'string'
			)
				setInternetVisibleApprovalUrl(error.approvalUrl)
		}
	}

	const { packageDetail, lockInFlight, onToggleLock } = props
	const locked = isPackageLocked(packageDetail.lockedAt)
	return (
		<>
			<PackageUnmappableCredentialsCallout
				notice={packageDetail.unmappableCredentialsNotice}
				collaboratorsHref={collaboratorsHref}
			/>
			{props.viewerCanPublish ? (
				<PackageHeldForApprovalCallout
					held={packageDetail.heldForApproval}
					approvalHref={routes.communityPackageApproveCapabilities.href({
						username: props.ownerUsername,
						kodyId: packageDetail.kodyId,
					})}
				/>
			) : null}
			{props.viewerCanPublish ? (
				<PackageCapabilityAllowanceCallout
					capabilities={packageDetail.capabilityAllowance ?? []}
				/>
			) : null}
			{props.viewerCanPublish ? (
				<PackageCookieWarningsCallout
					warnings={packageDetail.cookieWarnings ?? []}
				/>
			) : null}
			<AccountManagementPanel
				headingId="package-owner-details-title"
				testId="package-owner-details"
				title="Overview"
				actions={
					<>
						{packageDetail.listingAhead ? (
							<ForkOutdatedCopyButton
								prompt={packageDetail.listingAhead.prompt}
								testId="account-package-listing-ahead"
								href={packageDetail.listingAhead.diffHref}
							/>
						) : packageDetail.forkAhead ? (
							<ForkAheadLink
								href={packageDetail.forkAhead.diffHref}
								testId="account-package-listing-fork-ahead"
							/>
						) : null}
						<Button
							type="button"
							variant={locked ? 'primary' : 'secondary'}
							size="xs"
							iconOnly
							disabled={lockInFlight}
							title={locked ? 'Unlock publishes' : 'Lock publishes'}
							data-testid="account-package-lock-toggle"
							data-locked={locked ? 'true' : 'false'}
							onClick={() => onToggleLock()}
						>
							{packageLockGlyph(locked)}
							<span {...css(visuallyHiddenCss)}>
								{locked
									? `Unlock publishes for ${packageDetail.name}`
									: `Lock publishes for ${packageDetail.name}`}
							</span>
						</Button>
					</>
				}
			>
				<div {...css(badgeRowCss)}>
					{packageDetail.hidden ? <Badge>Hidden</Badge> : null}
					{!packageDetail.isPrivate ? (
						<Badge tone="accent">Forkable</Badge>
					) : (
						<Badge>Not forkable</Badge>
					)}
					{packageDetail.isInternetVisible ? (
						<Badge tone="accent">Internet-visible</Badge>
					) : (
						<Badge>Private app</Badge>
					)}
					<Badge>
						{packageDetail.hasCommunityListing ? 'Listed' : 'Not listed'}
					</Badge>
				</div>
				<MetadataGrid
					items={[
						{
							label: 'Kody id',
							value: <IdValue value={packageDetail.kodyId} label="Kody id" />,
						},
						{
							label: 'Package id',
							value: <IdValue value={packageDetail.id} label="package id" />,
						},
						{
							label: 'Source id',
							value: (
								<IdValue value={packageDetail.sourceId} label="source id" />
							),
						},
						{
							label: 'App',
							value: packageDetail.hasApp ? (
								<PackageAppLinks
									openHref={
										props.packageAppHref !== undefined
											? props.packageAppHref
											: buildPackageAppOpenPath({
													username: props.ownerUsername,
													kodyId: packageDetail.kodyId,
												})
									}
								/>
							) : (
								'No app'
							),
						},
						{
							label: 'Created',
							value: <TimestampValue value={packageDetail.createdAt} />,
						},
						{
							label: 'Updated',
							value: <TimestampValue value={packageDetail.updatedAt} />,
						},
						{
							label: 'Publish lock',
							value: packageDetail.lockedAt ? (
								<>
									Locked <TimestampValue value={packageDetail.lockedAt} />
								</>
							) : (
								'Off'
							),
						},
					]}
				/>
				{packageDetail.tags.length > 0 ? (
					<RecordChips items={packageDetail.tags} />
				) : null}
				{packageDetail.customDomains?.length ? (
					<PackageCustomDomainsSection
						domains={packageDetail.customDomains}
						manageHref={
							packageDetail.ownerIsPersonal
								? null
								: routes.orgSettings.href({ orgSlug: props.ownerUsername })
						}
					/>
				) : null}
				{packageDetail.searchText ? (
					<details {...css(accountDisclosureCss)}>
						<summary>Search text</summary>
						<p {...css(searchTextCss)}>{packageDetail.searchText}</p>
					</details>
				) : null}
			</AccountManagementPanel>
			{props.usage}
			{props.viewerCanPublish ? (
				<div
					className={settingsStackClass}
					data-testid="package-settings-sections"
				>
					<div
						className={settingsStackClass}
						data-testid="package-visibility-controls"
					>
						<p
							{...css(independentNoteCss)}
							data-testid="package-settings-independent-note"
						>
							Visibility and Source sharing are separate settings. Changing one
							never changes the other.
						</p>
						<div {...css(independentGridCss)}>
							<AccountManagementPanel
								testId="package-settings-visibility"
								headingId="package-visibility-heading"
								title="Visibility"
								description="Who can see the app?"
							>
								{renderSettingStatus(
									packageDetail.isInternetVisible
										? 'Internet-visible: anyone with the URL'
										: 'Private app: signed-in people with access',
									'package-visibility-status',
								)}
								<div
									className={settingBodyClass}
									data-testid="package-internet-visible-controls"
								>
									<p className={mutedTextClass}>
										{packageDetail.isInternetVisible
											? 'Turning off internet-visible returns the app to signed-in owner serving. Community listing stays unchanged.'
											: 'Host the app at a public URL anyone can open without signing in. Separate from community listing. Do not use this for apps that show private data.'}
									</p>
									{packageDetail.hasApp ? null : (
										<p className={mutedTextClass}>
											This package has no app yet. You can still review
											credentials after publish; serving stays inactive until an
											app exists.
										</p>
									)}
									<label className={confirmFieldClass}>
										<span className={confirmLabelClass}>
											Type <code>{packageDetail.kodyId}</code> to confirm
											<span {...css(visuallyHiddenCss)}>
												{' '}
												the internet-visible change
											</span>
										</span>
										<Input
											value={internetVisibleConfirmName}
											placeholder={packageDetail.kodyId}
											data-testid={
												packageDetail.isInternetVisible
													? 'package-internet-visible-off-confirm'
													: 'package-internet-visible-on-confirm'
											}
											onChange={(event) => {
												if (
													!(event.currentTarget instanceof HTMLInputElement)
												) {
													return
												}
												setInternetVisibleConfirmName(event.currentTarget.value)
											}}
										/>
									</label>
									{ownerDataWarning ? (
										<PackageOwnerDataWarning
											step={ownerDataWarning}
											confirmed={ownerDataConfirmed}
											onConfirmedChange={setOwnerDataConfirmed}
										/>
									) : null}
									<div className={settingActionsClass}>
										<Button
											type="button"
											disabled={
												internetVisibleState === 'submitting' ||
												(ownerDataWarning != null && !ownerDataConfirmed)
											}
											data-testid={
												packageDetail.isInternetVisible
													? 'package-internet-visible-off'
													: 'package-internet-visible-on'
											}
											variant="secondary"
											onClick={() =>
												void submitInternetVisible(
													packageDetail,
													!packageDetail.isInternetVisible,
												)
											}
										>
											{internetVisibleState === 'submitting'
												? 'Saving…'
												: packageDetail.isInternetVisible
													? 'Turn off internet-visible'
													: 'Make internet-visible'}
										</Button>
										<Button
											href={routes.communityPackageApproveCapabilities.href({
												username: props.ownerUsername,
												kodyId: packageDetail.kodyId,
											})}
											data-testid="package-approve-capabilities-link"
											variant="ghost"
										>
											Review credentials
										</Button>
									</div>
									{internetVisibleMessage ? (
										<p className={errorTextClass} role="alert">
											{internetVisibleMessage}
											{internetVisibleApprovalUrl ? (
												<>
													{' '}
													<TextLink
														tone="prose"
														href={internetVisibleApprovalUrl}
													>
														Open approval page
													</TextLink>
												</>
											) : null}
										</p>
									) : null}
								</div>
							</AccountManagementPanel>
							<AccountManagementPanel
								testId="package-settings-source-sharing"
								headingId="package-source-sharing-heading"
								title="Source sharing"
								description="Who can read and fork the source?"
							>
								{renderSettingStatus(
									visibilityAudienceCopy(packageDetail),
									'package-source-sharing-status',
								)}
								<div className={settingBodyClass}>
									{packageDetail.isPrivate ? (
										<p
											className={mutedTextClass}
											data-testid="package-make-public-warning"
										>
											Public makes the default branch readable and forkable by
											anyone on the internet, signed in or not. To share with
											specific people, use{' '}
											<TextLink tone="prose" href={collaboratorsHref}>
												Collaborators
											</TextLink>{' '}
											instead.
										</p>
									) : (
										<p className={mutedTextClass}>
											Turn off public community listing. Public source URLs will
											404; existing forks keep their copies. Does not change
											whether the app is internet-visible.
										</p>
									)}
									<label className={confirmFieldClass}>
										<span className={confirmLabelClass}>
											Type <code>{packageDetail.kodyId}</code> to confirm
											<span {...css(visuallyHiddenCss)}>
												{' '}
												who can see the source
											</span>
										</span>
										<Input
											value={confirmName}
											placeholder={packageDetail.kodyId}
											data-testid={
												packageDetail.isPrivate
													? 'package-make-public-confirm'
													: 'package-make-private-confirm'
											}
											{...css({ '--min-width': '0' })}
											onChange={(event) => {
												if (
													!(event.currentTarget instanceof HTMLInputElement)
												) {
													return
												}
												setConfirmName(event.currentTarget.value)
											}}
										/>
									</label>
									<div className={settingActionsClass}>
										<Button
											type="button"
											disabled={visibilityPending}
											data-testid={
												packageDetail.isPrivate
													? 'package-make-public'
													: 'package-make-private'
											}
											variant="secondary"
											onClick={() =>
												void submitVisibility(
													packageDetail,
													packageDetail.isPrivate ? 'public' : 'private',
												)
											}
										>
											{visibilityPending
												? 'Saving…'
												: packageDetail.isPrivate
													? 'Make public on the community'
													: 'Make private'}
										</Button>
									</div>
									{visibilityMessage ? (
										<p className={errorTextClass} role="alert">
											{visibilityMessage}
										</p>
									) : null}
								</div>
							</AccountManagementPanel>
							{props.viewerCanPublish ? (
								<AccountManagementPanel
									testId="package-settings-codemods"
									headingId="package-codemods-heading"
									title="Kody migrations"
									description="Control package migration proposals."
								>
									<div className={settingBodyClass}>
										<p className={mutedTextClass}>
											{codemodsOptedOut
												? 'Kody migrations are off for this package.'
												: 'Turn off to stop Kody migrations for this package.'}
										</p>
										<div className={settingActionsClass}>
											<Button
												type="button"
												disabled={codemodsPending}
												data-testid="package-codemods-opt-out"
												variant="secondary"
												onClick={() =>
													void submitCodemodsOptOut(!codemodsOptedOut)
												}
											>
												{codemodsPending
													? 'Saving…'
													: codemodsOptedOut
														? 'Turn on Kody migrations'
														: 'Turn off Kody migrations'}
											</Button>
										</div>
										{codemodsMessage ? (
											<p className={errorTextClass} role="alert">
												{codemodsMessage}
											</p>
										) : null}
									</div>
								</AccountManagementPanel>
							) : null}
							{packageDetail.hasApp ? (
								<AccountManagementPanel
									testId="package-settings-redirect-to-app"
									headingId="package-redirect-to-app-heading"
									title="Package page"
									description="Where do visitors to this page land?"
								>
									{renderSettingStatus(
										redirectPageToApp
											? 'Visitors go straight to the app.'
											: 'Visitors see this package page.',
										'package-redirect-to-app-status',
									)}
									<div className={settingBodyClass}>
										<p className={mutedTextClass}>
											When on, browser visitors to /@{props.ownerUsername}/
											{packageDetail.kodyId} land in the app. People who can
											manage this package still see the page. Add ?stay to the
											URL to see the page anyway. If the source is private and
											the app is internet-visible, signed-out visitors land in
											the app without seeing this package.
										</p>
										<div className={settingActionsClass}>
											<Button
												type="button"
												disabled={redirectPending}
												data-testid="package-redirect-to-app-toggle"
												variant="secondary"
												onClick={() =>
													void submitRedirectToApp(!redirectPageToApp)
												}
											>
												{redirectPending
													? 'Saving…'
													: redirectPageToApp
														? 'Show the package page'
														: 'Send visitors to the app'}
											</Button>
										</div>
										{redirectMessage ? (
											<p className={errorTextClass} role="alert">
												{redirectMessage}
											</p>
										) : null}
									</div>
								</AccountManagementPanel>
							) : null}
						</div>
					</div>
					<PackagePublishingPanel
						ownerUsername={props.ownerUsername}
						packageDetail={packageDetail}
					/>
				</div>
			) : null}
			{props.webhooks}
			{props.viewerCanAdoptCommunityFork && packageDetail.communityFork ? (
				<AccountPackageForkAdoption
					packageDetail={packageDetail}
					communityFork={packageDetail.communityFork}
				/>
			) : null}
			{props.viewerCanDelete ? (
				<AccountManagementPanel
					headingId="package-delete-title"
					testId="package-delete-section"
					title="Delete package"
				>
					<AccountPackageDeleteDialog
						ownerUsername={props.ownerUsername}
						packageDetail={packageDetail}
					/>
				</AccountManagementPanel>
			) : null}
		</>
	)
}

function renderSettingStatus(status: string, testId: string) {
	return (
		<p {...css(settingStatusCss)} data-testid={testId}>
			<span {...css(settingStatusLabelCss)}>Now</span>
			{status}
		</p>
	)
}

function PackageOwnerDataWarning(props: {
	step: InternetVisibleConfirmStep
	confirmed: boolean
	onConfirmedChange: (confirmed: boolean) => void
}) {
	const { exposure, listedOnCommunity } = props.step
	return (
		<div
			{...css(ownerDataWarningCss)}
			role="group"
			aria-label="Before you make this app internet-visible"
			data-testid="package-internet-visible-owner-data-warning"
		>
			{listedOnCommunity ? (
				<p
					{...css({
						'--margin': 0,
						'--font-weight': typography.fontWeight.semibold,
					})}
					data-testid="package-internet-visible-listed-warning"
				>
					This package is listed on Community, which only shares its source.
					Internet-visible is different: anyone on the internet can use the app
					as the person it runs as, usually the owner, without signing in.
				</p>
			) : null}
			{exposure?.known ? (
				<>
					<p
						{...css({
							'--margin': 0,
							'--font-weight': typography.fontWeight.semibold,
						})}
					>
						Anyone with the URL could use these as the person this app runs as:
					</p>
					<ul {...css({ '--margin': 0, '--padding-inline-start': spacing.lg })}>
						{exposure.items.map((item) => (
							<li
								key={`${item.kind}:${item.name}:${item.detail ?? ''}`}
								data-testid="package-internet-visible-owner-data-item"
							>
								{item.kind === 'connector' ? 'Connector ' : ''}
								<code>{item.name}</code>
								{item.detail ? ` (${item.detail})` : null}
							</li>
						))}
					</ul>
				</>
			) : exposure ? (
				<p
					{...css({
						'--margin': 0,
						'--font-weight': typography.fontWeight.semibold,
					})}
				>
					Kody could not check which credentials and connectors this app uses.
					Anyone with the URL could use whatever it runs as. Review credentials
					first.
				</p>
			) : null}
			<label
				{...css({
					'--display': 'flex',
					'--gap': spacing.xs,
					'--align-items': 'start',
				})}
			>
				<Checkbox
					checked={props.confirmed}
					data-testid="package-internet-visible-owner-data-confirm"
					onChange={(event) => {
						if (!(event.currentTarget instanceof HTMLInputElement)) return
						props.onConfirmedChange(event.currentTarget.checked)
					}}
				/>
				<span>
					I understand anyone on the internet can use this app as the person it
					runs as, usually the owner, without signing in.
				</span>
			</label>
		</div>
	)
}

function packageLockGlyph(locked: boolean) {
	return renderIcon(locked ? 'lock' : 'lock-unlocked', { size: '1em' })
}

/** Same rhythm as the tab panel, so nested groups line up with top-level cards. */
const [settingsStackClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_lg)',
	'--min-width': '0',
	'--mobile_gap': 'var(--space_md)',
})()

const independentNoteCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--max-width': '68ch',
} satisfies TokenamiProperties

const independentGridCss = {
	'--display': 'grid',
	'--gap': spacing.lg,
	'--grid-template-columns': 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))',
	'--align-items': 'stretch',
	'--mobile_gap': spacing.md,
} satisfies TokenamiProperties

const badgeRowCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.xs,
} satisfies TokenamiProperties

const [mutedTextClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

const [errorTextClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_danger)',
})()

/** Body under a setting's status: copy, confirm field, then actions. */
const [settingBodyClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
	'--align-content': 'start',
})()

const [settingActionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
})()

const settingStatusCss = {
	'--margin': 0,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'baseline',
	'--gap': spacing.sm,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.borderSubtle}`,
	'--background-color': colors.background,
	'--color': colors.text,
	'--font-size': typography.fontSize.sm,
} satisfies TokenamiProperties

const settingStatusLabelCss = {
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.xs,
	'--font-weight': typography.fontWeight.semibold,
	'--letter-spacing': '0.08em',
	'--text-transform': 'uppercase',
} satisfies TokenamiProperties

const [confirmFieldClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
})()

const [confirmLabelClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--{&_code}_color': 'var(--color_text)',
})()

const searchTextCss = {
	'--margin': 0,
	'--max-height': '12rem',
	'--overflow-y': 'auto',
	'--padding': spacing.sm,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.background,
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
	'--overflow-wrap': 'anywhere',
} satisfies TokenamiProperties

const ownerDataWarningCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': spacing.sm,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.danger}`,
	'--border-inline-start-width': '4px',
	'--background-color': `color-mix(in srgb, ${colors.danger} 8%, ${colors.surface})`,
	'--color': colors.text,
	'--{&_code}_overflow-wrap': 'anywhere',
} satisfies TokenamiProperties
