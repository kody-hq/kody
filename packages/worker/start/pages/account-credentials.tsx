/** @jsxImportSource @emotion/react */
import { PendingPlatformSignIns } from './pending-platform-sign-ins.tsx'
import { renderBreakableName } from '../components/breakable-name.tsx'
import { RecordBackLink, useListState } from './record-navigation.tsx'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { layoutMaxWidths } from '#universal/styles/style-primitives.ts'
import { updateProviderDefault } from '#start/server/provider-default'
import { Select } from '../components/input.tsx'
import { useCredentialMutation } from '../credential-mutation.ts'
import { useQuery } from '@tanstack/react-query'
import { SiteLink } from '../components/site-link.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	CredentialStatus,
	credentialTypeLabel,
	credentialIcons,
} from './credential-presentation.tsx'
import { Button } from '../components/button.tsx'
import { formatAccessBadge } from '../components/allowed-packages-state.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	credentialPackageChoicesQuery,
	validateCredentialSearch,
} from '../credentials-query.ts'
import { docHref } from '#universal/docs-nav.ts'

import { css } from '@emotion/react'
import { useRouter } from '@tanstack/react-router'
import { Combobox, type ComboboxOption } from '../components/combobox.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { renderCredentialDetail } from './account-credential-detail.tsx'
import { renderVaultCredentialDetail } from './account-credential-vault-detail.tsx'
import {
	credentialManageHref,
	credentialsRoute,
} from '#client/routes/account-credentials-shared.ts'
import {
	RecordTable,
	RecordTableSearch,
	RecordTableSelect,
	type RecordTableColumn,
	type RecordTableRow,
} from './record-table.tsx'
import type { ContextAction } from '../components/context-menu-surface.tsx'
import { writeClipboardText } from '#client/clipboard.ts'
import { toast } from '#client/toast.ts'
import {
	type CredentialListFilters,
	type CredentialListItem,
	orgCredentialCreatePath,
	buildCredentialCreateHref,
	credentialKinds,
	isCredentialKind,
} from '#universal/credential-contracts.ts'
import {
	type AccountCredentialsResponse,
	type CredentialLocalReadBadge,
	type CredentialProviderBindingItem,
	credentialStatusLabel,
	filterCredentialList,
	readCredentialListFilters,
	writeCredentialListQuery,
} from '#universal/credentials-list.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
const nameCellCss = css({
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	minWidth: 0,
	'& svg': { flexShrink: 0, color: colors.textMuted },
})
function LocalReadsBadge(props: {
	badge: CredentialLocalReadBadge | undefined
}) {
	if (!props.badge) return null
	return (
		<span
			css={{ display: 'block', color: colors.textMuted }}
			title={
				props.badge.lastReadAt
					? `Last local read ${new Date(props.badge.lastReadAt).toLocaleString()}`
					: 'Never read locally'
			}
			data-testid="local-reads-badge"
		>
			Copying to a computer is on
		</span>
	)
}
const packageFilterSlotCss = {
	flex: '0 1 15rem',
	minWidth: '9rem',
	'@container (max-width: 620px)': { flex: '1 1 100%' },
}
const headerActionsCss = css({
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.sm,
})
function credentialsAgentPrompt(input: { pageUrl: string; message: string }) {
	return [
		`I opened my credentials on Kody: ${input.pageUrl}`,
		`Kody said: ${input.message}`,
		'Help me find out why. Do not ask me to paste any credential value into chat.',
	].join('\n')
}
function renderCredentialsError(input: {
	pageUrl: string
	message: string
	orgSlug: string
}) {
	return (
		<div
			data-testid="credentials-error"
			css={{ display: 'grid', justifyItems: 'start', gap: spacing.sm }}
		>
			<AccountManagementMessage tone="error">
				{input.message}
			</AccountManagementMessage>
			<CopyTextButton
				value={orgScopedAgentPrompt(
					credentialsAgentPrompt(input),
					input.orgSlug,
				)}
				idleLabel="Copy prompt for your agent"
				variant="ghost"
				size="sm"
			/>
		</div>
	)
}
function scopeLabel(credential: CredentialListItem) {
	return credential.scope === 'personal' ? 'Personal' : 'Org'
}
/** The kind, with its provider when that adds something. */
function kindCellLabel(credential: CredentialListItem) {
	const kind = credentialTypeLabel(credential.kind)
	const provider = credential.provider
	return provider && provider !== credential.name
		? `${kind} · ${provider}`
		: kind
}
async function copyText(value: string, copied: string) {
	try {
		await writeClipboardText(value)
		toast.success(copied)
	} catch {
		toast.error('Could not copy. Try again.')
	}
}
function hostsLabel(hosts: ReadonlyArray<string>) {
	if (hosts.length === 0) return '—'
	const [first, ...rest] = hosts
	return rest.length > 0 ? `${first} +${rest.length}` : (first ?? '—')
}
/**
 * Vault bindings are not a credential kind, so kind, owner, and package-scope
 * filters hide them; a chosen package keeps the vault it unlocks.
 */
function filterProviderBindings(
	providers: ReadonlyArray<CredentialProviderBindingItem>,
	filters: CredentialListFilters,
) {
	if (
		filters.kinds?.length ||
		filters.scope ||
		filters.packageScoped !== undefined ||
		filters.locked === true
	) {
		return []
	}
	const query = filters.q?.toLowerCase() ?? ''
	return providers.filter(
		(binding) =>
			(typeof filters.locked !== 'string' ||
				binding.packageId === filters.locked) &&
			(!query ||
				[binding.providerId, binding.provider ?? ''].some((text) =>
					text.toLowerCase().includes(query),
				)),
	)
}
const packageScopeOptions = ['any', 'scoped', 'unscoped', 'locked'] as const
type PackageScopeOption = (typeof packageScopeOptions)[number]
function packageScopeOption(
	filters: CredentialListFilters,
): PackageScopeOption {
	if (filters.packageScoped === true) return 'scoped'
	if (filters.packageScoped === false) return 'unscoped'
	if (filters.locked === true) return 'locked'
	return 'any'
}
/** Package-scope choice as filters. A chosen package (`locked: id`) stays. */
function packageScopeFilters(
	option: PackageScopeOption,
	current: CredentialListFilters,
): CredentialListFilters {
	const lockedPackage =
		typeof current.locked === 'string' ? current.locked : undefined
	switch (option) {
		case 'any':
			return { ...current, packageScoped: undefined, locked: lockedPackage }
		case 'scoped':
			return { ...current, packageScoped: true, locked: lockedPackage }
		case 'unscoped':
			return { ...current, packageScoped: false, locked: lockedPackage }
		case 'locked':
			return { ...current, packageScoped: undefined, locked: true }
		default: {
			const exhaustive: never = option
			return exhaustive
		}
	}
}
function isPackageScopeOption(value: string): value is PackageScopeOption {
	return (packageScopeOptions as ReadonlyArray<string>).includes(value)
}

/**
 * `/@slug/-/credentials`: every credential the org holds, whatever its kind
 * (Key, OAuth, MCP server, URL, login, signing, vault), in one searchable
 * list. Metadata only; values never reach this page.
 */
function ProviderDefaults({
	payload,
}: {
	payload: AccountCredentialsResponse
}) {
	const orgSlug = payload.orgSlug
	const save = useCredentialMutation(
		{ orgSlug },
		({
			provider,
			credentialId,
		}: {
			provider: string
			credentialId: string | null
		}) => updateProviderDefault({ data: { orgSlug, provider, credentialId } }),
	)
	const defaults = new Map(
		payload.providerDefaults?.map((item) => [item.provider, item.credentialId]),
	)
	const choices = new Map<string, Array<CredentialListItem>>()
	for (const provider of defaults.keys()) choices.set(provider, [])
	for (const item of payload.credentials) {
		if (
			!item.provider ||
			item.packageId ||
			item.status !== 'ok' ||
			(item.kind === 'mcp' && item.scope === 'personal')
		)
			continue
		const list = choices.get(item.provider) ?? []
		list.push(item)
		choices.set(item.provider, list)
	}
	if (!choices.size) return null
	return (
		<details>
			<summary>Your provider defaults</summary>
			<p>
				These choices apply only to you in this workspace. Changes affect future
				runs of your jobs, subscriptions and webhooks. Explicit choices,
				previous automatic picks and package keys take priority.
			</p>
			<div css={css({ display: 'grid', gap: spacing.md, maxWidth: 480 })}>
				{[...choices].map(([provider, items]) => {
					const current = defaults.get(provider)
					return (
						<label
							key={provider}
							css={css({ display: 'grid', gap: spacing.xs })}
						>
							{provider}
							<Select
								disabled={save.isPending}
								value={current ?? ''}
								onChange={(event) =>
									save.mutate({
										provider,
										credentialId: event.target.value || null,
									})
								}
							>
								<option value="">No default</option>
								{current && !items.some((item) => item.id === current) ? (
									<option value={current} disabled>
										Unavailable. Choose another credential or clear this
										default.
									</option>
								) : null}
								{items.map((item) => (
									<option key={item.id} value={item.id}>
										{item.name} ({scopeLabel(item)})
									</option>
								))}
							</Select>
						</label>
					)
				})}
			</div>
			{save.isError ? (
				<p role="alert">
					Could not save this default. Refresh and choose an available
					credential.
				</p>
			) : null}
		</details>
	)
}

export function AccountCredentialsRoute({
	payload,
	currentHref,
	selectedId,
}: {
	payload: AccountCredentialsResponse
	selectedId: string | null
	currentHref: string
}) {
	const router = useRouter()
	const { pageLocation, actorKey } = useMatchedPageScope()
	const [packageFilterOpen, setPackageFilterOpen] = useListState(
		'credentials:package-filter',
		false,
	)
	const packageChoices = useQuery({
		...credentialPackageChoicesQuery(actorKey, { orgSlug: payload.orgSlug }),
		enabled: packageFilterOpen,
	})
	function readFilters(search: Record<string, unknown>) {
		const params = new URLSearchParams()
		for (const [key, value] of Object.entries(search)) {
			for (const item of Array.isArray(value) ? value : [value]) {
				if (item !== undefined && item !== null)
					params.append(key, String(item))
			}
		}
		return readCredentialListFilters(params)
	}
	function updateFilters(
		next: (current: CredentialListFilters) => CredentialListFilters,
	) {
		const matchedUrl = pageLocation
		const pathname: string = matchedUrl.pathname
		const samePage = router.latestLocation.pathname === matchedUrl.pathname
		return router.navigate({
			to: pathname,
			replace: true,
			resetScroll: false,
			search: (previous: Record<string, unknown>) => {
				// Consecutive edits compose before navigation commits, but a retained
				// toolbar cannot inherit another page's pending search or organization.
				const search: Record<string, unknown> = samePage
					? { ...previous }
					: { ...router.options.parseSearch!(matchedUrl.searchStr) }
				const params = new URLSearchParams()
				writeCredentialListQuery(
					params,
					next({
						...readFilters(search),
						q: typeof search.q === 'string' ? search.q : undefined,
					}),
				)
				for (const key of ['q', 'kind', 'scope', 'packageScoped', 'locked']) {
					const values = params.getAll(key)
					if (!values.length) delete search[key]
					else search[key] = values.length === 1 ? values[0] : values
				}
				return search
			},
		})
	}

	const pageUrl =
		typeof window === 'undefined'
			? currentHref
			: new URL(currentHref, window.location.origin).href
	const credentials = payload?.credentials ?? []
	const packages = payload?.packages ?? []
	const packagesById = new Map(packages.map((pkg) => [pkg.id, pkg]))
	const filters = readFilters(pageLocation.search)

	const orgSlug = payload?.orgSlug ?? ''
	const teamOrg = payload?.teamOrg ?? false
	const search = pageLocation.searchStr
	const selectedItem =
		credentials.find((item) => item.id === selectedId) ?? null
	const selectedDetail =
		payload?.selected && payload.selected.id === selectedId
			? payload.selected
			: null
	const personalOrgSlug = payload?.personalOrgSlug ?? null

	const selectedProvider = selectedItem
		? null
		: ((payload?.providers ?? []).find(
				(binding) => binding.id === selectedId,
			) ?? null)
	const selectedMissing =
		selectedId !== null && !selectedItem && !selectedProvider
	const [filtersOpen, setFiltersOpen] = useListState(
		'credentials:filters',
		false,
	)
	const oauthAppSlug =
		selectedDetail?.memberOAuthAppSlug ?? selectedDetail?.pinned?.appSlug
	if (selectedItem || selectedProvider) {
		return (
			<AccountManagementShell
				layout="detail"
				maxWidth={layoutMaxWidths.narrow}
				currentHref={currentHref}
			>
				<div key={selectedId} css={{ minWidth: 0, overflowWrap: 'anywhere' }}>
					<RecordBackLink
						href={credentialsRoute.buildListHref(search, currentHref)}
						css={{ marginBottom: spacing.lg }}
					>
						Back to credentials
					</RecordBackLink>
					{selectedItem
						? renderCredentialDetail({
								credential: selectedItem,
								detail: selectedDetail,
								directGrants: payload?.selectedDirectGrants,
								manageHref: oauthAppSlug
									? orgResourcePath(
											orgSlug,
											'integrations',
											`apps/${encodeURIComponent(oauthAppSlug)}`,
										)
									: credentialManageHref(selectedItem, {
											orgSlug,
											personalOrgSlug,
										}),
								editOrgSlug:
									!selectedDetail?.pinned &&
									selectedItem.scope === 'personal' &&
									personalOrgSlug
										? personalOrgSlug
										: orgSlug,
								listHref: credentialsRoute.buildListHref(search, currentHref),
								teamOrg,
								packagesById,
								packages,
								orgSlug,
								localReads: payload?.selectedLocalReads ?? null,
								localReadsUnavailableFor:
									payload?.selectedLocalReadsUnavailableFor ?? null,
								rawSigning: payload?.selectedRawSigning ?? null,
								rawSigningUnavailableFor:
									payload?.selectedRawSigningUnavailableFor ?? null,
							})
						: selectedProvider
							? renderVaultCredentialDetail({
									binding: selectedProvider,
									directGrants: payload?.selectedDirectGrants,
									localReads: payload?.selectedLocalReads ?? null,
									localReadsUnavailableFor:
										payload?.selectedLocalReadsUnavailableFor ?? null,
									packageName:
										packagesById.get(selectedProvider.packageId)?.kodyId ??
										'a package',
									orgSlug,
								})
							: null}
				</div>
			</AccountManagementShell>
		)
	}
	const shown = filterCredentialList(credentials, filters)
	const lockedPackageId =
		typeof filters.locked === 'string' ? filters.locked : ''
	const shownProviders = filterProviderBindings(
		payload?.providers ?? [],
		filters,
	)

	const packageOptions: Array<ComboboxOption> = [
		{ id: '', label: 'Any package' },
		...(packageChoices.isError
			? packages
			: (packageChoices.data ?? packages)
		).map((pkg) => ({
			id: pkg.id,
			label: pkg.kodyId,
			keywords: [pkg.id, pkg.name],
		})),
	]
	if (
		lockedPackageId &&
		!packageOptions.some((option) => option.id === lockedPackageId)
	) {
		packageOptions.push({ id: lockedPackageId, label: lockedPackageId })
	}

	const filterCount = [
		filters.kinds?.length,
		filters.scope,
		filters.packageScoped !== undefined,
		filters.locked,
	].filter(Boolean).length
	const filteredList = Boolean(filterCount || filters.q)
	const empty = !credentials.length && !payload.providers?.length
	// The MCP view with no servers is an empty collection, not a filter miss:
	// removing the last server lands here.
	const noMcpServers =
		filterCount === 1 &&
		!filters.q &&
		filters.kinds?.length === 1 &&
		filters.kinds[0] === 'mcp' &&
		!credentials.some((credential) => credential.kind === 'mcp')
	const packageName = (id: string) => packagesById.get(id)?.kodyId ?? id
	function accessLabel(credential: CredentialListItem) {
		if (credential.packageId) return packageName(credential.packageId)
		const [first, ...rest] = credential.lockedToPackageIds
		if (!first) return '—'
		return rest.length ? formatAccessBadge(rest.length + 1) : packageName(first)
	}
	const columns: Array<RecordTableColumn> = [
		{ key: 'name', label: 'Name', primary: true, width: '30%' },
		{ key: 'type', label: 'Type' },
		...(teamOrg ? [{ key: 'owner', label: 'Owner' }] : []),
		{ key: 'site', label: 'Site' },
		{ key: 'access', label: 'Packages' },
		{ key: 'status', label: 'Status' },
	]
	const rows: Array<RecordTableRow> = [
		...shown.map((credential) => {
			const site = hostsLabel(credential.hosts)
			const access = accessLabel(credential)
			return {
				id: credential.id,
				href: credentialsRoute.buildDetailHref(
					credential.id,
					search,
					currentHref,
				),
				values: {
					name: credential.name,
					type: kindCellLabel(credential),
					owner: scopeLabel(credential),
					site,
					access,
					status: credentialStatusLabel(credential),
				},
				cells: {
					name: (
						<span css={nameCellCss}>
							{renderIcon(credentialIcons[credential.kind], { size: '1rem' })}
							<span css={{ minWidth: 0, overflowWrap: 'anywhere' }}>
								{renderBreakableName(credential.name)}
							</span>
						</span>
					),
					type: kindCellLabel(credential),
					owner: scopeLabel(credential),
					site: <span title={credential.hosts.join(', ')}>{site}</span>,
					access: (
						<>
							{access}
							<LocalReadsBadge
								badge={payload.localReadBadges?.[credential.id]}
							/>
						</>
					),
					status: <CredentialStatus credential={credential} />,
				},
			}
		}),
		...shownProviders.map((binding) => {
			const name = binding.provider ?? binding.providerId
			const access = packagesById.get(binding.packageId)?.kodyId ?? 'a package'
			return {
				id: binding.id,
				href: credentialsRoute.buildDetailHref(binding.id, search, currentHref),
				values: { name, type: 'Secret provider', access },
				cells: {
					name: (
						<span css={nameCellCss}>
							{renderIcon('lock', { size: '1rem' })}
							<span css={{ minWidth: 0, overflowWrap: 'anywhere' }}>
								{name}
							</span>
						</span>
					),
					type: 'Secret provider',
					owner: '—',
					site: '—',
					access: (
						<>
							Unlocked by {binding.doorSecretName} in {access}
							<LocalReadsBadge badge={payload.localReadBadges?.[binding.id]} />
						</>
					),
					status: '—',
				},
			}
		}),
	]
	function rowActions(row: RecordTableRow): Array<ContextAction> {
		const credential = shown.find((item) => item.id === row.id)
		if (!credential) return []
		const site = credential.hosts[0]
		return [
			...(credential.kind === 'mcp'
				? [
						{
							id: 'manage',
							label: 'Manage server',
							run: () =>
								router.navigate({
									to: credentialManageHref(credential, {
										orgSlug,
										personalOrgSlug,
									}),
								}),
						},
					]
				: []),
			{
				id: 'copy-name',
				label: 'Copy name',
				run: () => copyText(credential.name, 'Name copied.'),
			},
			...(site
				? [
						{
							id: 'copy-site',
							label: credential.hosts.length > 1 ? 'Copy sites' : 'Copy site',
							run: () =>
								copyText(
									credential.hosts.join('\n'),
									credential.hosts.length > 1
										? 'Sites copied.'
										: 'Site copied.',
								),
						},
					]
				: []),
		]
	}
	return (
		<AccountManagementShell layout="list" currentHref={currentHref}>
			<AccountPageHeader
				entity="credentials"
				title="Credentials"
				description="Manage the accounts and keys Kody uses to connect to your services."
				currentHref={currentHref}
				actions={
					!empty && orgSlug ? (
						<Button href={orgCredentialCreatePath(orgSlug)}>
							Add credential
						</Button>
					) : null
				}
			/>
			<ProviderDefaults payload={payload} />
			<PendingPlatformSignIns actorKey={actorKey} orgSlug={orgSlug} />
			{selectedMissing
				? renderCredentialsError({
						orgSlug,
						message:
							'That credential was not found in this org. It may have been deleted, or it belongs to another org.',
						pageUrl,
					})
				: null}
			<RecordTable
				ariaLabel="Credentials"
				scrollHeight="none"
				stackWhenNarrow
				columns={columns}
				rows={rows}
				rowActions={rowActions}
				dataControls={{
					pageSize: false,
					visibilityKey: 'credentials',
					exportName: 'credentials',
				}}
				countLabel={`${rows.length} of ${credentials.length + (payload.providers?.length ?? 0)}`}
				emptyLabel={
					noMcpServers
						? 'No MCP servers yet. Connect one to use its tools as kody.mcp capabilities.'
						: 'No credentials match your search or filters.'
				}
				emptyAction={
					noMcpServers ? (
						<Button
							href={buildCredentialCreateHref({ orgSlug, kind: 'mcp' })}
							variant="secondary"
							size="sm"
							data-testid="credentials-mcp-empty-connect"
						>
							Connect a remote MCP server
						</Button>
					) : undefined
				}
				emptyContent={
					empty ? (
						<div
							css={{
								display: 'grid',
								justifyItems: 'start',
								gap: spacing.md,
								padding: spacing.lg,
							}}
						>
							<strong>Connect your first service</strong>
							<p css={{ margin: 0, color: colors.textMuted }}>
								Sign in to a service or add a key to let Kody connect for you.
							</p>
							<div css={headerActionsCss}>
								<Button
									href={orgCredentialCreatePath(orgSlug)}
									variant="primary"
									data-testid="credentials-empty-add"
								>
									Add credential
								</Button>
								<Button
									href={buildCredentialCreateHref({ orgSlug, kind: 'mcp' })}
									variant="secondary"
									data-testid="credentials-empty-connect-mcp"
								>
									Connect a remote MCP server
								</Button>
							</div>
						</div>
					) : undefined
				}
				toolbar={
					<>
						<RecordTableSearch
							label="Search credentials"
							placeholder="Search by name, service, or site"
							value={validateCredentialSearch(pageLocation.search).q ?? ''}
							onInput={(q) =>
								updateFilters((current) => ({
									...current,
									q: q || undefined,
								}))
							}
						/>

						<Button
							type="button"
							variant="secondary"
							size="sm"
							aria-expanded={filtersOpen}
							onClick={() => setFiltersOpen(!filtersOpen)}
						>
							{renderIcon('filter')} Filters
							{filterCount ? ` (${filterCount})` : ''}
						</Button>
						{filteredList ? (
							<Button
								variant="ghost"
								size="sm"
								type="button"
								onClick={() => updateFilters(() => ({}))}
							>
								Clear all
							</Button>
						) : null}
						{filtersOpen ? (
							<div css={[headerActionsCss, { order: 1, flexBasis: '100%' }]}>
								<RecordTableSelect
									label="Filter credentials by kind"
									value={
										filters.kinds?.length === 1
											? (filters.kinds[0] ?? 'all')
											: 'all'
									}
									onChange={(value) =>
										updateFilters((current) => ({
											...current,
											kinds: isCredentialKind(value) ? [value] : undefined,
										}))
									}
								>
									<option value="all">All types</option>
									{credentialKinds.map((kind) => (
										<option key={kind} value={kind}>
											{credentialTypeLabel(kind)}
											{kind === 'oauth'
												? ' (OAuth)'
												: kind === 'mcp'
													? ' (MCP)'
													: ''}
										</option>
									))}
								</RecordTableSelect>
								{teamOrg ? (
									<RecordTableSelect
										label="Filter credentials by owner"
										value={filters.scope ?? 'all'}
										onChange={(value) =>
											updateFilters((current) => ({
												...current,
												scope:
													value === 'org' || value === 'personal'
														? value
														: undefined,
											}))
										}
									>
										<option value="all">Team and personal</option>
										<option value="org">Team</option>
										<option value="personal">Personal</option>
									</RecordTableSelect>
								) : null}
								<RecordTableSelect
									label="Filter credentials by package scope"
									value={packageScopeOption(filters)}
									onChange={(value) =>
										updateFilters((current) =>
											packageScopeFilters(
												isPackageScopeOption(value) ? value : 'any',
												current,
											),
										)
									}
								>
									<option value="any">All access settings</option>
									<option value="scoped">Saved for one package</option>
									<option value="unscoped">Saved to the account</option>
									<option value="locked">Limited to selected packages</option>
								</RecordTableSelect>
								{credentials.length > 0 ||
								shownProviders.length > 0 ||
								lockedPackageId ? (
									<span css={packageFilterSlotCss}>
										<Combobox
											key={`credential-package-filter:${lockedPackageId}`}
											id="credential-package-filter"
											label="Filter credentials locked to a package"
											hideLabel
											placeholder="Any package"
											value={lockedPackageId}
											options={packageOptions}
											onOpenChange={setPackageFilterOpen}
											optionsStatus={
												packageChoices.isError
													? 'Packages could not load.'
													: packageChoices.isFetching && !packageChoices.data
														? 'Loading packages…'
														: undefined
											}
											onChange={(packageId) =>
												updateFilters((current) => ({
													...current,
													locked: packageId || undefined,
												}))
											}
										/>
									</span>
								) : null}
							</div>
						) : null}
					</>
				}
			/>
			<div
				css={{
					display: 'flex',
					flexWrap: 'wrap',
					gap: spacing.lg,
					fontSize: typography.fontSize.sm,
					'& a': {
						color: colors.textMuted,
						'@media (pointer: coarse)': { paddingBlock: spacing.sm },
					},
				}}
			>
				{orgSlug ? (
					<SiteLink href={orgResourcePath(orgSlug, 'secret-providers')}>
						Secret providers
					</SiteLink>
				) : null}
				<SiteLink href={docHref('credentials')}>How credentials work</SiteLink>
			</div>
		</AccountManagementShell>
	)
}
