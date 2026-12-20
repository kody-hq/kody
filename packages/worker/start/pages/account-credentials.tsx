import { css } from '@tokenami/css'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'

import { useState } from 'react'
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

import { useRouter } from '@tanstack/react-router'
import { Combobox, type ComboboxOption } from '../components/combobox.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { renderCredentialDetail } from './account-credential-detail.tsx'
import { renderVaultCredentialDetail } from './account-credential-vault-detail.tsx'
import {
	credentialManageHref,
	credentialsRoute,
} from '#client/routes/account-credentials-shared.ts'
import { RecordTableSearch, RecordTableSelect } from './record-table.tsx'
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
	filterCredentialList,
	readCredentialListFilters,
	writeCredentialListQuery,
} from '#universal/credentials-list.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import {
	colors,
	layoutMaxWidths,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
const [rowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md)',
	'--color': 'var(--color_text)',
	'--border-bottom': '1px solid var(--color_border-subtle)',
	'--text-decoration': 'none',
	'--{&:hover,&:focus-visible}_background': 'var(--color_primary-softest)',
	'--{&:hover,&:focus-visible}_color': 'var(--color_primary-text)',
	'--container-520_gap': 'var(--space_sm)',
	'--container-520_padding-inline': 'var(--space_xs)',
})()
const secondaryCss = {
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
	'--overflow-wrap': 'anywhere',
} as const
function LocalReadsBadge(props: {
	badge: CredentialLocalReadBadge | undefined
}) {
	if (!props.badge) return null
	return (
		<span
			{...css({ '--margin-left': spacing.xs, '--color': colors.textMuted })}
			title={
				props.badge.lastReadAt
					? `Last local read ${new Date(props.badge.lastReadAt).toLocaleString()}`
					: 'Never read locally'
			}
			data-testid="local-reads-badge"
		>
			· Copying to a computer is on
		</span>
	)
}
const packageFilterSlotCss = {
	'--flex': '0 1 15rem',
	'--min-width': '9rem',
	'--container-620_flex': '1 1 100%',
}
const headerActionsCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
} as const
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
			{...css({
				'--display': 'grid',
				'--justify-items': 'start',
				'--gap': spacing.sm,
			})}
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
	const [packageFilterOpen, setPackageFilterOpen] = useState(false)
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
	const [filtersOpen, setFiltersOpen] = useState(false)
	const oauthAppSlug =
		selectedDetail?.memberOAuthAppSlug ?? selectedDetail?.pinned?.appSlug
	if (selectedItem || selectedProvider) {
		return (
			<AccountManagementShell
				layout="detail"
				maxWidth={layoutMaxWidths.narrow}
				currentHref={currentHref}
			>
				<div
					key={selectedId}
					{...css({ '--min-width': '0', '--overflow-wrap': 'anywhere' })}
				>
					<SiteLink
						href={credentialsRoute.buildListHref(search, currentHref)}
						{...css({
							'--display': 'inline-flex',
							'--align-items': 'center',
							'--gap': spacing.xs,
							'--color': colors.textMuted,
							'--font-size': typography.fontSize.sm,
							'--margin-bottom': spacing.lg,
						})}
					>
						{renderIcon('chevron-left')} Back to credentials
					</SiteLink>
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
	return (
		<AccountManagementShell
			layout="detail"
			maxWidth="58rem"
			currentHref={currentHref}
		>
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
			{selectedMissing
				? renderCredentialsError({
						orgSlug,
						message:
							'That credential was not found in this org. It may have been deleted, or it belongs to another org.',
						pageUrl,
					})
				: null}
			<section
				aria-label="Credentials"
				{...css({ '--container-type': 'inline-size', '--min-width': '0' })}
			>
				<div {...css(headerActionsCss)}>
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
						aria-expanded={filtersOpen}
						onClick={() => setFiltersOpen(!filtersOpen)}
					>
						{renderIcon('filter')} Filters
						{filterCount ? ` (${filterCount})` : ''}
					</Button>
					{filteredList ? (
						<Button
							variant="ghost"
							type="button"
							onClick={() => updateFilters(() => ({}))}
						>
							Clear all
						</Button>
					) : null}
				</div>
				{filtersOpen ? (
					<div {...css(headerActionsCss, { '--margin-top': spacing.sm })}>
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
							<span {...css(packageFilterSlotCss)}>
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
				<div
					{...css({
						'--margin-top': spacing.lg,
						'--border-top': `1px solid ${colors.borderSubtle}`,
					})}
				>
					{empty ? (
						<div
							{...css({
								'--display': 'grid',
								'--justify-items': 'start',
								'--gap': spacing.md,
								'--padding-block': spacing.lg,
							})}
						>
							<strong>Connect your first service</strong>
							<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
								Sign in to a service or add a key to let Kody connect for you.
							</p>
							<div {...css(headerActionsCss)}>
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
					) : !shown.length && !shownProviders.length ? (
						<p role="status">No credentials match your search or filters.</p>
					) : null}
					{shown.map((credential) => (
						<SiteLink
							key={credential.id}
							href={credentialsRoute.buildDetailHref(
								credential.id,
								search,
								currentHref,
							)}
							className={rowClass}
						>
							<span
								{...css({
									'--display': 'grid',
									'--place-items': 'center',
									'--width': '2.4rem',
									'--height': '2.4rem',
									'--flex-shrink': 0,
									'--border-radius': radius.md,
									'--background': colors.primarySoftest,
									'--color': colors.primaryText,
								})}
							>
								{renderIcon(credentialIcons[credential.kind], {
									size: '1.15rem',
								})}
							</span>
							<span
								{...css({
									'--display': 'grid',
									'--gap': spacing.xs,
									'--flex': 1,
									'--min-width': '0',
								})}
							>
								<strong {...css({ '--overflow-wrap': 'anywhere' })}>
									{credential.name}
								</strong>
								<span {...css(secondaryCss)}>
									{[
										kindCellLabel(credential),
										teamOrg ? scopeLabel(credential) : null,
										credential.hosts.length
											? hostsLabel(credential.hosts)
											: null,
										credential.packageId
											? (packagesById.get(credential.packageId)?.kodyId ??
												credential.packageId)
											: credential.lockedToPackageIds.length
												? formatAccessBadge(
														credential.lockedToPackageIds.length,
													)
												: null,
									]
										.filter(Boolean)
										.join(' · ')}
									<LocalReadsBadge
										badge={payload.localReadBadges?.[credential.id]}
									/>
								</span>
							</span>
							<CredentialStatus credential={credential} />
							{renderIcon('chevron-right')}
						</SiteLink>
					))}
				</div>
				{shownProviders.length ? (
					<AccountManagementPanel title="Custom secret providers">
						{shownProviders.map((binding) => (
							<SiteLink
								key={binding.id}
								href={credentialsRoute.buildDetailHref(
									binding.id,
									search,
									currentHref,
								)}
								className={rowClass}
							>
								{renderIcon('lock')}
								<span {...css({ '--flex': 1, '--overflow-wrap': 'anywhere' })}>
									<strong>{binding.provider ?? binding.providerId}</strong>
									<LocalReadsBadge
										badge={payload.localReadBadges?.[binding.id]}
									/>
									<span {...css(secondaryCss, { '--display': 'block' })}>
										Unlocked by {binding.doorSecretName} in{' '}
										{packagesById.get(binding.packageId)?.kodyId ?? 'a package'}
									</span>
								</span>
								{renderIcon('chevron-right')}
							</SiteLink>
						))}
					</AccountManagementPanel>
				) : null}
			</section>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.lg,
					'--font-size': typography.fontSize.sm,
					'--{&_a}_color': colors.textMuted,
				})}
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
