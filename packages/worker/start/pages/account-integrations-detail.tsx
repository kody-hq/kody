import { css, type TokenamiProperties } from '@tokenami/css'
import { stackCss } from '../components/layout.tsx'
import { Tooltip } from '../components/tooltip.tsx'
import { Button } from '../components/button.tsx'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import type {
	AccountIntegrationListItem,
	AccountOauthAppListItem,
} from '#universal/loader-data.ts'
import type { ReactNode } from 'react'

import { OrgAppMemberConnections } from './account-integrations-member-connections.tsx'
import { RecordCloseAction } from './record-close-action.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { ProviderMark } from '../components/provider-icons.tsx'
import { renderIcon } from '../components/icon.tsx'
import { accountDisclosureCss } from './account-management-components.tsx'
import { recordBodyCss, recordCellClamp } from './record-table.tsx'
import {
	buildAddAccountHref,
	isAddAccountFormOpen,
} from '#client/routes/integration-provider-catalog.ts'
import { integrationDisplayName } from '#client/routes/integration-filter.ts'
import { buildConnectOauthHref } from '#universal/oauth-connect.ts'
import {
	buildChangeIntegrationScopesPrompt,
	formatGrantedScopesDetail,
	formatOauthScopeSummary,
	formatScopeGrantNotice,
	resolveOauthScopeMenu,
} from '#universal/oauth-scopes.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	cardTitleCss,
	descriptionCss,
	detailGridCss,
	detailItemCss,
	detailLabelCss,
	detailValueCss,
	getAccentCalloutCss,
	insetCardCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'
import {
	type IntegrationUsageDraft,
	accountsConnectedCopy,
	buildIntegrationHref,
	connectActionLabel,
	connectionLabel,
	connectionStatusLabel,
	credentialsConnectionsHref,
	shouldShowReconnectAction,
	formatList,
	formatOptional,
	hostFromUrl,
	integrationsRoute,
	isBuiltInApp,
	oauthAppTitle,
} from './account-integrations-shared.ts'
import {
	AddAccountForm,
	ConnectionUsageForm,
	RotateCredentialsForm,
} from './account-integrations-forms.tsx'

const clampedCellCss = recordCellClamp(26)

function renderIntegrationDetail(label: string, value: ReactNode) {
	return (
		<div {...css(detailItemCss)}>
			<span {...css(detailLabelCss)}>{label}</span>
			<span
				{...css(detailValueCss, {
					'--display': 'block',
					'--overflow-wrap': 'anywhere',
					'--white-space': 'normal',
				})}
			>
				{value}
			</span>
		</div>
	)
}

function BuiltInIcon() {
	return renderIcon('key', { size: '100%' })
}

function renderBuiltInIndicator(input?: { tooltipId?: string }) {
	const tooltipId = input?.tooltipId
	if (!tooltipId) {
		return (
			<span
				data-testid="built-in-indicator"
				role="img"
				aria-label="Provided by Kody"
				title="Provided by Kody"
				{...css(builtInBadgeCss)}
			>
				{BuiltInIcon()}
			</span>
		)
	}
	return (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- focusable badge that anchors a tooltip, not an action
		<button
			type="button"
			data-testid="built-in-indicator"
			aria-label="Provided by Kody"
			{...css(builtInIndicatorCss)}
		>
			{BuiltInIcon()}
			<Tooltip id={tooltipId}>Provided by Kody</Tooltip>
		</button>
	)
}

export function renderNamedProvider(input: {
	providerKey: string
	label: string
	logoPath?: string | null
	autoLogoPath?: string | null
	catalogLogoPath?: string | null
	host?: string | null
	builtIn?: boolean
}) {
	return (
		<span
			{...css({
				'--display': 'inline-flex',
				'--align-items': 'center',
				'--gap': spacing.sm,
				'--min-width': '0',
			})}
		>
			<ProviderMark
				providerKey={input.providerKey}
				label={input.label}
				logoPath={input.logoPath}
				autoLogoPath={input.autoLogoPath}
				catalogLogoPath={input.catalogLogoPath}
				host={input.host}
				size="1.75rem"
			/>
			<span {...css(clampedCellCss)}>{input.label}</span>
			{input.builtIn ? renderBuiltInIndicator() : null}
		</span>
	)
}

function renderAdvancedDetails(body: ReactNode) {
	return (
		<details {...css(advancedDetailsCss)} data-testid="integration-advanced">
			<summary>Advanced details</summary>
			<div {...css({ '--display': 'grid', '--gap': spacing.md })}>{body}</div>
		</details>
	)
}

export const advancedDetailsCss: TokenamiProperties = css(
	accountDisclosureCss,
	{
		'--color': colors.textMuted,
		'--font-size': typography.fontSize.sm,
	},
).style

const builtInBadgeCss: TokenamiProperties = {
	'--display': 'inline-grid',
	'--place-content': 'center',
	'--box-sizing': 'border-box',
	'--width': '1.35rem',
	'--height': '1.35rem',
	'--padding': spacing.xs,
	'--overflow': 'hidden',
	'--flex': 'none',
	'--border-radius': radius.full,
	'--border': `1px solid ${colors.primary}`,
	'--background-color': colors.primarySoft,
	'--color': colors.primaryText,
}

const builtInIndicatorCss: TokenamiProperties = {
	'--position': 'relative',
	'--display': 'inline-grid',
	'--place-content': 'center',
	'--box-sizing': 'border-box',
	'--width': '1.35rem',
	'--height': '1.35rem',
	'--padding': spacing.xs,
	'--appearance': 'none',
	'--flex': 'none',
	'--border-radius': radius.full,
	'--border': `1px solid ${colors.primary}`,
	'--background-color': colors.primarySoft,
	'--color': colors.primaryText,
	'--cursor': 'help',
}

const connectionCardCss: TokenamiProperties = css(insetCardCss, {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.md,
}).style

const connectionNameCss: TokenamiProperties = {
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
}

const managedConnectionCardCss: TokenamiProperties = css(connectionCardCss, {
	'--border-color': colors.primary,
	'--box-shadow': `inset 3px 0 0 ${colors.primary}`,
	'--border-radius': `0 ${radius.lg} ${radius.lg} 0`,
}).style

export type IntegrationRecordProps = {
	canWriteShared: boolean
	/** Team org whose integrations are shown; null for the personal org. */
	orgSlug?: string | null
	selectedApp: AccountOauthAppListItem
	integrations: ReadonlyArray<AccountIntegrationListItem>
	apps: ReadonlyArray<AccountOauthAppListItem>
	managedConnectionName: string | null
	managedConnection: AccountIntegrationListItem | null
	currentHref: string
	currentSearch: string
	deleteAppConfirmation: { armed: boolean; arm: () => void; reset: () => void }
	getDisconnectConfirmation: (name: string) => {
		armed: boolean
		arm: () => void
		reset: () => void
	}
	startDeleteApp: (app: AccountOauthAppListItem) => Promise<void>
	startDisconnect: (connection: {
		name: string
		accountLabel?: string | null
	}) => Promise<void>
	usageDraftFor: (
		connection: AccountIntegrationListItem,
	) => IntegrationUsageDraft
	setUsageDraft: (name: string, draft: IntegrationUsageDraft) => void
	submitUsage: (connection: AccountIntegrationListItem) => Promise<void>
	usageSavingName: string | null
	onRotated: (app: AccountOauthAppListItem) => void
}

function withConnectOauthOrg(href: string, orgSlug: string | null | undefined) {
	if (!orgSlug) return href
	const url = new URL(href, 'https://kody.local')
	url.searchParams.set('org', orgSlug)
	return `${url.pathname}${url.search}`
}

export function renderIntegrationRecord(props: IntegrationRecordProps) {
	const {
		selectedApp,
		integrations,
		apps,
		managedConnectionName,
		managedConnection,
		currentHref,
		currentSearch,
		deleteAppConfirmation,
		getDisconnectConfirmation,
		startDeleteApp,
		startDisconnect,
		usageDraftFor,
		setUsageDraft,
		submitUsage,
		usageSavingName,
		onRotated,
		orgSlug,
		canWriteShared,
	} = props
	return (
		<section {...css(recordBodyCss)}>
			<header
				{...css({
					'--display': 'grid',
					'--justify-items': 'start',
					'--gap': spacing.sm,
				})}
			>
				<ProviderMark
					providerKey={selectedApp.provider || selectedApp.slug}
					label={oauthAppTitle(selectedApp)}
					logoPath={selectedApp.platformLogoPath ?? selectedApp.logoPath}
					autoLogoPath={selectedApp.autoLogoPath}
					catalogLogoPath={selectedApp.catalogLogoPath}
					host={hostFromUrl(selectedApp.authorizeUrl ?? selectedApp.tokenUrl)}
				/>
				<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
					<h2
						{...css(cardTitleCss, {
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.sm,
						})}
					>
						{oauthAppTitle(selectedApp)}
						{isBuiltInApp(selectedApp)
							? renderBuiltInIndicator({
									tooltipId: 'built-in-tip-detail',
								})
							: null}
					</h2>
					<p {...css(descriptionCss)}>
						{accountsConnectedCopy(selectedApp.connections.length)}
					</p>
					{!canWriteShared || isBuiltInApp(selectedApp) ? null : (
						<Button
							type="button"
							data-testid="delete-integration"
							aria-label={
								deleteAppConfirmation.armed
									? `Confirm delete integration "${oauthAppTitle(selectedApp)}"`
									: `Delete integration "${oauthAppTitle(selectedApp)}"`
							}
							title={
								deleteAppConfirmation.armed
									? `Click again to delete "${oauthAppTitle(selectedApp)}" and every connected account`
									: `Delete "${oauthAppTitle(selectedApp)}" and every connected account`
							}
							variant="danger"
							onBlur={deleteAppConfirmation.reset}
							onClick={() => {
								if (deleteAppConfirmation.armed)
									void startDeleteApp(selectedApp)
								else deleteAppConfirmation.arm()
							}}
						>
							{deleteAppConfirmation.armed
								? 'Confirm delete'
								: 'Delete integration'}
						</Button>
					)}
				</div>
			</header>

			{isBuiltInApp(selectedApp) ? null : (
				<OrgAppMemberConnections app={selectedApp} />
			)}
			{canWriteShared ? (
				<section {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					<h3 {...css(sectionTitleCss)}>Connections</h3>
					{selectedApp.connections.length === 0 ? (
						<div
							{...css({
								'--display': 'grid',
								'--gap': spacing.sm,
								'--justify-items': 'start',
							})}
						>
							<p {...css(descriptionCss)}>No accounts connected yet.</p>
							<Button
								href={buildConnectOauthHref({
									name: selectedApp.slug,
									appSlug: selectedApp.slug,
									orgSlug,
								})}
								variant="primary"
								{...css({
									'--display': 'inline-flex',
									'--text-decoration': 'none',
								})}
							>
								Connect
							</Button>
						</div>
					) : (
						<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
							{selectedApp.connections.map((connectionRef) => {
								const connection = integrations.find(
									(entry) => entry.name === connectionRef.name,
								)
								const managed = connectionRef.name === managedConnectionName
								const status = connection
									? connectionStatusLabel(connection)
									: 'Needs setup'
								const showReconnect = connection
									? shouldShowReconnectAction(connection)
									: true
								const connectHref =
									connection?.lastAuthFailure?.who === 'you'
										? withConnectOauthOrg(
												connection.lastAuthFailure.reconnectHref,
												orgSlug,
											)
										: buildConnectOauthHref({
												orgSlug,
												name: connectionRef.name,
												appSlug: connection?.platform
													? undefined
													: (connection?.appSlug ?? selectedApp.slug),
											})
								const disconnectConfirmation = getDisconnectConfirmation(
									connectionRef.name,
								)
								const confirmingDisconnect = disconnectConfirmation.armed
								const disconnectLabel = connectionLabel(
									connection ?? connectionRef,
								)
								return (
									<article
										key={connectionRef.name}
										aria-label={disconnectLabel}
										data-testid="integration-connection"
										data-managed={managed ? 'true' : undefined}
										{...css(
											managed ? managedConnectionCardCss : connectionCardCss,
										)}
									>
										<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
											<span {...css(connectionNameCss)}>
												{connection
													? integrationDisplayName(connection)
													: connectionRef.accountLabel?.trim() ||
														connectionRef.name}
											</span>
											<p {...css(descriptionCss, { '--margin': 0 })}>
												<code>{connectionRef.name}</code>
												{' · '}
												{status}
												{connection
													? ` · ${formatOauthScopeSummary({
															selectedCount:
																connection.authorization?.scopes.length ?? 0,
															menuCount: resolveOauthScopeMenu({
																allowedScopes: connection.platformAllowedScopes,
																selectedScopes:
																	connection.authorization?.scopes,
															}).length,
														})}`
													: ''}
												{connection
													? ` · ${
															connection.usageMode === 'packages'
																? 'Specific packages'
																: 'Any context'
														}`
													: ''}
											</p>
											{connection?.lastAuthFailure ? (
												<p
													{...css(
														getAccentCalloutCss({
															accentColor:
																connection.lastAuthFailure.who === 'you'
																	? colors.danger
																	: colors.border,
														}),
														{
															'--margin': 0,
															'--padding': spacing.sm,
															'--color': colors.textMuted,
															'--font-size': '0.95rem',
															'--line-height': 1.5,
														},
													)}
												>
													{connection.lastAuthFailure.why}
												</p>
											) : null}
										</div>
										{managed && connection ? (
											<ConnectionUsageForm
												connection={connection}
												draft={usageDraftFor(connection)}
												saving={usageSavingName === connection.name}
												onDraftChange={(draft) =>
													setUsageDraft(connection.name, draft)
												}
												onSave={() => void submitUsage(connection)}
											/>
										) : null}
										<div
											{...css({
												'--display': 'flex',
												'--flex-wrap': 'wrap',
												'--gap': spacing.xs,
											})}
										>
											{managed ? (
												<>
													{showReconnect ? (
														<Button
															href={connectHref}
															variant="primary"
															{...css({
																'--display': 'inline-flex',
																'--text-decoration': 'none',
															})}
														>
															{connectActionLabel(status)}
														</Button>
													) : null}
													{orgSlug ? (
														<Button
															href={credentialsConnectionsHref(
																orgSlug,
																connectionRef.name,
															)}
															variant="secondary"
														>
															Open in Credentials
														</Button>
													) : null}
													<Button
														type="button"
														data-testid="disconnect-connection"
														aria-label={
															confirmingDisconnect
																? `Confirm disconnect ${disconnectLabel}`
																: `Disconnect ${disconnectLabel}`
														}
														title={
															confirmingDisconnect
																? `Click again to disconnect ${disconnectLabel}`
																: `Disconnect ${disconnectLabel}`
														}
														variant="danger"
														onBlur={disconnectConfirmation.reset}
														onClick={() => {
															if (disconnectConfirmation.armed)
																void startDisconnect(
																	connection ?? connectionRef,
																)
															else disconnectConfirmation.arm()
														}}
													>
														{confirmingDisconnect
															? 'Confirm disconnect'
															: 'Disconnect'}
													</Button>
													<RecordCloseAction
														href={buildIntegrationHref(
															selectedApp,
															currentSearch,
															currentHref,
														)}
														ariaLabel={`Close ${disconnectLabel}`}
													/>
												</>
											) : (
												<Button
													href={integrationsRoute.buildDetailHref(
														connectionRef.name,
														currentSearch,
														currentHref,
													)}
													resetScroll={false}
													aria-label={`Manage connection ${disconnectLabel}`}
													variant="secondary"
												>
													Manage connection
												</Button>
											)}
										</div>
									</article>
								)
							})}
							<AddAccountForm
								slug={selectedApp.slug}
								platform={selectedApp.platform === true}
								existingNames={[
									...integrations.map((entry) => entry.name),
									...apps.map((app) => app.slug),
								]}
								open={isAddAccountFormOpen(currentHref)}
								openHref={buildAddAccountHref(currentHref)}
							/>
						</div>
					)}
				</section>
			) : null}

			{canWriteShared &&
				renderAdvancedDetails(
					<>
						<section {...css(detailGridCss)}>
							{renderIntegrationDetail('Provider', selectedApp.provider)}
							{renderIntegrationDetail('Slug', selectedApp.slug)}
							{renderIntegrationDetail(
								'Label',
								formatOptional(selectedApp.label),
							)}
							{renderIntegrationDetail('Client ID', selectedApp.clientId)}
							{renderIntegrationDetail(
								'Client secret',
								selectedApp.hasClientSecret ? 'Stored' : 'None',
							)}
							{renderIntegrationDetail('Token URL', selectedApp.tokenUrl)}
							{renderIntegrationDetail(
								'Authorize URL',
								formatOptional(selectedApp.authorizeUrl),
							)}
							{renderIntegrationDetail(
								'API base URL',
								formatOptional(selectedApp.apiBaseUrl),
							)}
							{renderIntegrationDetail('Flow', selectedApp.flow)}
							{renderIntegrationDetail(
								'PKCE',
								selectedApp.usePkce == null
									? selectedApp.flow === 'pkce'
										? 'Default on'
										: 'Default off'
									: selectedApp.usePkce
										? 'Enabled'
										: 'Disabled',
							)}
							{renderIntegrationDetail(
								'Token exchange style',
								formatOptional(selectedApp.tokenExchangeStyle),
							)}
							{renderIntegrationDetail(
								'Created',
								formatTimestamp(selectedApp.createdAt),
							)}
							{renderIntegrationDetail(
								'Updated',
								formatTimestamp(selectedApp.updatedAt),
							)}
						</section>
						{managedConnection ? (
							<section {...css(insetCardCss, stackCss('sm'))}>
								<h3 {...css(sectionTitleCss)}>Selected connection</h3>
								<div {...css(detailGridCss)}>
									{renderIntegrationDetail(
										'Connection key',
										managedConnection.name,
									)}
									{renderIntegrationDetail(
										'Requested scopes',
										formatList(managedConnection.authorization?.scopes),
									)}
									{renderIntegrationDetail(
										'Granted scopes',
										formatGrantedScopesDetail(managedConnection.grantedScopes),
									)}
									{managedConnection.platformAllowedScopes &&
									managedConnection.platformAllowedScopes.length > 0
										? renderIntegrationDetail(
												'Available scopes',
												formatList(managedConnection.platformAllowedScopes),
											)
										: null}
									{renderIntegrationDetail(
										'Required hosts',
										formatList(managedConnection.requiredHosts),
									)}
								</div>
								{managedConnection.grantedScopes &&
								formatScopeGrantNotice({
									granted: managedConnection.grantedScopes.scopes,
									missing: managedConnection.grantedScopes.missing,
									extra: managedConnection.grantedScopes.extra,
								}) ? (
									<p
										{...css(descriptionCss)}
										data-testid="integration-scope-grant-mismatch"
									>
										{formatScopeGrantNotice({
											granted: managedConnection.grantedScopes.scopes,
											missing: managedConnection.grantedScopes.missing,
											extra: managedConnection.grantedScopes.extra,
										})}{' '}
										Reconnect to request the current list again.
									</p>
								) : null}
								<p {...css(descriptionCss)}>
									Need different access? Copy this prompt for your agent. It
									explains how to add or remove scopes on this connection and
									reconnect so the token matches.
								</p>
								<CopyTextButton
									value={buildChangeIntegrationScopesPrompt({
										name: managedConnection.name,
										platform: managedConnection.platform === true,
										currentScopes: managedConnection.authorization?.scopes,
										allowedScopes: managedConnection.platformAllowedScopes,
										orgSlug,
									})}
									idleLabel="Copy scope prompt"
									variant="ghost"
									size="sm"
								/>
							</section>
						) : null}
						{isBuiltInApp(selectedApp) ? null : (
							<section {...css(insetCardCss, stackCss('sm'))}>
								<h3 {...css(sectionTitleCss)}>Rotate client credentials</h3>
								<p {...css(descriptionCss)}>
									Rotating credentials updates this shared registration once.
									Every connection below will use the new client id and client
									secret on the next authorize or token exchange.
								</p>
								{selectedApp.connections.length > 0 ? (
									<ul
										{...css({
											'--margin': 0,
											'--padding-left': spacing.lg,
											'--display': 'grid',
											'--gap': spacing.xs,
											'--color': colors.text,
										})}
									>
										{selectedApp.connections.map((connection) => (
											<li key={`rotate-${connection.name}`}>
												{connection.accountLabel?.trim() || connection.name} (
												<code>{connection.name}</code>)
											</li>
										))}
									</ul>
								) : (
									<p {...css(descriptionCss)}>
										No connections currently share these credentials.
									</p>
								)}
								<RotateCredentialsForm
									app={selectedApp}
									onRotated={onRotated}
								/>
							</section>
						)}
					</>,
				)}
		</section>
	)
}
