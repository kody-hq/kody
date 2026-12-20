import { css } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'

import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useState, type FormEvent } from 'react'
import { revokeOrgAppMemberConnectionFn } from '#start/server/org-member-connections'
import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'
import { SiteLink } from '../components/site-link.tsx'
import type {
	ConnectOauthExistingConnection,
	ConnectOauthLoaderData,
} from '#universal/loader-data.ts'
import { docHref } from '#universal/docs-nav.ts'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { buildConnectOauthFailureAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import { buildIncompleteConnectOauthPrompt } from '#universal/oauth-scopes.ts'
import { isConnectOauthCallbackUrl } from '#universal/oauth-connect.ts'

import { ProviderMark } from '../components/provider-icons.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	cardCss,
	descriptionCss,
	getAccentCalloutCss,
	insetCardCss,
	listCss,
	pageDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import {
	connectOauthChooserFilterMinOptions,
	connectOauthChooserListMaxHeight,
	connectOauthChooserOptionMarkSize,
	filterConnectOauthChooserOptions,
} from '#client/routes/connect-oauth-chooser-list.ts'
import type { ConnectOauthConfig } from '#client/routes/connect-oauth-config.ts'
import type {
	ConnectOauthChooserOption,
	ConnectOauthStatusTone,
	ConnectOauthStep,
} from './connect-oauth-shared.ts'
import { Input } from '../components/input.tsx'

/**
 * True when saving `next` would swap the OAuth app behind a live
 * bring-your-own connection (client ID or another app-identity field
 * changed). Mirrors the server guard in `integrations/service.ts`.
 */
export function wouldReplaceLiveApp(input: {
	next: ConnectOauthConfig
	existingConnection: ConnectOauthExistingConnection | null
}) {
	const existing = input.existingConnection
	if (input.next.platformAppSlug) return false
	if (existing?.lane !== 'user' || !existing.connected || !existing.identity) {
		return false
	}
	const identity = existing.identity
	return (
		identity.clientId !== input.next.clientId ||
		identity.tokenUrl !== input.next.tokenUrl ||
		(identity.authorizeUrl ?? null) !== (input.next.authorizeUrl ?? null) ||
		(identity.deviceAuthorizationUrl ?? null) !==
			(input.next.deviceAuthorizationUrl ?? null) ||
		identity.flow !== input.next.flow
	)
}

/**
 * A stored confidential secret is bound to the saved client ID. Editing the
 * client ID must collect a new secret before token exchange, or the callback
 * fails with "No saved client secret matches this OAuth app configuration."
 */
export function storedClientSecretApplies(input: {
	hasStoredClientSecret: boolean
	storedClientId: string
	nextClientId: string
}) {
	return (
		input.hasStoredClientSecret &&
		input.nextClientId.trim() === input.storedClientId.trim()
	)
}

export function suggestNewConnectionName(providerKey: string) {
	return `${providerKey}-2`
}

/** Same rule as `integrationNameSchema`, plus "not the name being kept". */
export function newConnectionNameError(value: string, currentKey: string) {
	const key = normalizeProviderKey(value)
	if (!/[a-z0-9]/.test(key)) {
		return 'Connection name must contain letters or numbers.'
	}
	if (key === currentKey) {
		return `Pick a name other than ${currentKey}.`
	}
	return null
}

export type LiveReplaceState = {
	mode: 'choose' | 'new-name'
	newName: string
	nameError: string | null
}

export function renderLiveAppReplaceWarning(input: {
	connectionName: string
	existingConnection: ConnectOauthExistingConnection
	state: LiveReplaceState
	submitting: boolean
	onReplace: () => void
	onChooseNewName: () => void
	onNewNameInput: (value: string) => void
	onSaveAsNew: (event: FormEvent<HTMLFormElement>) => void
	onCancel: () => void
}) {
	const { connectionName, existingConnection, state } = input
	return (
		<section
			{...css(insetCardCss, { '--display': 'grid', '--gap': spacing.sm })}
			role="alert"
			data-testid="connect-live-replace-warning"
		>
			<p
				{...css({
					'--margin': 0,
					'--color': colors.text,
					'--font-weight': 600,
				})}
			>
				This replaces the OAuth app your {connectionName} connection uses.
			</p>
			<p {...css(descriptionCss)}>
				{connectionName} is connected through the{' '}
				<strong>{existingConnection.appName}</strong> app. Saving a different
				client ID rewrites that app: the existing connection stops working until
				you reconnect it. To keep it working, save the new app as a separate
				connection instead.
			</p>
			{state.mode === 'choose' ? (
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
						'--align-items': 'center',
					})}
				>
					<Button
						type="button"
						disabled={input.submitting}
						variant="secondary"
						size="md"
						onClick={input.onReplace}
						data-testid="connect-live-replace-confirm"
					>
						Replace this app
					</Button>
					<Button
						type="button"
						disabled={input.submitting}
						variant="secondary"
						size="md"
						onClick={input.onChooseNewName}
						data-testid="connect-live-replace-save-new"
					>
						Save as a new connection
					</Button>
					<Button
						type="button"
						disabled={input.submitting}
						variant="secondary"
						size="md"
						onClick={input.onCancel}
					>
						Cancel
					</Button>
				</div>
			) : (
				<form
					{...css({ '--display': 'grid', '--gap': spacing.sm })}
					onSubmit={input.onSaveAsNew}
					data-testid="connect-live-replace-new-form"
				>
					<Field label="New connection name">
						<Input
							name="newConnectionName"
							required
							value={state.newName}
							aria-invalid={state.nameError ? true : undefined}
							aria-describedby={
								state.nameError ? 'connect-new-name-error' : undefined
							}
							onChange={(event) => {
								input.onNewNameInput(event.currentTarget.value)
							}}
						/>
					</Field>
					{state.nameError ? (
						<p
							id="connect-new-name-error"
							{...css(descriptionCss, { '--color': colors.danger })}
						>
							{state.nameError}
						</p>
					) : (
						<p {...css(descriptionCss)}>
							{connectionName} keeps its current app and tokens.
						</p>
					)}
					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': spacing.sm,
							'--align-items': 'center',
						})}
					>
						<Button
							type="submit"
							disabled={input.submitting}
							variant="primary"
							size="md"
							data-testid="connect-live-replace-new-submit"
						>
							Save as new connection
						</Button>
						<Button
							type="button"
							disabled={input.submitting}
							variant="secondary"
							size="md"
							onClick={input.onCancel}
						>
							Cancel
						</Button>
					</div>
				</form>
			)}
		</section>
	)
}

export function wouldReplaceDifferentApp(input: {
	config: ConnectOauthConfig | null
	existingConnection: ConnectOauthExistingConnection | null
}) {
	if (!input.config || !input.existingConnection) return false
	return input.existingConnection.lane === 'platform'
}

export function renderReplaceConfirmation(input: {
	config: ConnectOauthConfig
	existingConnection: ConnectOauthExistingConnection | null
	replaceConfirmed: boolean
	submitting: boolean
	onConfirm: () => void
}) {
	if (
		!wouldReplaceDifferentApp({
			config: input.config,
			existingConnection: input.existingConnection,
		}) ||
		input.replaceConfirmed
	) {
		return null
	}
	const existingLabel =
		input.existingConnection?.lane === 'platform'
			? `the built-in ${input.existingConnection.appSlug} integration`
			: 'your own OAuth app'
	return (
		<div {...css(insetCardCss)}>
			<p
				{...css({
					'--margin': 0,
					'--color': colors.text,
					'--font-weight': 600,
				})}
			>
				You already have a {input.config.providerKey} connection using{' '}
				{existingLabel}.
			</p>
			<p {...css(descriptionCss)}>
				Continuing replaces its tokens and scopes. You can also keep it and
				connect under a different name.
			</p>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.sm,
					'--align-items': 'center',
				})}
			>
				<Button
					type="button"
					disabled={input.submitting}
					variant="secondary"
					size="md"
					onClick={() => {
						input.onConfirm()
					}}
					data-testid="connect-replace-confirm"
				>
					Replace {input.config.providerKey}
				</Button>
			</div>
		</div>
	)
}

export function renderCallbackPending() {
	return (
		<section {...css(cardCss)} data-testid="connect-oauth-callback">
			<p {...css({ '--margin': 0, '--color': colors.text })}>
				Finishing the connection…
			</p>
		</section>
	)
}

export function renderChooser(input: {
	chooserOptions: Array<ConnectOauthChooserOption>
	chooserFilter: string
	onFilterChange: (value: string) => void
	onFilterInput?: (node: HTMLInputElement) => void
	onFilterDetach?: (node: HTMLInputElement) => void
	pinnedOnly?: boolean
}) {
	const showFilter =
		input.chooserOptions.length > connectOauthChooserFilterMinOptions
	const visibleOptions = showFilter
		? filterConnectOauthChooserOptions(
				input.chooserOptions,
				input.chooserFilter,
			)
		: input.chooserOptions
	return (
		<section {...css(cardCss)} data-testid="connect-oauth-chooser">
			<p {...css({ '--margin': 0, '--color': colors.text })}>
				{input.pinnedOnly
					? 'Choose an organization app to connect your own account.'
					: 'Pick a service to connect. Saved integrations start from a name alone.'}
			</p>
			{showFilter ? (
				<Input
					type="text"
					role="searchbox"
					inputMode="search"
					autoComplete="off"
					placeholder="Filter services"
					aria-label="Filter services"
					data-testid="connect-oauth-chooser-filter"
					value={input.chooserFilter}
					onChange={(event) => input.onFilterChange(event.currentTarget.value)}
				/>
			) : null}
			{input.chooserOptions.length > 0 ? (
				visibleOptions.length > 0 ? (
					<ul
						data-testid="connect-oauth-chooser-list"
						{...css(listCss, {
							'--list-style': 'none',
							'--padding-left': 0,
							'--margin': 0,
							'--display': 'grid',
							'--gap': spacing.sm,
							'--max-height': connectOauthChooserListMaxHeight,
							'--overflow-y': 'auto',
						})}
					>
						{visibleOptions.map((option) => (
							<li key={option.id}>
								<SiteLink
									href={option.href}
									{...css(insetCardCss, {
										'--display': 'grid',
										'--grid-template-columns': 'auto 1fr',
										'--gap': spacing.sm,
										'--align-items': 'center',
										'--text-decoration': 'none',
										'--color': 'currentColor',
									})}
								>
									<ProviderMark
										providerKey={option.providerKey}
										label={option.label}
										logoPath={option.logoPath}
										autoLogoPath={option.autoLogoPath}
										catalogLogoPath={option.catalogLogoPath}
										size={connectOauthChooserOptionMarkSize}
									/>
									<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
										<strong {...css({ '--color': colors.text })}>
											{option.label}
										</strong>
										<span {...css(descriptionCss)}>{option.detail}</span>
									</span>
								</SiteLink>
							</li>
						))}
					</ul>
				) : (
					<p {...css(descriptionCss)}>No services match that filter.</p>
				)
			) : (
				<p {...css(descriptionCss)}>No saved connections are ready yet.</p>
			)}
			{input.pinnedOnly ? null : (
				<p {...css(descriptionCss)}>
					Need a service that is not listed?{' '}
					<TextLink href={docHref('oauth')}>Bring your own OAuth app</TextLink>.
				</p>
			)}
		</section>
	)
}

export function renderIncompleteConfig(
	provider: string,
	orgSlug: string | null | undefined,
) {
	return (
		<section {...css(cardCss)} data-testid="connect-oauth-incomplete">
			<p {...css({ '--margin': 0, '--color': colors.text })}>
				Kody does not have enough OAuth configuration to connect {provider} from
				this URL.
			</p>
			<p {...css(descriptionCss)}>
				Copy this prompt for your agent so it can fill in the authorize and
				token URLs and send you a complete link.
			</p>
			<ErrorAgentPromptButton
				prompt={buildIncompleteConnectOauthPrompt({ provider, orgSlug })}
				variant="primary"
			/>
			<p {...css(descriptionCss)}>
				Or start from a known service on the{' '}
				<TextLink href="/connect/oauth">connect page</TextLink>.
			</p>
		</section>
	)
}

export function renderStatusCallout(input: {
	statusTone: ConnectOauthStatusTone
	statusMessage: string
	currentStep: ConnectOauthStep
	provider?: string | null
	connectionName?: string | null
	orgSlug?: string | null
	includePrompt?: boolean
}) {
	if (
		input.statusTone !== 'error' &&
		input.statusMessage.startsWith('Loading ')
	)
		return <LoadingIndicator label={input.statusMessage} />
	if (input.statusTone === 'error') {
		return (
			<div
				role="alert"
				{...css(
					getAccentCalloutCss({
						accentColor: colors.error,
					}),
				)}
			>
				<p {...css({ '--margin': 0, '--color': colors.error })}>
					{input.statusMessage}
				</p>
				{input.includePrompt === false ? null : (
					<ErrorAgentPromptButton
						prompt={buildConnectOauthFailureAgentPrompt({
							statusMessage: input.statusMessage,
							provider: input.provider,
							connectionName: input.connectionName,
							orgSlug: input.orgSlug,
						})}
					/>
				)}
			</div>
		)
	}
	if (input.currentStep === 'callback') {
		return <p {...css(pageDescriptionCss)}>{input.statusMessage}</p>
	}
	return null
}

export function renderPinnedConnectNotice(input: {
	pinnedConnect: Pick<
		NonNullable<ConnectOauthLoaderData['pinnedConnect']>,
		'appSlug' | 'appLabel' | 'orgSlug'
	> & { connectionName?: string }
}) {
	const appName = input.pinnedConnect.appLabel || input.pinnedConnect.appSlug
	return (
		<div
			role="note"
			{...css(getAccentCalloutCss({ accentColor: colors.primary }))}
		>
			<p {...css({ '--margin': 0, '--font-weight': 600 })}>
				Connect your own account
			</p>
			<p {...css({ '--margin': 0 })}>
				You are connecting your own account through the {appName} OAuth app of
				the {input.pinnedConnect.orgSlug} org.{' '}
				{input.pinnedConnect.connectionName ? (
					<>
						Your connection is{' '}
						<strong>{input.pinnedConnect.connectionName}</strong>.{' '}
					</>
				) : null}
				Reconnecting does not change a shared org connection. Your connection
				works only in {input.pinnedConnect.orgSlug}, only in your own runs. Org
				admins can see that it exists and revoke it, but never use it or read
				its tokens. Leaving the org removes it.
			</p>
		</div>
	)
}

export function PinnedConnectionActions({
	pinnedConnect,
	onReconnect,
	onDisconnect,
}: {
	pinnedConnect: NonNullable<ConnectOauthLoaderData['pinnedConnect']>
	onReconnect: () => void
	onDisconnect: () => void
}) {
	const [confirming, setConfirming] = useState(false)
	const [disconnecting, setDisconnecting] = useState(false)
	const [message, setMessage] = useState<string | null>(null)
	const existing = pinnedConnect.existing
	if (!existing) return null
	const { credentialId, accountLabel } = existing
	async function disconnect() {
		if (!confirming) {
			setConfirming(true)
			return
		}
		setConfirming(false)
		setDisconnecting(true)
		try {
			await revokeOrgAppMemberConnectionFn({
				data: { orgSlug: pinnedConnect.orgSlug, credentialId },
			})
			onDisconnect()
		} catch (error) {
			setMessage(
				error instanceof Error
					? error.message
					: 'Unable to disconnect your account.',
			)
		} finally {
			setDisconnecting(false)
		}
	}
	return (
		<section {...css(cardCss)} data-testid="pinned-connection-actions">
			<p>
				Your account{accountLabel ? ` (${accountLabel})` : ''} is already
				connected.
			</p>
			<p {...css(descriptionCss)}>
				Use this credential as it is, or reconnect to sign in again.
			</p>
			<div
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
				})}
			>
				<Button
					type="button"
					variant="primary"
					disabled={disconnecting}
					onClick={() =>
						setMessage(
							'Your existing credential is ready to use in your runs in this organization.',
						)
					}
				>
					Use existing credential
				</Button>
				<Button
					type="button"
					variant="secondary"
					disabled={disconnecting}
					onClick={onReconnect}
				>
					Reconnect
				</Button>
				<Button
					type="button"
					variant="danger"
					disabled={disconnecting}
					onBlur={() => setConfirming(false)}
					onClick={() => void disconnect()}
				>
					{disconnecting
						? 'Disconnecting…'
						: confirming
							? 'Confirm disconnect'
							: 'Disconnect'}
				</Button>
			</div>
			{message ? (
				<p role="status" {...css(descriptionCss)}>
					{message}
				</p>
			) : null}
		</section>
	)
}

/** Why `mode=personal` cannot connect on this page. */
export function renderPinnedConnectError(message: string) {
	return (
		<div
			role="alert"
			{...css(getAccentCalloutCss({ accentColor: colors.error }))}
		>
			<p {...css({ '--margin': 0, '--color': colors.error })}>{message}</p>
		</div>
	)
}

export function connectOauthHeaderTitle(input: {
	config: ConnectOauthConfig | null
	requestedProvider: string | null
	statusTone: ConnectOauthStatusTone
	href: string
}) {
	if (input.config) return `Connect ${input.config.provider}`
	if (input.requestedProvider) return `Connect ${input.requestedProvider}`
	if (
		input.statusTone !== 'error' &&
		isConnectOauthCallbackUrl(new URL(input.href, 'https://kody.local'))
	) {
		return 'Completing connection'
	}
	return 'Connect an account'
}

export function connectOauthHeaderDescription(input: {
	config: ConnectOauthConfig | null
	requestedProvider: string | null
	hasConfigError: boolean
	statusTone: ConnectOauthStatusTone
	statusMessage: string
	currentStep: ConnectOauthStep
	href: string
}) {
	if (input.statusTone === 'error') return null
	if (input.currentStep === 'callback') return null
	if (
		!input.config &&
		isConnectOauthCallbackUrl(new URL(input.href, 'https://kody.local'))
	) {
		return null
	}
	if (!input.config) {
		if (input.requestedProvider && input.hasConfigError) {
			return 'This URL is missing the provider endpoints needed to start OAuth.'
		}
		if (!input.requestedProvider) {
			return 'Choose one of your saved integrations.'
		}
		return input.statusMessage
	}
	if (input.currentStep === 'success') return "You're connected."
	if (input.currentStep === 'setup') {
		return `Create an OAuth app on ${input.config.provider}, register the redirect URL, and paste the credentials below.`
	}
	return `Continue to ${input.config.provider} to approve access.`
}
