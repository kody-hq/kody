/** @jsxImportSource @emotion/react */
import { ServicePicker } from './service-picker.tsx'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { Button } from '../components/button.tsx'
import type { SaveSecretInput } from '#universal/secret-mutations.ts'
import { saveSecret } from '#start/server/account-mutations'
import { readAccountSecretsSaveWarning } from './account-secrets-shared.ts'
import { persistConnectOauthOrgSlug } from './connect-oauth-shared.ts'
import { SiteLink } from '../components/site-link.tsx'

import { type ReactNode, type FormEvent, useCallback, useState } from 'react'
import { useCredentialMutation } from '../credential-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { PasswordRevealInput } from '../components/password-reveal-input.tsx'

import { WorkspaceScopeNotice } from '../components/workspace-scope-notice.tsx'
import {
	accountDisclosureCss,
	AccountManagementShell,
} from './account-management-components.tsx'
import { Stack } from '../components/layout.tsx'
import {
	credentialCreateHandoffHref,
	credentialCatalogMode,
	credentialCreateMode,
	isValueFormKind,
	buildKeySaveBody,
	createKeyFormState,
	credentialCreateAgentPrompt,
	credentialCreateShowsAgentFirst,
	credentialCreateStartPrompt,
	credentialCreateTitle,
	credentialNeedApprovalHref,
	expiresAtDateValue,
	expiresAtHasTime,
	existingKindConflict,
	findExistingOrgKey,
	findMatchingCredentials,
	keyFormPackageId,
	keyFormProblem,
	keyLinkProblem,
	parseKeyHosts,
	type KeyFormState,
	type ValueFormKind,
} from '#client/routes/connect-credential-shared.ts'
import {
	renderLoginExchange,
	renderLoginFields,
} from './connect-credential-login-fields.tsx'
import {
	renderKindChooser,
	renderMatches,
	PackageAccessField,
} from './connect-credential-parts.tsx'
import {
	type CredentialKind,
	type CredentialListItem,
	parseCredentialCreateQuery,
} from '#universal/credential-contracts.ts'
import type { AccountCredentialsResponse } from '#universal/credentials-list.ts'
import { orgResourcePath, orgSlugFromPathname } from '#universal/org-pages.ts'
import {
	cardCss,
	cardTitleCss,
	fieldCss,
	fieldLabelCss,
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Input, Textarea } from '../components/input.tsx'
import { Field } from '../components/field.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
const keyNamePattern = String.raw`[a-zA-Z0-9._\-]+`
const validKeyName = new RegExp(`^${keyNamePattern}$`)
const primaryButtonCss = {
	justifySelf: 'start',
}
const mutedCss = { margin: 0, color: colors.textMuted }
const errorCss = { margin: 0, color: colors.danger }
const labelHintCss = {
	fontWeight: typography.fontWeight.normal,
	color: colors.textMuted,
}
/**
 * `/connect/credential` has no org; the worker redirects it to the signup
 * org's `/@slug/-/credentials/new`, so leave the SPA and let it.
 */
function valuePlaceholder(kind: ValueFormKind) {
	switch (kind) {
		case 'secret':
			return 'Paste the value'
		case 'url':
			return 'https://hooks.example.com/…'
		case 'signing':
			return 'Paste the signing secret or private key'
		case 'login':
			return ''
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}
function hostsHint(kind: ValueFormKind) {
	switch (kind) {
		case 'secret':
			return 'Kody fills the value only on HTTPS requests to these hosts.'
		case 'url':
			return 'Kody sends this URL only to these hosts. Its own host must be one of them.'
		case 'login':
			return 'Kody logs in and sends the session token only to these hosts. The exchange URL must be on one of them.'
		case 'signing':
			return 'Kody signs only for requests to these hosts.'
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}
/**
 * `/connect/credential`: the creation link agents hand out. One page picks
 * the kind (fixed when the link requires it), saves a Key, URL, login, or
 * signing credential in place, and hands OAuth and MCP to their own flows with
 * the link's prefill.
 */
export function ConnectCredentialRoute({
	data,
	currentHref: href,
	search,
}: {
	data: AccountCredentialsResponse
	currentHref: string
	search: URLSearchParams
}) {
	const query = parseCredentialCreateQuery(search)
	const [form, setForm] = useState<KeyFormState>(() =>
		createKeyFormState(query),
	)
	const [showValue, setShowValue] = useState(false)
	const [advancedOpen, setAdvancedOpen] = useState(false)
	const [editedKeyHosts, setEditedKeyHosts] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)
	const [savedWarning, setSavedWarning] = useState<string | null>(null)
	const [seededReplaceLocksForId, setSeededReplaceLocksForId] = useState<
		string | null
	>(null)
	const [saved, setSaved] = useState<{ id: string; name: string } | null>(null)
	const [message, setMessage] = useState<string | null>(null)
	const [manual, setManual] = useState(false)
	const manualFormFocusRef = useCallback(
		(node: HTMLElement | null) => {
			if (!node || !manual) return
			// The picker can put the manual action below the fold. Once it
			// disappears, start at the form header and its workspace notice.
			window.scrollTo({ top: 0, behavior: 'instant' })
			node.focus({ preventScroll: true })
		},
		[manual],
	)
	const capture = useSubmitterScope()
	const mutation = useCredentialMutation(
		{ orgSlug: data.orgSlug, refreshInBackground: true },
		(fields: SaveSecretInput) =>
			saveSecret({ data: { orgSlug: data.orgSlug, fields } }),
	)
	async function saveKey(
		event: FormEvent<HTMLFormElement>,
		kind: ValueFormKind,
		current: KeyFormState,
	) {
		event.preventDefault()
		if (saving || mutation.isPending) return
		const isCurrent = capture()
		const problem = keyFormProblem(current, kind)
		if (problem) {
			setMessage(problem)
			return
		}
		const existing = findExistingOrgKey(
			data?.credentials ?? [],
			current.name,
			keyFormPackageId(current, kind),
		)
		const kindConflict = existingKindConflict(existing, kind)
		if (kindConflict) {
			setMessage(kindConflict)
			return
		}
		if (existing && !current.replaceExisting) {
			setMessage(
				`A credential named ${current.name.trim()} already exists. Choose “Replace it” or pick another name.`,
			)
			return
		}
		const save = buildKeySaveBody({ kind, form: current, existing })
		if (!save.ok) {
			setMessage(save.error)
			return
		}
		setSaving(true)
		setMessage(null)
		try {
			const response = await mutation.mutateAsync(
				(({ action: _action, ...fields }) => fields)(save.body),
			)
			if (!isCurrent()) return
			if (!response.ok) {
				setMessage(response.error)
				return
			}
			setSavedWarning(readAccountSecretsSaveWarning(response))
			setSaved({
				id: response.credentialId,
				name: response.selectedSecret.name,
			})
			setForm({ ...current, value: '', loginFields: {} })
		} catch (error) {
			if (!isCurrent()) return
			setMessage(error instanceof Error ? error.message : 'Unable to save.')
		} finally {
			if (isCurrent()) setSaving(false)
		}
	}
	function renderKeyForm(input: {
		kind: ValueFormKind
		state: KeyFormState
		existing: CredentialListItem | null
		orgSlug: string
		/** Only on org paths: an org-less link cannot say which org owns the package. */
		forNeed: {
			orgSlug: string
			packageKodyId: string
			needKey: string
		} | null
		prompt: (error: string) => string
		packages: AccountCredentialsResponse['packages']
		linkProblem: string | null
	}) {
		const { kind, state, existing } = input
		const isKey = kind === 'secret'
		const kindConflict = existingKindConflict(existing, kind)
		const existingHosts =
			isKey && !kindConflict && state.replaceExisting
				? (existing?.hosts ?? [])
				: []
		const hosts = isKey
			? (editedKeyHosts ??
				[
					...new Set([
						...state.hosts.split('\n').filter(Boolean),
						...existingHosts,
					]),
				].join('\n'))
			: state.hosts
		const keyHostResult = isKey ? parseKeyHosts(hosts, existingHosts) : null
		const hostError = keyHostResult?.ok === false ? keyHostResult.error : null
		const update = (patch: Partial<KeyFormState>) => {
			setForm({ ...state, ...patch })
		}
		if (saved) {
			const approvalHref = input.forNeed
				? credentialNeedApprovalHref({
						...input.forNeed,
						credentialId: saved.id,
					})
				: null
			return (
				<section css={cardCss} data-testid="connect-credential-saved">
					{savedWarning ? (
						<p
							css={{ margin: 0, color: colors.warningText }}
							role="status"
							data-testid="connect-credential-save-warning"
						>
							{savedWarning}
						</p>
					) : null}
					<p css={{ margin: 0 }}>
						<strong>{saved.name}</strong> is saved. Return to your agent and
						continue.
					</p>
					{approvalHref && input.forNeed ? (
						<p css={{ margin: 0 }}>
							If <code>{input.forNeed.packageKodyId}</code> should always use it
							for <code>{input.forNeed.needKey}</code>,{' '}
							<SiteLink
								href={approvalHref}
								data-testid="connect-credential-approve"
							>
								make it your default
							</SiteLink>
							.
						</p>
					) : null}
					<Button
						href={orgResourcePath(
							input.orgSlug,
							'credentials',
							encodeURIComponent(saved.id),
						)}
						variant="secondary"
						size="md"
					>
						View credential
					</Button>
				</section>
			)
		}
		const nameField = (
			<div css={fieldCss}>
				<label htmlFor="connect-credential-name" css={fieldLabelCss}>
					Name
				</label>
				<Input
					id="connect-credential-name"
					required
					pattern={keyNamePattern}
					onInvalid={(event) => {
						const details = event.currentTarget.closest('details')
						if (details) details.open = true
					}}
					value={state.name}
					placeholder="OPENAI_API_KEY"
					onChange={(event) => {
						setSeededReplaceLocksForId(null)
						update({
							name: event.currentTarget.value,
							replaceExisting: false,
						})
					}}
				/>
				<span css={mutedCss}>
					{isKey ? (
						<>
							Packages declare a need and use it through{' '}
							<code>credential(key)</code>. They never see the value.
						</>
					) : (
						'Packages ask Kody to use it by name. They never see the value.'
					)}
				</span>
			</div>
		)
		const existingCredentialNotice = kindConflict ? (
			<p css={errorCss} data-testid="connect-credential-kind-conflict">
				{kindConflict}
			</p>
		) : existing ? (
			<label
				css={{
					display: 'flex',
					gap: spacing.sm,
					alignItems: 'center',
				}}
			>
				<Checkbox
					checked={state.replaceExisting}
					data-testid="connect-credential-replace"
					onChange={(event) => {
						const replaceExisting = event.currentTarget.checked
						const seedLocks =
							replaceExisting && seededReplaceLocksForId !== existing.id
						if (seedLocks) setSeededReplaceLocksForId(existing.id)
						update({
							replaceExisting,
							allowedPackages: seedLocks
								? [
										...new Set([
											...(existing.lockedToPackageIds ?? []),
											...state.allowedPackages,
										]),
									]
								: state.allowedPackages,
							provider:
								replaceExisting && !state.provider.trim()
									? (existing.provider ?? '')
									: state.provider,
						})
					}}
				/>
				<span>
					{isKey ? (
						<>
							A credential named <code>{existing.name}</code> already exists.
							Replace it using the allowed hosts and package access below.
						</>
					) : (
						<>
							A credential named <code>{existing.name}</code> already exists.
							Replace it (edit package locks below; its hosts become the ones
							below).
						</>
					)}
				</span>
			</label>
		) : null
		const keyHostsField = isKey ? (
			<Field
				label="Allowed hosts"
				description={
					<>
						{hostsHint(kind)} Enter one host per line or separate hosts with
						commas.
						{state.replaceExisting
							? ' Leave blank to keep the current hosts.'
							: ' With no hosts, Kody won’t send the value to any host.'}
					</>
				}
				error={hostError}
			>
				<Textarea
					id="connect-credential-hosts"
					rows={2}
					value={hosts}
					placeholder="api.example.com"
					onChange={(event) => {
						// An error can open the disclosure before its queued toggle event.
						// Keep the editor visible when this edit clears the error.
						if (hostError) setAdvancedOpen(true)
						setEditedKeyHosts(event.currentTarget.value)
					}}
				/>
			</Field>
		) : null
		const valueFields =
			kind === 'login' ? (
				renderLoginFields({ state, update })
			) : (
				<div css={fieldCss}>
					<label htmlFor="connect-credential-value" css={fieldLabelCss}>
						Value
					</label>
					<PasswordRevealInput
						id="connect-credential-value"
						required
						autoFocus={!isKey && Boolean(state.name)}
						{...passwordManagerIgnoreProps}
						value={state.value}
						placeholder={valuePlaceholder(kind)}
						revealNoun="value"
						revealed={showValue}
						onRevealedChange={(next) => {
							setShowValue(next)
						}}
						onChange={(event) => update({ value: event.currentTarget.value })}
					/>
					<span css={mutedCss}>
						Only Kody sees the value. Agents and package code never do.
					</span>
				</div>
			)
		const configurationFields = (
			<>
				{isKey ? null : (
					<div css={fieldCss}>
						<label htmlFor="connect-credential-hosts" css={fieldLabelCss}>
							Hosts <span css={labelHintCss}>(one per line)</span>
						</label>
						<Textarea
							id="connect-credential-hosts"
							rows={2}
							required
							value={state.hosts}
							placeholder="api.example.com or *.example.com"
							onChange={(event) => update({ hosts: event.currentTarget.value })}
						/>
						<span css={mutedCss}>{hostsHint(kind)}</span>
					</div>
				)}
				{kind === 'login' ? renderLoginExchange({ state, update }) : null}
				<div css={fieldCss}>
					<label htmlFor="connect-credential-provider" css={fieldLabelCss}>
						Provider <span css={labelHintCss}>(optional)</span>
					</label>
					<Input
						id="connect-credential-provider"
						value={state.provider}
						placeholder="openai"
						onChange={(event) =>
							update({ provider: event.currentTarget.value })
						}
					/>
				</div>
				<div css={fieldCss}>
					<label htmlFor="connect-credential-description" css={fieldLabelCss}>
						Description <span css={labelHintCss}>(optional)</span>
					</label>
					<Input
						id="connect-credential-description"
						value={state.description}
						onChange={(event) =>
							update({ description: event.currentTarget.value })
						}
					/>
				</div>
				<PackageAccessField
					state={state}
					packages={input.packages}
					orgSlug={input.orgSlug}
					packageKeys={isKey}
					update={update}
				/>
				<div css={fieldCss}>
					<label htmlFor="connect-credential-expires" css={fieldLabelCss}>
						Expires <span css={labelHintCss}>(optional)</span>
					</label>
					<Input
						id="connect-credential-expires"
						type="date"
						value={expiresAtDateValue(state.expiresAt)}
						onChange={(event) =>
							update({ expiresAt: event.currentTarget.value })
						}
					/>
					{expiresAtHasTime(state.expiresAt) ? (
						<span css={mutedCss} data-testid="connect-credential-expires-time">
							The link sets {state.expiresAt} (UTC). Pick a date to change it.
						</span>
					) : null}
					{existing?.expiresAt && state.replaceExisting && !state.expiresAt ? (
						<span css={mutedCss}>Leave empty to keep its current expiry.</span>
					) : null}
				</div>
			</>
		)
		return (
			<section css={cardCss} data-testid="connect-credential-key-form">
				<form
					{...passwordManagerIgnoreProps}
					css={{ display: 'grid', gap: spacing.md }}
					onSubmit={(event) => {
						void saveKey(event, kind, { ...state, hosts })
					}}
				>
					{collapseKeyConfiguration ? (
						<>
							<p css={mutedCss} data-testid="connect-credential-summary">
								Saving{' '}
								<strong css={{ color: colors.text }}>{state.name}</strong>
								{keyHostResult?.ok && keyHostResult.hosts.length > 0 ? (
									<>
										{' for '}
										<strong css={{ color: colors.text }}>
											{keyHostResult.hosts.join(', ')}
										</strong>
										. Change either under Advanced configuration.
									</>
								) : hostError ? (
									'. Fix its sites under Advanced configuration.'
								) : (
									', but no sites are allowed yet, so Kody will not send it anywhere. Add one under Advanced configuration.'
								)}
							</p>
							{valueFields}
							{existingCredentialNotice}
							<details
								css={accountDisclosureCss}
								open={advancedOpen || hostError !== null}
								onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
							>
								<summary
									onClick={(event) => {
										if (hostError) event.preventDefault()
									}}
								>
									Advanced configuration
								</summary>
								<Stack>
									{renderKindChooser({ query, href })}
									{nameField}
									{keyHostsField}
									{configurationFields}
								</Stack>
							</details>
						</>
					) : (
						<>
							{nameField}
							{existingCredentialNotice}
							{keyHostsField}
							{valueFields}
							{configurationFields}
						</>
					)}
					{input.linkProblem ? (
						<p css={errorCss} data-testid="connect-credential-link-problem">
							{input.linkProblem}
						</p>
					) : null}
					{message ? (
						<div
							role="alert"
							css={{
								display: 'grid',
								gap: spacing.sm,
								justifyItems: 'start',
							}}
						>
							<p css={errorCss} data-testid="connect-credential-message">
								{message}
							</p>
							<CopyTextButton
								value={orgScopedAgentPrompt(
									input.prompt(message),
									input.orgSlug,
								)}
								idleLabel="Copy prompt for your agent"
							/>
						</div>
					) : null}
					<Button
						type="submit"
						disabled={
							saving ||
							hostError !== null ||
							input.linkProblem !== null ||
							kindConflict !== null
						}
						data-testid="connect-credential-save"
						variant="primary"
						size="md"
						mobileFullWidth
						css={primaryButtonCss}
						pending={saving}
						pendingLabel="Saving…"
					>
						{isKey ? 'Save key' : 'Save credential'}
					</Button>
				</form>
			</section>
		)
	}
	const state = form as KeyFormState
	const pathOrgSlug = orgSlugFromPathname(
		new URL(href, 'http://localhost').pathname,
	)
	const orgSlug = data?.orgSlug ?? ''
	const selected = query.kind ?? 'secret'
	const prefilledKeyHosts = parseKeyHosts(query.allowedHosts.join('\n'), [])
	const collapseKeyConfiguration =
		selected === 'secret' &&
		query.name !== null &&
		validKeyName.test(query.name) &&
		prefilledKeyHosts.ok &&
		prefilledKeyHosts.hosts.length > 0
	const catalog = !manual && credentialCatalogMode(search)
	const agentFirst = !manual && credentialCreateShowsAgentFirst(search)
	const matches = data ? findMatchingCredentials(data.credentials, query) : []
	const packages = data?.packages ?? []
	const existing = findExistingOrgKey(
		data?.credentials ?? [],
		state.name,
		keyFormPackageId(state, selected),
	)
	const linkProblem = data ? keyLinkProblem({ query, packages }) : null
	const scopedPackage =
		query.packageScopedTo === null || (selected && selected !== 'secret')
			? null
			: (packages.find((entry) => entry.id === query.packageScopedTo) ?? null)
	const pageUrl =
		typeof window === 'undefined'
			? href
			: new URL(href, window.location.origin).toString()
	return (
		<AccountManagementShell layout="form">
			<section css={stackedPageCss} data-testid="connect-credential">
				<header css={pageHeaderCss}>
					{query.kind ? (
						<span css={pageEyebrowCss}>Add a credential</span>
					) : null}
					<h1 css={pageTitleCss}>
						{query.kind
							? credentialCreateTitle(query.kind)
							: 'Add a credential'}
					</h1>
					<p css={pageDescriptionCss}>
						{query.packageKodyId && query.needKey ? (
							<>
								For <code>{query.packageKodyId}</code>, which needs{' '}
								<code>{query.needKey}</code>.{' '}
							</>
						) : null}
						{scopedPackage ? (
							<>
								Only <code>{scopedPackage.kodyId}</code> can read this key.{' '}
							</>
						) : null}
						Kody keeps the value and places it on requests for you. It never
						appears to agents or package code.
					</p>
				</header>

				{orgSlug ? (
					<WorkspaceScopeNotice
						action="Creating in"
						slug={orgSlug}
						personal={!data?.teamOrg}
						detail="This credential will belong to this workspace and run as it. It can’t be moved to another workspace later, so switch first if this is the wrong one."
					/>
				) : null}

				{renderMatches({ matches, orgSlug })}

				{orgSlug && catalog ? (
					<ServicePicker orgSlug={orgSlug} mode={catalog} />
				) : null}

				{agentFirst ? (
					<section
						css={{ ...cardCss, display: 'grid', gap: spacing.md }}
						aria-labelledby="connect-credential-agent-first-title"
						data-testid="connect-credential-agent-first"
					>
						<h2 id="connect-credential-agent-first-title" css={cardTitleCss}>
							Let your agent set it up
						</h2>
						<p css={mutedCss}>
							For a service you can’t find, ask your agent to prepare a setup
							link. Enter any secret in Kody, never in chat.
						</p>
						<div
							css={{
								display: 'flex',
								flexWrap: 'wrap',
								gap: spacing.sm,
								alignItems: 'center',
							}}
						>
							<CopyTextButton
								value={orgScopedAgentPrompt(
									credentialCreateStartPrompt({ orgSlug, pageUrl }),
									orgSlug,
								)}
								idleLabel="Copy prompt"
								variant="primary"
							/>
							<Button
								type="button"
								variant="secondary"
								size="md"
								data-testid="connect-credential-manual"
								onClick={() => setManual(true)}
							>
								Create one manually
							</Button>
						</div>
					</section>
				) : (
					<>
						{collapseKeyConfiguration ? null : (
							<section
								ref={manualFormFocusRef}
								tabIndex={-1}
								aria-label="Credential kind"
								css={{ display: 'grid', gap: spacing.sm, outline: 'none' }}
							>
								{renderKindChooser({ query, href })}
							</section>
						)}

						{renderKindBody({
							kind: selected,
							credentials: data?.credentials,
							search,
							orgSlug,
							valueForm: (kind) =>
								renderKeyForm({
									kind,
									state,
									existing,
									orgSlug,
									packages,
									linkProblem,
									forNeed:
										pathOrgSlug && query.packageKodyId && query.needKey
											? {
													orgSlug: pathOrgSlug,
													packageKodyId: query.packageKodyId,
													needKey: query.needKey,
												}
											: null,
									prompt: (error) =>
										credentialCreateAgentPrompt({
											kind,
											query,
											pageUrl,
											error,
										}),
								}),
						})}
					</>
				)}
			</section>
		</AccountManagementShell>
	)
}

function renderKindBody(input: {
	kind: CredentialKind
	credentials: ReadonlyArray<CredentialListItem> | undefined
	search: URLSearchParams
	orgSlug: string
	valueForm: (kind: ValueFormKind) => ReactNode
}) {
	const mode = credentialCreateMode(input.kind)
	switch (mode) {
		case 'value-form':
			return isValueFormKind(input.kind) ? input.valueForm(input.kind) : null
		case 'handoff': {
			const kind = input.kind === 'oauth' ? 'oauth' : 'mcp'
			const provider = input.search.get('provider')?.trim()
			const href = credentialCreateHandoffHref({
				kind,
				credentials: input.credentials,
				search: input.search,
				orgSlug: input.orgSlug,
			})
			if (!href) return <p role="status">Checking saved connections…</p>
			return (
				<section css={cardCss} data-testid="connect-credential-handoff">
					<p css={{ margin: 0 }}>
						{kind === 'oauth'
							? `Kody sends you to ${provider ? `${provider}'s` : 'the provider’s'} sign-in, then brings you back.`
							: input.search.get('url')?.trim()
								? 'Check the server address and the permissions on the next page. After signing in, return to the package to choose the connection.'
								: 'For a custom server, enter its URL on the next page. Kody will ask you to sign in if needed.'}
					</p>

					<Button
						href={href}
						variant="primary"
						size="md"
						mobileFullWidth
						css={primaryButtonCss}
						data-testid="connect-credential-continue"
						onClick={() => {
							if (kind === 'oauth') persistConnectOauthOrgSlug(input.orgSlug)
						}}
					>
						{kind === 'oauth'
							? 'Continue to connect'
							: 'Continue to add server'}
					</Button>
				</section>
			)
		}
		default: {
			const exhaustive: never = mode
			return exhaustive
		}
	}
}
