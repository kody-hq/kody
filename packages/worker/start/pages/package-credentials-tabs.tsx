import { css } from '@tokenami/css'
import { Table } from '../components/table.tsx'
import { TextLink } from '../components/text-link.tsx'
import { AccountManagementPanel } from './account-management-components.tsx'

import type { ReactNode } from 'react'
import {
	type CredentialMappingTarget,
	type CredentialRef,
	type PackageCredentialsEnablementAction,
	type EffectiveCredentialMapping,
	type PackageCredentialNeedView,
	type PackageCredentialsView,
	type PackageTriggerView,
	type StoredCredentialMapping,
	buildCredentialCreateHref,
} from '#universal/credential-contracts.ts'
import { credentialKindLabel } from '#universal/credentials-list.ts'
import {
	credentialRefHref,
	credentialRefLabel,
	describeIncompleteMapping,
	incompleteMappingTab,
	type MappingStatusTone,
	mappingSourceLabel,
	mappingStatusLabel,
	packageCredentialsTabHref,
	packageCredentialsTabLabel,
	type PackageCredentialsTab,
	sortNeedsByAttention,
} from '#universal/package-credentials-page.ts'
import {
	insetCardCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
/** One stored mapping a person may edit: a default layer or a trigger override. */
export type MappingCellInput = {
	target: CredentialMappingTarget
	need: PackageCredentialNeedView
	stored: StoredCredentialMapping | null
	inheritLabel: string
	editable: boolean
	candidates?: ReadonlyArray<CredentialRef>
	clearable?: boolean
	trigger: PackageTriggerView | null
}
type TriggerEnablementActionInput = PackageCredentialsEnablementAction

export type PackageTabContext = {
	orgSlug: string
	username: string
	kodyId: string
	view: PackageCredentialsView
	/** Renders an editable cell; without it, cells are read-only. */
	renderMappingCell?: (input: MappingCellInput) => ReactNode
	setTriggerEnablement?: (input: TriggerEnablementActionInput) => void
	enablementBusyKey?: string | null
	enablementError?: string | null
}
export function renderMappingCell(
	context: PackageTabContext,
	input: MappingCellInput,
) {
	return context.renderMappingCell
		? context.renderMappingCell(input)
		: renderStored(context.orgSlug, input.stored, input.inheritLabel)
}
export const mutedCss = { '--margin': 0, '--color': colors.textMuted }
const listCss = {
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
	'--gap': spacing.sm,
}
export const rowCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'baseline',
	'--gap': spacing.sm,
}
function toneColor(tone: MappingStatusTone) {
	switch (tone) {
		case 'ok':
			return colors.text
		case 'muted':
			return colors.textMuted
		case 'warning':
			return colors.warningText
		case 'danger':
			return colors.danger
		default: {
			const exhaustive: never = tone
			return exhaustive
		}
	}
}
function effectiveSourceLabel(mapping: EffectiveCredentialMapping) {
	if (mapping.status === 'ambiguous') return 'No default selected'
	return mappingSourceLabel(
		mapping.status === 'unbound' ? 'none' : mapping.source,
	)
}
/** Publisher mappings are org defaults, so only package managers can link them. */
function canLinkNeed(
	view: PackageCredentialsView,
	need: Pick<PackageCredentialNeedView, 'supplier'> | undefined,
) {
	return view.package.canManage || need?.supplier !== 'publisher'
}
function hasPossibleMatch(mapping: EffectiveCredentialMapping) {
	return mapping.status === 'unbound' && mapping.candidates.length > 0
}
export function renderStatus(mapping: EffectiveCredentialMapping) {
	const { label, tone } = mappingStatusLabel(mapping.status, {
		hasPossibleMatch: hasPossibleMatch(mapping),
	})
	return renderStatusBadge(label, tone, { mappingStatus: mapping.status })
}
function renderExecutorStatus() {
	return renderStatusBadge('Executor', 'muted', { supplier: 'executor' })
}
function renderStatusBadge(
	label: string,
	tone: MappingStatusTone,
	data: { mappingStatus?: string; supplier?: string },
) {
	return (
		<span
			data-mapping-status={data.mappingStatus}
			data-credential-supplier={data.supplier}
			{...css({
				'--display': 'inline-flex',
				'--padding': `0 ${spacing.sm}`,
				'--border-radius': radius.full,
				'--border': `1px solid ${tone === 'ok' ? colors.border : toneColor(tone)}`,
				'--color': toneColor(tone),
				'--font-size': typography.fontSize.xs,
				'--font-weight': typography.fontWeight.semibold,
				'--white-space': 'nowrap',
			})}
		>
			{label}
		</span>
	)
}
function renderRefs(orgSlug: string, refs: ReadonlyArray<CredentialRef>) {
	if (refs.length === 0) return <span {...css(mutedCss)}>—</span>
	return (
		<span
			{...css({
				'--display': 'inline-flex',
				'--flex-wrap': 'wrap',
				'--gap': spacing.xs,
			})}
		>
			{refs.map((ref, index) => (
				<span key={ref.id}>
					<TextLink tone="prose" href={credentialRefHref(orgSlug, ref)}>
						{credentialRefLabel(ref)}
					</TextLink>
					{index < refs.length - 1 ? ',' : ''}
				</span>
			))}
		</span>
	)
}
/** What a run would use for a need: its refs, or the candidates to pick from. */
export function renderEffective(
	orgSlug: string,
	mapping: EffectiveCredentialMapping,
	/**
	 * Where to link a possible match; omit when the picker is on this page,
	 * null when this viewer cannot link it.
	 */
	pickHref?: string | null,
) {
	switch (mapping.status) {
		case 'ready':
			return renderRefs(orgSlug, mapping.credentials)
		case 'expired':
			if (mapping.credentials.length > 0) {
				return renderRefs(orgSlug, mapping.credentials)
			}
			if (mapping.candidates.length > 0) {
				return (
					<span>
						Expired; one of: {renderRefs(orgSlug, mapping.candidates)}
					</span>
				)
			}
			return <span {...css(mutedCss)}>Expired</span>
		case 'none':
			return <span {...css(mutedCss)}>Nothing, on purpose</span>
		case 'unbound':
			if (mapping.candidates.length > 0) {
				return (
					<span data-testid="mapping-possible-match">
						Not linked yet. Possible match:{' '}
						{renderRefs(orgSlug, mapping.candidates)}
						{pickHref ? (
							<>
								{' '}
								<TextLink href={pickHref}>Link it in Mappings</TextLink>
							</>
						) : pickHref === null ? (
							<span {...css(mutedCss)}> A package manager can link it.</span>
						) : null}
					</span>
				)
			}
			return <span {...css(mutedCss)}>No matching credential</span>
		case 'ambiguous':
			return (
				<span>
					One of: {renderRefs(orgSlug, mapping.candidates)}
					{pickHref ? (
						<>
							{' '}
							<TextLink href={pickHref}>Choose in Default mappings</TextLink>
						</>
					) : pickHref === null ? (
						<span {...css(mutedCss)}> Ask a package manager to choose.</span>
					) : null}
				</span>
			)
		case 'unusable':
			return (
				<span {...css({ '--color': colors.danger })}>
					A mapped credential can no longer be used
				</span>
			)
		default: {
			const exhaustive: never = mapping.status
			return exhaustive
		}
	}
}
export function renderStored(
	orgSlug: string,
	stored: StoredCredentialMapping | null,
	inheritLabel: string,
) {
	if (!stored) return <span {...css(mutedCss)}>{inheritLabel}</span>
	if (stored.credentials.length === 0 && stored.unusableIds.length === 0) {
		return <span {...css(mutedCss)}>None on purpose</span>
	}
	return (
		<span {...css(rowCss)}>
			{renderRefs(orgSlug, stored.credentials)}
			{stored.unusableIds.length > 0 ? (
				<span {...css({ '--color': colors.danger })}>
					({stored.unusableIds.length} can no longer be used)
				</span>
			) : null}
			{stored.updatedBy ? (
				<span {...css(mutedCss)}>set by @{stored.updatedBy.username}</span>
			) : null}
		</span>
	)
}
function needSummary(need: PackageCredentialNeedView) {
	const kind = need.kind ? credentialKindLabel(need.kind) : 'Any kind'
	const parts = [kind, need.provider]
	if (need.multiple) parts.push('several allowed')
	if (need.from) parts.push(`from ${need.from}`)
	if (need.supplier === 'publisher') parts.unshift('Set by the publisher')
	else if (need.supplier === 'executor')
		parts.unshift(need.required ? 'Required' : 'Optional')
	return parts.join(' · ')
}
/** Every incomplete mapping on Credentials; on the other tabs, only the ones that tab fixes. */
export function renderIncomplete(
	context: PackageTabContext,
	currentTab: PackageCredentialsTab,
) {
	const { view } = context
	const needs = new Map(view.needs.map((need) => [need.key, need]))
	const items =
		currentTab === 'credentials'
			? view.incomplete
			: view.incomplete.filter(
					(item) =>
						incompleteMappingTab(item, needs.get(item.needKey)?.supplier) ===
						currentTab,
				)
	const actionableItems = items.filter(
		(item) => needs.get(item.needKey)?.supplier !== 'executor',
	)
	if (actionableItems.length === 0) return null
	return (
		<AccountManagementPanel
			tone="attention"
			headingId="package-credentials-incomplete"
			testId="package-credentials-incomplete"
			title={
				actionableItems.length === 1
					? '1 mapping needs attention'
					: `${actionableItems.length} mappings need attention`
			}
		>
			<ul {...css(attentionListCss)}>
				{actionableItems.map((item) => {
					const need = needs.get(item.needKey)
					const tab = incompleteMappingTab(item, need?.supplier)
					const createUrl = need?.createUrl
					const canLink = canLinkNeed(view, need)
					const mappingsAnchor = `#package-mapping-${item.needKey}`
					const key = `${item.needKey}:${item.where.type === 'trigger' ? `${item.where.trigger.kind}:${item.where.trigger.name}` : 'default'}`
					return (
						<li key={key} className={attentionItemClass}>
							<span {...css({ '--min-width': '0' })}>
								{describeIncompleteMapping(item, {
									canLink,
									supplier: need?.supplier,
								})}
							</span>
							<span className={attentionActionsClass}>
								{tab === 'mappings' && currentTab === 'mappings' && need ? (
									<TextLink href={mappingsAnchor}>
										Go to {item.needKey} mapping
									</TextLink>
								) : tab === currentTab ? null : (
									<TextLink
										href={`${packageCredentialsTabHref({
											username: context.username,
											kodyId: context.kodyId,
											tab,
										})}${tab === 'mappings' && item.status === 'ambiguous' ? mappingsAnchor : ''}`}
									>
										Open {packageCredentialsTabLabel(tab)}
									</TextLink>
								)}
								{item.status === 'unbound' &&
								createUrl &&
								(!canLink || (item.possibleMatches?.length ?? 0) === 0) ? (
									<TextLink href={createUrl}>Add a credential</TextLink>
								) : null}
							</span>
						</li>
					)
				})}
			</ul>
		</AccountManagementPanel>
	)
}
/** Needs table (shared `Table`), incomplete mappings, and locked keys. */
export function renderCredentialsTab(context: PackageTabContext): ReactNode {
	const { view, orgSlug } = context
	const needs = sortNeedsByAttention(view.needs)
	return (
		<>
			{renderIncomplete(context, 'credentials')}
			<AccountManagementPanel
				headingId="package-credentials-used"
				testId="package-credentials-used"
				title="Used by this package"
			>
				{needs.length === 0 ? (
					<p {...css(mutedCss)}>
						This package declares no credentials. A package lists what it needs
						in <code>kody.credentials</code>.
					</p>
				) : (
					<div {...css({ '--overflow-x': 'auto' })}>
						<Table>
							<thead>
								<tr>
									<th scope="col">Need</th>
									<th scope="col">Uses</th>
									<th scope="col">From</th>
									<th scope="col">Status</th>
								</tr>
							</thead>
							<tbody>
								{needs.map((need) => (
									<tr key={need.key} data-testid={`package-need-${need.key}`}>
										<td>
											<strong>{need.key}</strong>
											<div {...css(mutedCss)}>{needSummary(need)}</div>
											{need.supplier === 'publisher' ? (
												<div {...css(mutedCss)}>
													Publisher credentials:{' '}
													{need.defaults.org ? 'Set' : 'Not set'}
												</div>
											) : null}
											{need.description ? (
												<div {...css(mutedCss)}>{need.description}</div>
											) : null}
										</td>
										<td>
											{need.supplier === 'executor' ? (
												<span {...css(mutedCss)}>
													Each person who runs it supplies their own
												</span>
											) : (
												renderEffective(
													orgSlug,
													need.effective,
													canLinkNeed(view, need)
														? `${packageCredentialsTabHref({
																username: context.username,
																kodyId: context.kodyId,
																tab: 'mappings',
															})}#package-mapping-${need.key}`
														: null,
												)
											)}
										</td>
										<td>{effectiveSourceLabel(need.effective)}</td>
										<td>
											{need.supplier === 'executor'
												? renderExecutorStatus()
												: renderStatus(need.effective)}
										</td>
									</tr>
								))}
							</tbody>
						</Table>
					</div>
				)}
				{view.triggers.length > 0 ? (
					<p {...css(mutedCss)}>
						Triggers can map their own credentials. See{' '}
						<TextLink
							tone="prose"
							href={packageCredentialsTabHref({
								username: context.username,
								kodyId: context.kodyId,
								tab: 'triggers',
							})}
						>
							Triggers
						</TextLink>
						.
					</p>
				) : null}
			</AccountManagementPanel>
			<AccountManagementPanel
				headingId="package-credentials-locked"
				testId="package-credentials-locked"
				title="Locked to this package"
			>
				{view.locked.length === 0 ? (
					<p {...css(mutedCss)}>
						No credential is locked to this package. Locking one from its detail
						pane keeps every other package from using it.
					</p>
				) : (
					<ul {...css(listCss)}>
						{view.locked.map((credential) => (
							<li key={credential.id} {...css(rowCss)}>
								<TextLink
									href={credentialRefHref(orgSlug, {
										id: credential.id,
										name: credential.name,
										scope: credential.scope,
										kind: credential.kind,
									})}
								>
									{credential.name}
								</TextLink>
								<span {...css(mutedCss)}>
									{credentialKindLabel(credential.kind)}
									{credential.packageId ? ' · package Key' : ''}
									{credential.hosts.length > 0
										? ` · ${credential.hosts.join(', ')}`
										: ''}
								</span>
							</li>
						))}
					</ul>
				)}
				{view.package.canManage ? (
					<TextLink
						data-testid="package-credentials-add-key"
						href={buildCredentialCreateHref({
							orgSlug,
							kind: 'secret',
							kindMode: 'required',
							packageScopedTo: view.package.id,
						})}
					>
						Add a key only this package can read
					</TextLink>
				) : null}
			</AccountManagementPanel>
		</>
	)
}
export function renderMappingsTab(context: PackageTabContext): ReactNode {
	const { view, orgSlug } = context
	if (view.needs.length === 0) {
		return (
			<AccountManagementPanel>
				<p {...css(mutedCss)}>
					This package declares no credentials, so it has no default mappings.
				</p>
			</AccountManagementPanel>
		)
	}
	return (
		<>
			{renderIncomplete(context, 'mappings')}
			<p {...css(tabLedeCss)}>
				Default mappings pick the credential each need uses when you run the
				package yourself. Your default wins over the org default; with neither,
				Kody picks a credential automatically when it can.
			</p>
			{view.needs.map((need) => (
				<AccountManagementPanel
					key={need.key}
					headingId={`package-mapping-${need.key}`}
					testId={`package-mapping-${need.key}`}
					title={need.key}
					description={
						<>
							{needSummary(need)}
							{need.description ? (
								<>
									<br />
									{need.description}
								</>
							) : null}
						</>
					}
				>
					<dl className={mappingLayersClass}>
						<div {...css(insetCardCss)}>
							<dt {...css(sectionTitleCss)}>Org default</dt>
							<dd {...css({ '--margin': 0 })}>
								{renderMappingCell(context, {
									target: { type: 'default', layer: 'org' },
									need,
									stored: need.defaults.org,
									inheritLabel: 'Not set',
									editable:
										view.package.canManage && need.supplier !== 'executor',
									candidates:
										need.supplier === 'publisher' &&
										need.effective.status === 'ambiguous'
											? need.effective.candidates
											: undefined,
									trigger: null,
								})}
							</dd>
						</div>
						<div {...css(insetCardCss)}>
							<dt {...css(sectionTitleCss)}>Your default</dt>
							<dd {...css({ '--margin': 0 })}>
								{renderMappingCell(context, {
									target: { type: 'default', layer: 'mine' },
									need,
									stored: need.defaults.mine,
									inheritLabel: 'Not set (uses the org default)',
									editable: need.supplier !== 'publisher',
									candidates:
										need.supplier !== 'publisher' &&
										need.effective.status === 'ambiguous'
											? need.effective.candidates
											: undefined,
									clearable:
										need.supplier === 'publisher' &&
										((need.defaults.mine?.credentials.length ?? 0) > 0 ||
											(need.defaults.mine?.unusableIds.length ?? 0) > 0),
									trigger: null,
								})}
							</dd>
						</div>
						<div {...css(insetCardCss)}>
							<dt {...css(sectionTitleCss)}>Your runs use</dt>
							<dd {...css(rowCss, { '--margin': 0 })}>
								{renderEffective(
									orgSlug,
									need.effective,
									need.effective.status === 'ambiguous' &&
										!canLinkNeed(view, need)
										? null
										: undefined,
								)}
								<span {...css(mutedCss)}>
									{effectiveSourceLabel(need.effective)}
								</span>
								{renderStatus(need.effective)}
							</dd>
						</div>
					</dl>
					{hasPossibleMatch(need.effective) ? null : (
						<TextLink
							href={need.createUrl}
							{...css({ '--justify-self': 'start' })}
						>
							Add a credential for {need.key}
						</TextLink>
					)}
				</AccountManagementPanel>
			))}
		</>
	)
}

/** Muted intro above a tab's sections, on the account lede measure. */
export const tabLedeCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--max-width': '68ch',
}
const attentionListCss = {
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--display': 'grid',
}
const [attentionItemClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'baseline',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_xs) var(--space_md)',
	'--padding-block': 'var(--space_sm)',
	'--border-top': '1px solid var(--color_border-subtle)',
	'--{&:first-of-type}_border-top': 'none',
	'--{&:first-of-type}_padding-top': 0,
	'--{&:last-of-type}_padding-bottom': 0,
})()
const [attentionActionsClass] = css.compose({
	'--display': 'inline-flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_md)',
	'--white-space': 'nowrap',
})()
const [mappingLayersClass] = css.compose({
	'--margin': 0,
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--grid-template-columns': 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))',
})()
