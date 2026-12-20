import { css } from '@tokenami/css'
import { LoadingIndicator } from '../components/loading-indicator.tsx'

import { useState, type ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { Field } from '../components/field.tsx'
import { Textarea } from '../components/input.tsx'
import { useCredentialMutation } from '../credential-mutation.ts'
import { saveCredentialRequestProfile } from '#start/server/credential-placement'
import {
	IdValue,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { CredentialHostsEditor } from './account-credential-hosts-editor.tsx'
import {
	CredentialAccessPanel,
	type CredentialAccessPackageOption,
} from './account-credential-access-panel.tsx'
import { CredentialDirectGrantsSection } from './account-credential-direct-grants.tsx'
import { CredentialEditAction } from './account-credential-edit.tsx'
import { CredentialRenameEditor } from './account-credential-rename.tsx'
import { CredentialFillPlacementEditor } from './account-credential-fill-placement-editor.tsx'
import { RecordChips } from './record-table.tsx'
import {
	CredentialStatus,
	credentialTypeLabel,
	CredentialSection,
} from './credential-presentation.tsx'
import {
	CredentialLocalReadsIneligible,
	CredentialLocalReadsSection,
	CredentialLocalReadsUnavailable,
	LocalReadsStateLink,
} from './account-credential-local-reads.tsx'
import {
	connectionLocalReads,
	credentialKindLocalReads,
	packageSecretLocalReads,
	type LocalReadsIneligibility,
} from '#universal/credential-local-reads-eligibility.ts'
import {
	CredentialRawSigningSection,
	CredentialRawSigningUnavailable,
} from './account-credential-raw-signing.tsx'
import { formatFillPlacementSummary } from '#universal/credential-fill-placement.ts'
import { fillPlacementAnchor } from '#universal/credential-placement-approval.ts'
import type {
	CredentialInjectView,
	CredentialListItem,
	CredentialPlacementOriginView,
} from '#universal/credential-contracts.ts'
import type {
	AccountCredentialDetail,
	CredentialDirectGrant,
	CredentialFillPlacementObservationView,
	CredentialLocalReadsView,
	CredentialRawSigningView,
	CredentialNeedFit,
} from '#universal/credentials-list.ts'
import {
	pageTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
const [codeClass] = css.compose({
	'--font-family': 'monospace',
	'--font-size': 'var(--size_sm)',
	'--overflow-wrap': 'anywhere',
})()
const [listClass] = css.compose({
	'--margin': 0,
	'--padding-left': 'var(--space_md)',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--color': 'var(--color_text)',
})()
const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

function CredentialRequestProfileEditor(props: {
	credentialId: string
	orgSlug: string
	approved: boolean
}) {
	const [error, setError] = useState<string | null>(null)
	const [saved, setSaved] = useState(false)
	const mutation = useCredentialMutation(
		{ orgSlug: props.orgSlug },
		(profile: string | null) =>
			saveCredentialRequestProfile({
				data: {
					credentialId: props.credentialId,
					orgSlug: props.orgSlug,
					profile,
				},
			}),
	)
	return (
		<details>
			<summary>Approve an exact request</summary>
			<form
				{...css({ '--display': 'grid', '--gap': spacing.sm })}
				onSubmit={async (event) => {
					event.preventDefault()
					const form = event.currentTarget
					setError(null)
					setSaved(false)
					try {
						await mutation.mutateAsync(
							String(new FormData(form).get('profile')),
						)
						form.reset()
						setSaved(true)
					} catch (error) {
						setError(
							error instanceof Error
								? error.message
								: 'Unable to approve this profile.',
						)
					}
				}}
			>
				<Field label="Request profile (JSON)">
					<Textarea name="profile" rows={8} maxLength={65000} required />
				</Field>
				<p className={mutedClass}>
					Use the package ID, destination, method, and approved locations. A
					JSON body profile takes one exact HTTPS endpoint in{' '}
					<code>endpoint</code> or a list of exact HTTPS endpoints in{' '}
					<code>endpoints</code>, not both. For composed Keys, save the same
					single-endpoint profile on each Key. Do not include secret values.
					Review Fill placement below to allow each request part.
				</p>
				<Button type="submit" disabled={mutation.isPending}>
					Approve profile
				</Button>
				{props.approved ? (
					<Button
						type="button"
						variant="secondary"
						disabled={mutation.isPending}
						onClick={async () => {
							setError(null)
							setSaved(false)
							try {
								await mutation.mutateAsync(null)
							} catch (error) {
								setError(
									error instanceof Error
										? error.message
										: 'Unable to remove this profile.',
								)
							}
						}}
					>
						Remove profile and restore Bearer injection
					</Button>
				) : null}
				{error ? <p role="alert">{error}</p> : null}
				{saved ? <p role="status">Profile approved.</p> : null}
			</form>
		</details>
	)
}
/** What a credential of each kind is, in one sentence. */
function kindLede(kind: CredentialListItem['kind']) {
	switch (kind) {
		case 'secret':
			return 'Kody uses this key to connect to a service on your behalf.'
		case 'oauth':
			return 'You signed in to this service so Kody can connect on your behalf.'
		case 'mcp':
			return 'This connection lets your agents use tools from another service.'
		case 'url':
			return 'Kody can send information to this private web address.'
		case 'login':
			return 'Kody uses your sign-in details to connect to this service.'
		case 'signing':
			return 'Kody uses this key to prove a request came from you.'
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}
function injectLabel(inject: CredentialInjectView) {
	switch (inject.kind) {
		case 'header':
			return `${inject.name}: ${inject.format}`
		case 'basic':
			return `Basic auth, value as the ${inject.valueAs}`
		case 'query':
			return `Query parameter ${inject.param}={value}`
		case 'body':
			return 'Approved JSON body fields'
		case 'path':
			return 'Approved URL path'
		case 'composition':
			return 'Approved credential composition'
		default: {
			const exhaustive: never = inject
			return exhaustive
		}
	}
}
/** How a scoped credential() client places the value, or why it never does. */
function injectSummary(credential: CredentialListItem) {
	switch (credential.kind) {
		case 'secret':
		case 'oauth':
		case 'login':
			return credential.inject
				? injectLabel(credential.inject)
				: 'Set by each request'
		case 'url':
			return 'The URL is the request target'
		case 'signing':
			return 'Signs requests; never placed on one'
		case 'mcp':
			return 'Kody’s MCP connection'
		default: {
			const exhaustive: never = credential.kind
			return exhaustive
		}
	}
}

function showsFillPlacement(kind: CredentialListItem['kind']) {
	switch (kind) {
		case 'secret':
		case 'oauth':
		case 'url':
		case 'login':
		case 'signing':
			return true
		case 'mcp':
			return false
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}

function placementOriginNote(
	origin: CredentialPlacementOriginView | null,
): string | null {
	switch (origin) {
		case 'default_unread':
			return 'The package declaration could not be read when this credential was created, so it kept the headers-only default. Reconnecting (secretSet with a value) will re-apply the package placement when the declaration can be read and this placement is still the untouched default. An owner edit or a placement preserved through Disconnect is kept.'
		case 'default_undeclared':
			return 'The package has no declared placement for this credential, so it uses the headers-only default.'
		case 'manifest':
			return 'Placement came from the package’s published kody.credentials declaration.'
		case 'owner':
			return 'Placement was set from this page.'
		case 'explicit':
			return 'Placement was set explicitly when the credential was written.'
		case null:
			return null
		default: {
			const exhaustive: never = origin
			return exhaustive
		}
	}
}

function formatObservationParts(
	parts: CredentialFillPlacementObservationView['wouldBlockLastSeen'],
): string | null {
	const labels = (['headers', 'query', 'path', 'body'] as const).filter(
		(part) => parts[part],
	)
	return labels.length > 0 ? labels.join(', ') : null
}

function renderFillPlacementObservation(
	observation: CredentialFillPlacementObservationView | null,
) {
	if (!observation) return null
	const wouldBlock = formatObservationParts(observation.wouldBlockLastSeen)
	const filled = formatObservationParts(observation.filledLastSeen)
	if (!wouldBlock && !filled) return null
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
			{wouldBlock ? (
				<p className={mutedClass}>
					Recent fills outside this placement: {wouldBlock}. Kody refuses these
					now; allow a part above if this credential needs it there.
				</p>
			) : null}
			{filled ? (
				<p className={mutedClass}>Recently filled parts: {filled}.</p>
			) : null}
		</div>
	)
}
function hostsHint(credential: CredentialListItem, hasSiteEditor: boolean) {
	if (credential.hosts.length > 0) return null
	switch (credential.kind) {
		case 'secret':
			return hasSiteEditor
				? 'No sites added yet.'
				: 'To add a site, select Edit, then “Allowed sites and advanced settings”.'
		case 'url':
		case 'login':
		case 'signing':
			return 'No sites added. To set sites, use Add credential and replace this credential with the same name.'
		case 'oauth':
			return 'Kody doesn’t know which sites this service uses yet.'
		case 'mcp':
			return null
		default: {
			const exhaustive: never = credential.kind
			return exhaustive
		}
	}
}
function renderUsageGaps(detail: AccountCredentialDetail) {
	return (
		<>
			{detail.usageTruncated ? (
				<p className={mutedClass}>
					Only the most recently updated packages are checked.
				</p>
			) : null}
			{detail.usageUnreadable > 0 ? (
				<p className={mutedClass}>
					{detail.usageUnreadable === 1
						? '1 package could not be checked.'
						: `${detail.usageUnreadable} packages could not be checked.`}
				</p>
			) : null}
		</>
	)
}
function usageGroups(detail: AccountCredentialDetail) {
	const labels: Record<CredentialNeedFit, string> = {
		auto: 'Automatic matches',
		candidate: 'Needs a mapping',
		possible: 'Other mapping options',
	}
	return (['auto', 'candidate', 'possible'] as const).map((fit) => {
		const items = detail.usage.filter((use) => use.fit === fit)
		if (!items.length) return null
		const list = (
			<ul className={listClass}>
				{items.map((use) => (
					<li key={`${use.packageId}:${use.needKey}`}>
						<code
							className={codeClass}
						>{`${use.kodyId} · ${use.needKey}`}</code>
					</li>
				))}
			</ul>
		)
		return fit === 'auto' ? (
			<div key={fit}>
				{labels[fit]}
				{list}
			</div>
		) : (
			<details key={fit}>
				<summary>{`${labels[fit]} (${items.length})`}</summary>
				{list}
			</details>
		)
	})
}
function editLabel(kind: CredentialListItem['kind']) {
	switch (kind) {
		case 'secret':
		case 'url':
		case 'login':
		case 'signing':
			return 'Edit'
		case 'oauth':
			return 'Manage connection'
		case 'mcp':
			return 'Manage server'
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}
function packageName(
	id: string,
	packagesById: ReadonlyMap<
		string,
		{
			kodyId: string
		}
	>,
) {
	return packagesById.get(id)?.kodyId ?? id
}
/** Same answer the local-reads page and the CLI give, from list facts. */
function localReadsIneligibility(
	credential: CredentialListItem,
	orgSlug: string,
	packagesById: ReadonlyMap<string, { kodyId: string }>,
): LocalReadsIneligibility | null {
	switch (credential.kind) {
		case 'oauth':
		case 'mcp':
			return connectionLocalReads(credential.name)
		case 'url':
		case 'login':
		case 'signing':
			return credentialKindLocalReads(credential.name, credential.kind)
		case 'secret':
			return credential.packageId
				? packageSecretLocalReads({
						orgSlug,
						name: credential.name,
						packageId: credential.packageId,
						packageLabel: packageName(credential.packageId, packagesById),
					})
				: null
		default: {
			const exhaustive: never = credential.kind
			return exhaustive
		}
	}
}

function renderField(label: string, body: ReactNode, id?: string) {
	return (
		<div {...css(fieldCss)} id={id}>
			<span {...css(fieldLabelCss)}>{label}</span>
			{body}
		</div>
	)
}
export function renderCredentialDetail(input: {
	credential: CredentialListItem
	detail: AccountCredentialDetail | null
	directGrants?: ReadonlyArray<CredentialDirectGrant> | null
	manageHref: string
	/** The org that owns the credential, where Edit saves it. */
	editOrgSlug: string
	/** The list without this record, for after a delete. */
	listHref: string
	teamOrg: boolean
	packagesById: ReadonlyMap<string, { kodyId: string }>
	packages?: ReadonlyArray<CredentialAccessPackageOption>
	/** The organization whose credential is being edited. */
	orgSlug: string
	localReads?: CredentialLocalReadsView | null
	/** The credential id whose local reads failed to load, if any. */
	localReadsUnavailableFor?: string | null
	rawSigning?: CredentialRawSigningView | null
	/** The credential id whose raw signing failed to load, if any. */
	rawSigningUnavailableFor?: string | null
}) {
	const { credential, detail, packagesById } = input
	const accessPackages: ReadonlyArray<CredentialAccessPackageOption> =
		input.packages ??
		Array.from(packagesById, ([id, pkg]) => ({ id, kodyId: pkg.kodyId }))
	const hint = hostsHint(credential, Boolean(detail?.hostSettings))
	const sharingSummary = !detail
		? undefined
		: detail.grantsUnavailable
			? 'Could not load'
			: detail.grants.length
				? `${detail.grants.length} ${detail.grants.length === 1 ? 'team' : 'teams'}`
				: 'Not shared'
	const hasExpiry = credential.kind !== 'oauth' && credential.kind !== 'mcp'
	const localReads =
		input.localReads && input.localReads.credentialId === credential.id
			? input.localReads
			: null
	const localReadsUnavailable = input.localReadsUnavailableFor === credential.id
	const localReadsIneligible =
		localReads || localReadsUnavailable
			? null
			: localReadsIneligibility(credential, input.orgSlug, packagesById)
	const localReadsState = localReads
		? localReads.enabled
			? 'On'
			: 'Off'
		: localReadsUnavailable
			? 'Could not load'
			: localReadsIneligible
				? 'Not available'
				: null
	return (
		<section
			aria-label={`${credential.name} details`}
			{...css({
				'--min-width': '0',
				'--{&:has([data-credential-editor])>details,&:has([data-credential-editor])_[data-credential-overview]}_display':
					'none',
			})}
		>
			<div
				{...css({
					'--display': 'grid',
					'--gap': spacing.md,
					'--margin-bottom': spacing.lg,
					'--grid-template-columns': 'minmax(0,1fr)',
				})}
			>
				<div
					{...css({
						'--display': 'flex',
						'--gap': spacing.sm,
						'--align-items': 'center',
						'--flex-wrap': 'wrap',
						'--color': colors.textMuted,
						'--font-size': typography.fontSize.sm,
					})}
				>
					<CredentialStatus credential={credential} /> ·{' '}
					<span>{credentialTypeLabel(credential.kind)}</span>
					{credential.provider && credential.provider !== credential.name ? (
						<>
							{' '}
							· <span>{credential.provider}</span>
						</>
					) : null}
					{input.teamOrg ? (
						<>
							{' '}
							·{' '}
							{credential.scope === 'personal'
								? 'Personal (shared with this team)'
								: 'Team'}
						</>
					) : null}
					{hasExpiry && credential.expiresAt ? (
						<span>
							{' '}
							· Expires <TimestampValue value={credential.expiresAt} />
						</span>
					) : null}
				</div>
				<div
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.sm,
						'--flex-wrap': 'wrap',
					})}
				>
					<h1
						{...css(pageTitleCss, {
							'--overflow-wrap': 'anywhere',
							'--flex': '1 1 12rem',
						})}
					>
						{credential.name}
					</h1>
					<CredentialEditAction
						key={credential.id}
						credential={credential}
						editOrgSlug={input.editOrgSlug}
						manageHref={input.manageHref}
						listHref={input.listHref}
						label={
							detail?.pinned || detail?.memberOAuthAppSlug
								? 'View OAuth app'
								: editLabel(credential.kind)
						}
					/>
				</div>
				<div
					data-credential-overview=""
					{...css({
						'--display': 'grid',
						'--gap': spacing.md,
						'--min-width': '0',
					})}
				>
					<p {...css(descriptionCss)}>
						{credential.description || kindLede(credential.kind)}
					</p>
					{credential.statusMessage ? (
						<p
							{...css({
								'--margin': 0,
								'--color':
									credential.status === 'ok' ? colors.textMuted : colors.error,
							})}
						>
							{credential.statusMessage}
						</p>
					) : null}
					{(credential.kind === 'oauth' || credential.kind === 'mcp') &&
					(!detail?.pinned || detail.pinned.canWrite) &&
					!detail?.renameUnavailable ? (
						<CredentialRenameEditor
							key={`rename-${credential.id}`}
							credentialId={credential.id}
							orgSlug={input.editOrgSlug}
							name={credential.name}
							kind={credential.kind}
						/>
					) : null}

					{credential.mcp
						? renderField(
								'Server address',
								<code className={codeClass}>{credential.mcp.url}</code>,
							)
						: null}

					{credential.hosts.length || hint || detail?.hostSettings ? (
						<div
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
								'--flex-wrap': 'wrap',
							})}
						>
							<span {...css(fieldLabelCss)}>Allowed sites</span>
							<div {...css({ '--flex': '1 1 10rem', '--min-width': '0' })}>
								{hint ? (
									<p className={mutedClass}>{hint}</p>
								) : (
									<RecordChips items={credential.hosts} empty="—" />
								)}
							</div>
							{detail?.hostSettings ? (
								<CredentialHostsEditor
									key={credential.id}
									credentialId={credential.id}
									credentialName={credential.name}
									settings={detail.hostSettings}
									orgSlug={input.orgSlug}
								/>
							) : null}
						</div>
					) : null}
				</div>
			</div>
			<CredentialDirectGrantsSection grants={input.directGrants} />

			<CredentialAccessPanel
				key={`${credential.id}:access`}
				credential={credential}
				editOrgSlug={input.editOrgSlug}
				packages={accessPackages}
				packagesById={packagesById}
				editPinnedOAuth={detail?.pinned?.canWrite}
			>
				{detail ? (
					<>
						{detail.usage.length > 0 ? (
							<div {...css(fieldCss)}>
								<span {...css(fieldLabelCss)}>Matching packages</span>
								<p className={mutedClass}>
									These packages ask for a matching service. A match doesn’t
									mean a package has used this credential.
								</p>
								{usageGroups(detail)}
							</div>
						) : (
							<p className={mutedClass}>
								Kody found no matching packages
								{credential.status === 'ok'
									? '.'
									: '. Check again when this credential is ready.'}
							</p>
						)}
						{renderUsageGaps(detail)}
					</>
				) : (
					<LoadingIndicator label="Checking packages…" />
				)}
			</CredentialAccessPanel>

			{credential.scope === 'personal' || !input.teamOrg ? (
				<CredentialSection title="Team sharing" summary={sharingSummary}>
					{renderField(
						'Shared with',
						detail === null ? (
							<LoadingIndicator label="Loading…" />
						) : detail.grantsUnavailable ? (
							<p className={mutedClass} data-testid="shared-with-unavailable">
								Kody could not check which teams have access right now. Reload
								to try again.
							</p>
						) : detail.grants.length === 0 ? (
							<p className={mutedClass}>
								You haven’t shared this credential with any teams.
							</p>
						) : (
							<ul className={listClass}>
								{detail.grants.map((grant) => (
									<li key={grant.orgSlug}>
										{grant.orgName} (@{grant.orgSlug}) since{' '}
										<TimestampValue value={grant.grantedAt} />
									</li>
								))}
							</ul>
						),
					)}
				</CredentialSection>
			) : null}

			{localReadsState ? (
				<CredentialSection
					title="Copying to a computer"
					summary={localReadsState}
				>
					{localReads ? (
						<CredentialLocalReadsSection
							key={`${credential.id}:local-reads`}
							view={localReads}
							orgSlug={input.orgSlug}
							vault={false}
						/>
					) : localReadsUnavailable ? (
						<CredentialLocalReadsUnavailable />
					) : localReadsIneligible ? (
						<CredentialLocalReadsIneligible
							ineligibility={localReadsIneligible}
						/>
					) : null}
				</CredentialSection>
			) : null}
			{input.rawSigning?.credentialId === credential.id ||
			input.rawSigningUnavailableFor === credential.id ? (
				<CredentialSection
					title="Signing custom data"
					summary={
						input.rawSigning?.credentialId === credential.id
							? input.rawSigning.enabled
								? 'On'
								: 'Off'
							: 'Could not load'
					}
				>
					{input.rawSigning &&
					input.rawSigning.credentialId === credential.id ? (
						<CredentialRawSigningSection
							key={`${credential.id}:raw-signing`}
							view={input.rawSigning}
							orgSlug={input.orgSlug}
						/>
					) : input.rawSigningUnavailableFor === credential.id ? (
						<CredentialRawSigningUnavailable />
					) : null}
				</CredentialSection>
			) : null}
			<CredentialSection title="Advanced settings">
				{renderField(
					'Inject',
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<code className={codeClass}>{injectSummary(credential)}</code>
						<p className={mutedClass}>
							Packages call <code className={codeClass}>credential(key)</code>{' '}
							with the key declared in{' '}
							<code className={codeClass}>kody.credentials</code>.
						</p>
						{credential.kind === 'secret' &&
						detail?.canApproveRequestProfile ? (
							<CredentialRequestProfileEditor
								key={credential.id}
								credentialId={credential.id}
								orgSlug={input.orgSlug}
								approved={
									credential.inject?.kind === 'body' ||
									credential.inject?.kind === 'path' ||
									credential.inject?.kind === 'composition'
								}
							/>
						) : null}
					</div>,
				)}

				{showsFillPlacement(credential.kind)
					? renderField(
							'Fill placement',
							<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
								{credential.scope === 'org' || detail?.pinned?.canWrite ? (
									<>
										<CredentialFillPlacementEditor
											key={`${credential.id}:placement`}
											credentialId={credential.id}
											placement={credential.placement}
											orgSlug={input.orgSlug}
										/>
										{credential.packageId ? (
											<p className={mutedClass}>
												A package can set the initial placement. Disconnecting
												keeps your settings. Deleting and reconnecting starts
												over.
											</p>
										) : null}
									</>
								) : (
									<>
										<code className={codeClass}>
											{formatFillPlacementSummary(credential.placement)}
										</code>
										<p className={mutedClass}>
											Edit request placement in the personal org that owns the
											credential.
										</p>
									</>
								)}
								{placementOriginNote(credential.placementOrigin) ? (
									<p className={mutedClass}>
										{placementOriginNote(credential.placementOrigin)}
									</p>
								) : null}
								{renderFillPlacementObservation(
									detail?.fillPlacementObservation ?? null,
								)}
							</div>,
							fillPlacementAnchor,
						)
					: null}

				<MetadataGrid
					items={[
						{
							label: 'Owner',
							value:
								input.teamOrg && credential.scope === 'org'
									? 'Org'
									: 'Personal',
						},
						...(hasExpiry
							? [
									{
										label: 'Expires',
										value: credential.expiresAt ? (
											<TimestampValue value={credential.expiresAt} />
										) : (
											'Never'
										),
									},
								]
							: []),
						...(localReadsState
							? [
									{
										label: 'Local reads',
										value: <LocalReadsStateLink state={localReadsState} />,
									},
								]
							: []),
						{
							label: 'Created',
							value: <TimestampValue value={credential.createdAt} />,
						},
						{
							label: 'Updated',
							value: <TimestampValue value={credential.updatedAt} />,
						},
						{
							label: 'Credential id',
							value: <IdValue value={credential.id} label="credential id" />,
						},
					]}
				/>
			</CredentialSection>
		</section>
	)
}
