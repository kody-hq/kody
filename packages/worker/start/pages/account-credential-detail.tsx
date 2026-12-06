/** @jsxImportSource @emotion/react */
import { LoadingIndicator } from '../components/loading-indicator.tsx'

import { css } from '@emotion/react'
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
import { CredentialEditAction } from './account-credential-edit.tsx'
import { CredentialRenameEditor } from './account-credential-rename.tsx'
import { CredentialFillPlacementEditor } from './account-credential-fill-placement-editor.tsx'
import { RecordChips, recordBodyCss } from './record-table.tsx'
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
import {
	type AccountCredentialDetail,
	type CredentialFillPlacementObservationView,
	type CredentialLocalReadsView,
	type CredentialRawSigningView,
	type CredentialNeedFit,
	credentialKindLabel,
	credentialStatusLabel,
} from '#universal/credentials-list.ts'
import {
	cardTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
const codeCss = css({
	fontFamily: 'monospace',
	fontSize: typography.fontSize.sm,
	overflowWrap: 'anywhere',
})
const listCss = css({
	margin: 0,
	paddingLeft: spacing.md,
	display: 'grid',
	gap: spacing.xs,
	color: colors.text,
})
const mutedCss = css({ margin: 0, color: colors.textMuted })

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
				css={{ display: 'grid', gap: spacing.sm }}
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
				<p css={mutedCss}>
					Use the package ID, destination, method, and approved locations. For
					composed Keys, save the same profile on each Key. Do not include
					secret values. Review Fill placement below to allow each request part.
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
			return 'A key. Kody places its value on requests to the hosts below, so code never sees it.'
		case 'oauth':
			return 'An OAuth connection. Kody keeps its token fresh and places it on requests to the provider’s hosts.'
		case 'mcp':
			return 'An MCP server. Kody connects to it and offers its tools to agents and packages.'
		case 'url':
			return 'A secret URL, such as a webhook URL with a token in it. Requests go only to that URL.'
		case 'login':
			return 'A login. Kody exchanges it for a session token and places the token on requests.'
		case 'signing':
			return 'A signing key. Kody signs requests with it inside the platform; the key never goes on the wire.'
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
		<div css={{ display: 'grid', gap: spacing.xs }}>
			{wouldBlock ? (
				<p css={mutedCss}>
					Recent fills outside this placement: {wouldBlock}. Kody refuses these
					now; allow a part above if this credential needs it there.
				</p>
			) : null}
			{filled ? <p css={mutedCss}>Recently filled parts: {filled}.</p> : null}
		</div>
	)
}
function hostsHint(credential: CredentialListItem) {
	if (credential.hosts.length > 0) return null
	switch (credential.kind) {
		case 'secret':
		case 'url':
		case 'login':
			return 'No hosts approved yet. Kody sends it nowhere until a host is approved.'
		case 'signing':
			return 'No hosts approved yet. Kody signs nothing until a host is approved.'
		case 'oauth':
			return 'The provider’s API hosts are not known yet.'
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
				<p css={mutedCss}>
					Only the most recently updated packages are checked.
				</p>
			) : null}
			{detail.usageUnreadable > 0 ? (
				<p css={mutedCss}>
					{detail.usageUnreadable === 1
						? '1 package could not be checked.'
						: `${detail.usageUnreadable} packages could not be checked.`}
				</p>
			) : null}
		</>
	)
}
function fitLabel(fit: CredentialNeedFit) {
	switch (fit) {
		case 'auto':
			return 'Only match; picked unless a mapping chooses another'
		case 'candidate':
			return 'One of several matches; needs a mapping'
		case 'possible':
			return 'Same kind with no provider; can be mapped'
		default: {
			const exhaustive: never = fit
			return exhaustive
		}
	}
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
		<div css={fieldCss} id={id}>
			<span css={fieldLabelCss}>{label}</span>
			{body}
		</div>
	)
}
export function renderCredentialDetail(input: {
	credential: CredentialListItem
	detail: AccountCredentialDetail | null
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
	const hint = hostsHint(credential)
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
		<section aria-label={`${credential.name} details`} css={recordBodyCss}>
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<h2 css={cardTitleCss}>{credential.name}</h2>
				<p css={descriptionCss}>{kindLede(credential.kind)}</p>
				{credential.description ? (
					<p css={{ margin: 0, color: colors.text }}>
						{credential.description}
					</p>
				) : null}
			</div>

			<MetadataGrid
				items={[
					{ label: 'Kind', value: credentialKindLabel(credential.kind) },
					{
						label: 'Owner',
						value:
							credential.scope === 'personal'
								? 'Personal (yours, granted to this org)'
								: input.teamOrg
									? 'Org'
									: 'Personal',
					},
					{ label: 'Provider', value: credential.provider ?? 'None' },
					{
						label: 'Status',
						value: credential.statusMessage
							? `${credentialStatusLabel(credential.status)}: ${credential.statusMessage}`
							: credentialStatusLabel(credential.status),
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

			{credential.mcp
				? renderField(
						'Server URL',
						<code css={codeCss}>{credential.mcp.url}</code>,
					)
				: null}

			{renderField(
				'Hosts',
				<div css={css({ display: 'grid', gap: spacing.sm })}>
					{hint ? (
						<p css={mutedCss}>{hint}</p>
					) : (
						<RecordChips items={credential.hosts} empty="—" />
					)}
					{detail?.hostSettings ? (
						<CredentialHostsEditor
							key={credential.id}
							credentialId={credential.id}
							credentialName={credential.name}
							settings={detail.hostSettings}
							orgSlug={input.orgSlug}
						/>
					) : null}
				</div>,
			)}

			{renderField(
				'Inject',
				<div css={{ display: 'grid', gap: spacing.xs }}>
					<code css={codeCss}>{injectSummary(credential)}</code>
					<p css={mutedCss}>
						How a scoped <code css={codeCss}>credential()</code> client puts
						this value on a request.
					</p>
					{credential.kind === 'secret' && detail?.canApproveRequestProfile ? (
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
						<div css={{ display: 'grid', gap: spacing.xs }}>
							{credential.scope === 'org' || detail?.pinned?.canWrite ? (
								<>
									<CredentialFillPlacementEditor
										key={`${credential.id}:placement`}
										credentialId={credential.id}
										placement={credential.placement}
										orgSlug={input.orgSlug}
									/>
									{credential.packageId ? (
										<p css={mutedCss}>
											Package-scope secrets are editable here. A published
											package may also declare placement on the matching{' '}
											<code css={codeCss}>kody.credentials</code> need. That
											declaration applies when inserting a new package-scope
											secret, and when reconnecting a row that still holds the
											untouched headers-only default. Disconnect keeps this row
											and its placement; an owner edit or a preserved placement
											wins over the package default. Delete removes the
											credential; a later Connect is a new insert.
										</p>
									) : null}
								</>
							) : (
								<>
									<code css={codeCss}>
										{formatFillPlacementSummary(credential.placement)}
									</code>
									<p css={mutedCss}>
										Where placeholders may be filled. Edit this in the personal
										org that owns the credential.
									</p>
								</>
							)}
							{placementOriginNote(credential.placementOrigin) ? (
								<p css={mutedCss}>
									{placementOriginNote(credential.placementOrigin)}
								</p>
							) : null}
							{renderFillPlacementObservation(
								detail?.fillPlacementObservation ?? null,
							)}
							{detail?.placeholder ? (
								<p css={mutedCss}>
									Code can write <code css={codeCss}>{detail.placeholder}</code>{' '}
									in a request to one of its hosts; Kody fills it over HTTPS
									into the parts above.
								</p>
							) : null}
						</div>,
						fillPlacementAnchor,
					)
				: null}

			<CredentialAccessPanel
				key={`${credential.id}:access`}
				credential={credential}
				editOrgSlug={input.editOrgSlug}
				packages={accessPackages}
				packagesById={packagesById}
				editPinnedOAuth={detail?.pinned?.canWrite}
			/>

			{credential.scope === 'personal' || !input.teamOrg
				? renderField(
						'Shared with',
						detail === null ? (
							<LoadingIndicator label="Loading…" />
						) : detail.grantsUnavailable ? (
							<p css={mutedCss} data-testid="shared-with-unavailable">
								Kody could not load which team orgs this is shared with right
								now. Reload to try again.
							</p>
						) : detail.grants.length === 0 ? (
							<p css={mutedCss}>Not granted to any team org.</p>
						) : (
							<ul css={listCss}>
								{detail.grants.map((grant) => (
									<li key={grant.orgSlug}>
										{grant.orgName} (@{grant.orgSlug}) since{' '}
										<TimestampValue value={grant.grantedAt} />
									</li>
								))}
							</ul>
						),
					)
				: null}

			{renderField(
				'Used by',
				detail === null ? (
					<LoadingIndicator label="Loading…" />
				) : credential.packageId ? (
					detail.usage.length === 0 ? (
						<p css={mutedCss}>
							Only {packageName(credential.packageId, packagesById)}, through
							its placeholders and that package’s declared needs when the Key’s
							name matches a need (or it is the only match).
						</p>
					) : (
						<div css={{ display: 'grid', gap: spacing.xs }}>
							<p css={mutedCss}>
								Fills needs on {packageName(credential.packageId, packagesById)}{' '}
								(and its placeholders):
							</p>
							<ul css={listCss}>
								{detail.usage.map((use) => (
									<li key={`${use.packageId}:${use.needKey}`}>
										<code css={codeCss}>
											{use.kodyId} · {use.needKey}
										</code>{' '}
										<span css={{ color: colors.textMuted }}>
											{fitLabel(use.fit)}
										</span>
									</li>
								))}
							</ul>
							{renderUsageGaps(detail)}
						</div>
					)
				) : detail.usage.length === 0 ? (
					<div css={{ display: 'grid', gap: spacing.xs }}>
						<p css={mutedCss}>
							No package in this org declares a need this credential fills
							{credential.status === 'ok'
								? '.'
								: ' while it needs attention. Fix it and runs can pick it again.'}
						</p>
						{renderUsageGaps(detail)}
					</div>
				) : (
					<div css={{ display: 'grid', gap: spacing.xs }}>
						<ul css={listCss}>
							{detail.usage.map((use) => (
								<li key={`${use.packageId}:${use.needKey}`}>
									<code css={codeCss}>
										{use.kodyId} · {use.needKey}
									</code>{' '}
									<span css={{ color: colors.textMuted }}>
										{fitLabel(use.fit)}
									</span>
								</li>
							))}
						</ul>
						{renderUsageGaps(detail)}
					</div>
				),
			)}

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
				<CredentialLocalReadsIneligible ineligibility={localReadsIneligible} />
			) : null}

			{input.rawSigning && input.rawSigning.credentialId === credential.id ? (
				<CredentialRawSigningSection
					key={`${credential.id}:raw-signing`}
					view={input.rawSigning}
					orgSlug={input.orgSlug}
				/>
			) : input.rawSigningUnavailableFor === credential.id ? (
				<CredentialRawSigningUnavailable />
			) : null}

			<p css={mutedCss}>Values never appear here.</p>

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

			<CredentialEditAction
				key={credential.id}
				credential={credential}
				editOrgSlug={input.editOrgSlug}
				manageHref={input.manageHref}
				listHref={input.listHref}
				label={detail?.pinned ? 'View OAuth app' : editLabel(credential.kind)}
			/>
		</section>
	)
}
