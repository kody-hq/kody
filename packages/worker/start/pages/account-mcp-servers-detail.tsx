/** @jsxImportSource @emotion/react */
import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { loadMcpServerUsagePackages } from '#start/server/account-collections'
import { createPageQuery } from '../page-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { Button } from '../components/button.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	McpServerOAuthClientSection,
	type McpServerOAuthClientInput,
} from './account-mcp-servers-oauth-client.tsx'
import { McpServerExposureForm } from './account-mcp-servers-exposure.tsx'
import type { McpServerExposure } from '#worker/mcp-client/exposure.ts'
import { ProviderMark } from '../components/provider-icons.tsx'
import {
	accountActionsCss,
	AccountManagementMessage,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { recordBodyCss } from './record-table.tsx'
import { RecordCloseAction } from './record-close-action.tsx'
import {
	type McpServerListItem,
	type McpServerUsageDraft,
	hostFromUrl,
	mcpCodeCss,
	mcpDetailSectionCss,
	discoveredToolCount,
	stateColor,
	stateLabel,
} from './account-mcp-servers-shared.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	cardTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
	getAccentCalloutCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'
import { Checkbox, Radio } from '../components/choice-controls.tsx'

const usagePackagesQuery = createPageQuery(
	'loadMcpServerUsagePackages',
	loadMcpServerUsagePackages,
)

function McpServerUsageForm(props: {
	server: McpServerListItem
	draft: McpServerUsageDraft
	saving: boolean
	onDraftChange: (draft: McpServerUsageDraft) => void
	onSave: () => void
}) {
	const { server, draft, saving, onDraftChange, onSave } = props
	const { actorKey, orgSlug } = useMatchedPageScope()
	const packages = useQuery({
		...usagePackagesQuery(actorKey, { orgSlug: orgSlug ?? '' }),
		enabled: orgSlug !== null && draft.usageMode === 'packages',
	})
	const savedPackages = packages.data ?? []
	const choiceCss = {
		display: 'flex',
		gap: spacing.xs,
		alignItems: 'flex-start',
		minWidth: 0,
		color: colors.text,
		fontSize: typography.fontSize.sm,
		overflowWrap: 'anywhere',
	} as const
	const headingId = `mcp-server-usage-heading-${server.id}`
	return (
		<section
			data-testid="mcp-server-usage"
			aria-labelledby={headingId}
			css={mcpDetailSectionCss}
		>
			<h3 id={headingId} css={sectionTitleCss}>
				Usage
			</h3>
			<p css={{ ...descriptionCss, fontSize: typography.fontSize.sm }}>
				Choose who can call{' '}
				<code css={mcpCodeCss}>kody.mcp[&quot;{server.name}&quot;]</code>.
				Limiting it to packages keeps execute and other packages out.
			</p>
			<div
				role="radiogroup"
				aria-labelledby={headingId}
				css={{ display: 'grid', gap: spacing.xs }}
			>
				<label css={choiceCss}>
					<Radio
						name={`mcp-usage-mode-${server.id}`}
						checked={draft.usageMode === 'any'}
						disabled={saving}
						onChange={() =>
							onDraftChange({
								usageMode: 'any',
								allowedPackageIds: [],
							})
						}
					/>
					<span>Any context (execute and every package)</span>
				</label>
				<label css={choiceCss}>
					<Radio
						name={`mcp-usage-mode-${server.id}`}
						checked={draft.usageMode === 'packages'}
						disabled={saving}
						onChange={() =>
							onDraftChange({
								usageMode: 'packages',
								allowedPackageIds: draft.allowedPackageIds,
							})
						}
					/>
					<span>Specific packages only</span>
				</label>
			</div>
			{draft.usageMode === 'packages' ? (
				packages.isError ? (
					<p role="alert" css={descriptionCss}>
						Couldn’t load packages.{' '}
						<Button type="button" onClick={() => void packages.refetch()}>
							Retry
						</Button>
					</p>
				) : packages.isPending ? (
					<p role="status" css={descriptionCss}>
						Loading packages…
					</p>
				) : savedPackages.length === 0 ? (
					<p css={{ ...descriptionCss, fontSize: typography.fontSize.sm }}>
						Save a package first, then approve it here. Execute cannot use this
						server while it is limited to specific packages.
					</p>
				) : (
					<div
						css={{
							display: 'grid',
							gap: spacing.xs,
							paddingLeft: spacing.lg,
						}}
					>
						{savedPackages.map((savedPackage) => {
							const checked = draft.allowedPackageIds.includes(savedPackage.id)
							return (
								<label
									key={savedPackage.id}
									css={{ ...choiceCss, alignItems: 'center' }}
								>
									<Checkbox
										checked={checked}
										disabled={saving}
										onChange={() =>
											onDraftChange({
												usageMode: 'packages',
												allowedPackageIds: checked
													? draft.allowedPackageIds.filter(
															(id) => id !== savedPackage.id,
														)
													: [...draft.allowedPackageIds, savedPackage.id],
											})
										}
									/>
									<span>{savedPackage.kodyId}</span>
								</label>
							)
						})}
					</div>
				)
			) : null}
			<div>
				<Button
					type="button"
					data-testid="save-mcp-server-usage"
					disabled={saving}
					onClick={onSave}
					variant="secondary"
					mobileFullWidth
					pending={saving}
					pendingLabel="Saving…"
				>
					Save usage
				</Button>
			</div>
		</section>
	)
}

type McpServerPackageApproval = {
	packageId: string
	packageName: string
	alreadyGranted: boolean
}

function McpServerPackageApprovalCard(props: {
	server: McpServerListItem
	approval: McpServerPackageApproval
	saving: boolean
	onApprove: () => void
}) {
	const { server, approval, saving, onApprove } = props
	return (
		<section
			data-testid="mcp-server-approval-card"
			css={{ ...getAccentCalloutCss(), gap: spacing.sm }}
		>
			<p css={{ ...sectionTitleCss, margin: 0 }}>Approve MCP server access</p>
			<p css={{ margin: 0, color: colors.text, overflowWrap: 'anywhere' }}>
				{approval.alreadyGranted ? 'Package ' : 'Allow package '}
				<strong css={{ color: colors.text }}>{approval.packageName}</strong>
				{approval.alreadyGranted ? ' can already call ' : ' to call '}
				<code css={mcpCodeCss}>kody.mcp[&quot;{server.name}&quot;]</code>.
			</p>
			{approval.alreadyGranted ? null : (
				<div>
					<Button
						type="button"
						data-testid="approve-mcp-server-package"
						disabled={saving}
						onClick={onApprove}
						variant="primary"
						mobileFullWidth
						pending={saving}
						pendingLabel="Approving…"
					>
						Approve
					</Button>
				</div>
			)}
		</section>
	)
}

export type McpServerDetailProps = {
	statusPending?: boolean
	server: McpServerListItem
	packageApproval: McpServerPackageApproval | null
	onPackageApprove: () => void
	usageDraft: McpServerUsageDraft
	usageSaving: boolean
	isMutating: boolean
	/** The server's read-only view, where Close and Escape return. */
	closeHref: string
	deleteArmed: boolean
	/** The remove request for this server is in flight. */
	deleting: boolean
	oauthClientSaving: boolean
	onDeleteArm: () => void
	onDeleteReset: () => void
	onUsageDraftChange: (draft: McpServerUsageDraft) => void
	onUsageSave: () => void
	exposureSaving: boolean
	onExposureSave: (exposure: McpServerExposure) => void
	onReconnect: () => void
	onRefresh: () => void
	onToggleEnabled: () => void
	onDelete: () => void
	onOAuthClientSave: (client: McpServerOAuthClientInput) => Promise<boolean>
	onOAuthClientRemove: () => void
}

function McpServerDiscoveredTools({ tools }: { tools: Array<string> }) {
	const [expanded, setExpanded] = useState(false)
	const id = useId()
	const headingId = `${id}-heading`
	const listId = `${id}-tools`
	return (
		<section aria-labelledby={headingId} css={mcpDetailSectionCss}>
			<h3 id={headingId} css={sectionTitleCss}>
				<Button
					type="button"
					variant="ghost"
					aria-expanded={expanded}
					aria-controls={listId}
					onClick={() => setExpanded((value) => !value)}
				>
					Discovered tools ({tools.length})
					{renderIcon(expanded ? 'chevron-up' : 'chevron-down')}
				</Button>
			</h3>
			<div id={listId} hidden={!expanded}>
				{expanded ? (
					<ul
						css={{
							margin: 0,
							padding: 0,
							listStyle: 'none',
							display: 'flex',
							flexWrap: 'wrap',
							gap: spacing.xs,
							minWidth: 0,
						}}
					>
						{tools.map((tool) => (
							<li key={tool} css={{ minWidth: 0, maxWidth: '100%' }}>
								<code
									css={{
										...mcpCodeCss,
										display: 'block',
										padding: `${spacing.xs} ${spacing.sm}`,
										borderRadius: radius.sm,
										border: `1px solid ${colors.borderSubtle}`,
										backgroundColor: colors.background,
									}}
								>
									{tool}
								</code>
							</li>
						))}
					</ul>
				) : null}
			</div>
		</section>
	)
}

export function renderMcpServerDetail(props: McpServerDetailProps) {
	const {
		server,
		packageApproval,
		onPackageApprove,
		usageDraft,
		usageSaving,
		isMutating,
		closeHref,
		deleteArmed,
		deleting,
		oauthClientSaving,
		onDeleteArm,
		onDeleteReset,
		onUsageDraftChange,
		onUsageSave,
		exposureSaving,
		onExposureSave,
		onReconnect,
		onRefresh,
		onToggleEnabled,
		onDelete,
		onOAuthClientSave,
		onOAuthClientRemove,
	} = props
	const host = hostFromUrl(server.url)
	const discoveredCount = discoveredToolCount(server)
	const invalidToolList = server.allowedTools?.length === 0
	const needsAuthorization = Boolean(
		server.authUrl && server.state === 'authenticating' && !invalidToolList,
	)
	// One solid button per view: an Authorize or Approve step outranks Reconnect.
	const stepIsPrimary =
		needsAuthorization ||
		Boolean(packageApproval && !packageApproval.alreadyGranted)
	return (
		<section aria-label={`${server.name} details`} css={recordBodyCss}>
			<header
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.md,
					minWidth: 0,
				}}
			>
				<ProviderMark
					providerKey={server.name}
					label={server.name}
					autoLogoPath={server.autoLogoPath}
					catalogLogoPath={server.catalogLogoPath}
					host={host}
				/>
				<div css={{ display: 'grid', gap: spacing.xs, minWidth: 0 }}>
					<h1 css={{ ...cardTitleCss, overflowWrap: 'anywhere' }}>
						{server.name}
					</h1>
					<p css={{ ...descriptionCss, overflowWrap: 'anywhere' }}>
						{host ?? 'MCP server'}
					</p>
				</div>
			</header>

			<MetadataGrid
				items={[
					{
						label: 'Status',
						value: (
							<span
								data-testid="mcp-server-status"
								css={{ color: stateColor(server), fontWeight: 600 }}
							>
								{props.statusPending && server.enabled
									? 'Checking…'
									: stateLabel(server)}
							</span>
						),
					},
					{
						label: 'Tools',
						value:
							props.statusPending && server.enabled
								? 'Checking…'
								: discoveredCount !== null
									? `${discoveredCount} discovered`
									: 'Available once connected',
					},
					...(server.allowedTools
						? [
								{
									label: 'Tools allowed in Kody',
									value:
										server.allowedTools.length > 0 ? (
											<code css={mcpCodeCss}>
												{server.allowedTools.join(', ')}
											</code>
										) : (
											'No tools allowed. The saved tool list is invalid. Add a new connection.'
										),
								},
							]
						: []),
					...(server.oauthScopes
						? [
								{
									label: 'Requested permissions',
									value: (
										<code css={mcpCodeCss}>
											{server.oauthScopes.requested.join(', ')}
										</code>
									),
								},
								{
									label: 'Granted permissions',
									value: server.oauthScopes.granted ? (
										<code css={mcpCodeCss}>
											{server.oauthScopes.granted.join(', ')}
										</code>
									) : (
										'No verified grant'
									),
								},
							]
						: []),
				]}
			/>

			{server.error ? (
				<div
					css={{
						...getAccentCalloutCss({ accentColor: colors.error }),
						backgroundColor: `color-mix(in srgb, ${colors.error} 6%, transparent)`,
					}}
				>
					<AccountManagementMessage tone="error">
						<span css={{ overflowWrap: 'anywhere' }}>{server.error}</span>
					</AccountManagementMessage>
				</div>
			) : null}

			{server.state === 'authenticating' &&
			!server.authUrl &&
			!invalidToolList ? (
				<div css={getAccentCalloutCss()}>
					<AccountManagementMessage tone="info">
						Kody couldn’t confirm a sign-in request for these permissions.
						Choose Reconnect for a new link, then review the permissions again.
					</AccountManagementMessage>
				</div>
			) : null}

			{server.authUrl && needsAuthorization ? (
				<div css={{ ...getAccentCalloutCss(), gap: spacing.sm }}>
					<p css={{ margin: 0, color: colors.text }}>
						Choose Authorize to review access. If you already tried signing in
						and got stuck, choose Reconnect for a new link.
					</p>
					<div>
						<Button
							href={server.authUrl}
							rel="noopener noreferrer"
							variant="primary"
							mobileFullWidth
							css={{ textDecoration: 'none' }}
						>
							Authorize {server.name}
						</Button>
					</div>
				</div>
			) : null}

			{packageApproval ? (
				<McpServerPackageApprovalCard
					server={server}
					approval={packageApproval}
					saving={usageSaving}
					onApprove={onPackageApprove}
				/>
			) : null}

			<div css={fieldCss}>
				<span css={fieldLabelCss}>Server URL</span>
				<code
					css={{
						...mcpCodeCss,
						padding: `${spacing.xs} ${spacing.sm}`,
						borderRadius: radius.md,
						border: `1px solid ${colors.borderSubtle}`,
						backgroundColor: colors.background,
					}}
				>
					{server.url}
				</code>
				<p
					css={{
						...descriptionCss,
						display: 'flex',
						flexWrap: 'wrap',
						columnGap: spacing.md,
						rowGap: spacing.xs,
						fontSize: typography.fontSize.sm,
					}}
				>
					<span>
						Added <TimestampValue value={server.createdAt} />
					</span>
					<span>
						Updated <TimestampValue value={server.updatedAt} />
					</span>
				</p>
			</div>

			{discoveredCount !== null && server.tools.length > 0 ? (
				<McpServerDiscoveredTools key={server.id} tools={server.tools} />
			) : null}

			<McpServerUsageForm
				server={server}
				draft={usageDraft}
				saving={usageSaving}
				onDraftChange={onUsageDraftChange}
				onSave={onUsageSave}
			/>

			<McpServerExposureForm
				key={`exposure-${server.id}`}
				server={server}
				saving={exposureSaving}
				onSave={onExposureSave}
			/>

			<McpServerOAuthClientSection
				key={server.id}
				server={server}
				isMutating={isMutating}
				saving={oauthClientSaving}
				onSave={onOAuthClientSave}
				onRemove={onOAuthClientRemove}
			/>

			<div css={{ ...mcpDetailSectionCss, ...accountActionsCss }}>
				<Button
					type="button"
					disabled={isMutating}
					onClick={onReconnect}
					variant={stepIsPrimary ? 'secondary' : 'primary'}
					mobileFullWidth
				>
					Reconnect
				</Button>
				<Button
					type="button"
					disabled={isMutating}
					onClick={onRefresh}
					variant="secondary"
					mobileFullWidth
				>
					Refresh tools
				</Button>
				<Button
					type="button"
					disabled={isMutating}
					onClick={onToggleEnabled}
					variant="secondary"
					mobileFullWidth
				>
					{server.enabled ? 'Disable' : 'Enable'}
				</Button>
				<Button
					type="button"
					disabled={isMutating}
					variant="danger"
					mobileFullWidth
					title={
						deleteArmed
							? `Click again to remove ${server.name}. Packages and agents lose its tools.`
							: `Remove ${server.name} and its tools from this workspace.`
					}
					onBlur={onDeleteReset}
					onClick={() => {
						if (deleteArmed) onDelete()
						else onDeleteArm()
					}}
					pending={deleting}
					pendingLabel="Removing…"
				>
					{deleteArmed ? 'Confirm remove' : 'Remove'}
				</Button>
				<RecordCloseAction href={closeHref} />
			</div>
		</section>
	)
}
