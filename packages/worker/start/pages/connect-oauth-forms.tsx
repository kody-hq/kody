import { css, type TokenamiProperties } from '@tokenami/css'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'

import type { FormEvent } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { CopyCard } from './onboarding-mcp-client-cards.tsx'
import {
	buildChangeIntegrationScopesPrompt,
	formatOauthScopeDisclosureLabel,
	resolveOauthScopeMenu,
} from '#universal/oauth-scopes.ts'
import { buildConnectOauthWhatsNextPrompt } from '#universal/connect-oauth-whats-next.ts'

import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	cardCss,
	cardTitleCss,
	descriptionCss,
	detailValueCss as sourceDetailValueCss,
	fieldLabelCss,
	insetCardCss,
	listCss,
} from '#universal/styles/style-primitives.ts'
import type {
	ConnectOauthConfig,
	ConnectOauthNextSteps,
	StoredIntegrationConfig,
} from '#client/routes/connect-oauth-config.ts'
import { renderProviderInstructions } from './connect-oauth-detail.tsx'
import { renderReplaceConfirmation } from './connect-oauth-sections.tsx'
import { connectOauthAdvancedDetailsCss } from './connect-oauth-shared.ts'
import { Input } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

function renderScopePicker(input: {
	config: ConnectOauthConfig
	currentStep: 'setup' | 'connect' | 'device' | 'callback' | 'success'
	offeredScopeMenu: Array<string>
	onToggleScope: (scope: string) => void
	orgSlug?: string | null
	memberConnectionName?: string
}) {
	if (input.currentStep !== 'connect') return null
	const currentConfig = input.config
	const menu = resolveOauthScopeMenu({
		allowedScopes:
			currentConfig.platformAllowedScopes.length > 0
				? currentConfig.platformAllowedScopes
				: input.offeredScopeMenu,
		selectedScopes: currentConfig.scopes,
	})
	if (menu.length === 0 && !currentConfig.pinnedAppSlug) return null
	const selectedCount = currentConfig.scopes.length
	const canAddFromMenu = menu.some(
		(scope) => !currentConfig.scopes.includes(scope),
	)
	return (
		<details
			{...css(connectOauthAdvancedDetailsCss)}
			data-testid="connect-oauth-scopes"
		>
			<summary>
				{formatOauthScopeDisclosureLabel({
					selectedCount,
					menuCount: menu.length,
				})}
			</summary>
			<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
				<p {...css(descriptionCss)}>
					Unchecked scopes are not requested. Defaults stay selected unless you
					change them.
				</p>
				<ul {...css(listCss, { '--list-style': 'none', '--padding-left': 0 })}>
					{menu.map((scope) => (
						<li key={scope}>
							<label
								{...css({
									'--display': 'flex',
									'--align-items': 'flex-start',
									'--gap': spacing.sm,
									'--color': colors.text,
									'--font-size': typography.fontSize.sm,
								})}
							>
								<Checkbox
									checked={currentConfig.scopes.includes(scope)}
									onChange={() => input.onToggleScope(scope)}
								/>
								<code {...css(detailValueCss)}>{scope}</code>
							</label>
						</li>
					))}
				</ul>
				{!canAddFromMenu || currentConfig.platformAllowedScopes.length === 0 ? (
					<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
						<p {...css(descriptionCss)}>
							Need access that is not listed? Copy this prompt for your agent.
							{currentConfig.pinnedAppSlug
								? ' It prepares a link to request more scopes for your connection only.'
								: ' It updates the integration’s reconnect scopes, then asks whether to reconnect this account.'}
						</p>
						<CopyTextButton
							value={buildChangeIntegrationScopesPrompt({
								name: currentConfig.pinnedAppSlug
									? (input.memberConnectionName ?? '')
									: currentConfig.providerKey,
								platform: Boolean(currentConfig.platformAppSlug),
								currentScopes: currentConfig.scopes,
								allowedScopes: currentConfig.platformAllowedScopes,
								orgSlug: input.orgSlug,
								memberAppSlug: currentConfig.pinnedAppSlug,
							})}
							idleLabel="Copy scope prompt"
							variant="secondary"
						/>
					</div>
				) : null}
			</div>
		</details>
	)
}

const detailValueCss = sourceDetailValueCss as TokenamiProperties

export function ConnectOauthCredentialsForm(props: {
	config: ConnectOauthConfig
	existingIntegrationConfig: StoredIntegrationConfig | null
	hasStoredClientId: boolean
	hasStoredClientSecret: boolean
	revealStoredClientSecretField: boolean
	clientIdInput: string
	clientSecretInput: string
	submitting: boolean
	onClientIdInput: (value: string) => void
	onClientSecretInput: (value: string) => void
	onRevealStoredClientSecret: () => void
	onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
	return (
		<section {...css(cardCss)}>
			<h2 {...css(cardTitleCss)}>
				{props.existingIntegrationConfig
					? 'Confirm your app credentials'
					: 'Enter your app credentials'}
			</h2>
			{renderProviderInstructions({
				config: props.config,
				hasStoredClientSecret: props.hasStoredClientSecret,
			})}
			<form
				method="post"
				{...passwordManagerIgnoreProps}
				{...css({ '--display': 'grid', '--gap': spacing.md })}
				onSubmit={props.onSubmit}
			>
				<Field label="Client ID">
					<Input
						name="oauthClientId"
						required
						{...passwordManagerIgnoreProps}
						value={props.clientIdInput}
						onChange={(event) => {
							props.onClientIdInput(event.currentTarget.value)
						}}
					/>
				</Field>
				<p {...css(descriptionCss)}>
					{props.hasStoredClientId
						? 'Stored on the OAuth app for this connection.'
						: 'Saved on the OAuth app when you finish connecting.'}
				</p>
				{props.config.flow === 'confidential' ? (
					props.hasStoredClientSecret &&
					!props.revealStoredClientSecretField ? (
						<section {...css(insetCardCss)}>
							<p {...css({ '--margin': 0, '--color': colors.text })}>
								Using the stored client secret.
							</p>
							<p {...css(descriptionCss)}>
								You can continue without re-entering it.
							</p>
							<Button
								type="button"
								variant="secondary"
								size="md"
								onClick={() => {
									props.onRevealStoredClientSecret()
								}}
							>
								Replace stored client secret
							</Button>
						</section>
					) : (
						<Field label="Client Secret">
							<Input
								name="oauthClientSecret"
								type="password"
								required
								{...passwordManagerIgnoreProps}
								value={props.clientSecretInput}
								onChange={(event) => {
									props.onClientSecretInput(event.currentTarget.value)
								}}
							/>
						</Field>
					)
				) : null}
				<Button
					type="submit"
					disabled={props.submitting}
					variant="primary"
					size="md"
				>
					Save and continue
				</Button>
			</form>
		</section>
	)
}

export function renderConnectStep(input: {
	config: ConnectOauthConfig
	existingConnection: Parameters<
		typeof renderReplaceConfirmation
	>[0]['existingConnection']
	replaceConfirmed: boolean
	submitting: boolean
	offeredScopeMenu: Array<string>
	onConfirmReplace: () => void
	onConnect: () => void
	onToggleScope: (scope: string) => void
	wouldReplace: boolean
	/** Explicit `?org=` target, carried into the copied scope prompt. */
	orgSlug?: string | null
	memberConnectionName?: string
	onEditCredentials?: () => void
	connectLabel?: string
}) {
	return (
		<section {...css(cardCss)}>
			{renderReplaceConfirmation({
				config: input.config,
				existingConnection: input.existingConnection,
				replaceConfirmed: input.replaceConfirmed,
				submitting: input.submitting,
				onConfirm: input.onConfirmReplace,
			})}
			<p {...css({ '--margin': 0, '--color': colors.text })}>
				Connecting authorizes your agent, and any code you run or install, to
				act as you on {input.config.provider} with the access you grant. See the{' '}
				<SiteLink href="/terms" target="_blank" rel="noreferrer noopener">
					Terms
				</SiteLink>
				.
			</p>
			{/* The primary button yields to the replace confirmation so a
			    different-app overwrite is never one ambient click away. */}
			{input.wouldReplace && !input.replaceConfirmed ? null : (
				<Button
					type="button"
					disabled={input.submitting}
					variant="primary"
					size="md"
					onClick={() => {
						input.onConnect()
					}}
				>
					{input.connectLabel ??
						(input.config.flow === 'device'
							? 'Start device authorization'
							: `Continue to ${input.config.provider}`)}
				</Button>
			)}
			{input.onEditCredentials ? (
				<Button
					type="button"
					disabled={input.submitting}
					variant="secondary"
					size="md"
					onClick={input.onEditCredentials}
				>
					Edit app credentials
				</Button>
			) : null}
			{input.wouldReplace && !input.replaceConfirmed
				? null
				: renderScopePicker({
						config: input.config,
						currentStep: 'connect',
						offeredScopeMenu: input.offeredScopeMenu,
						onToggleScope: input.onToggleScope,
						orgSlug: input.orgSlug,
						memberConnectionName: input.memberConnectionName,
					})}
		</section>
	)
}

export function renderDeviceStep(input: {
	config: ConnectOauthConfig
	userCode: string
	verificationUri: string
	verificationUriComplete: string | null
	expiresIn: number
	polling: boolean
	errorMessage: string | null
	onRestart: () => void
}) {
	const verificationHref =
		input.verificationUriComplete || input.verificationUri
	const minutes = Math.floor(input.expiresIn / 60)
	const seconds = input.expiresIn % 60
	const expiryLabel =
		input.expiresIn <= 0
			? 'Expired'
			: minutes > 0
				? `${minutes}m ${seconds.toString().padStart(2, '0')}s`
				: `${seconds}s`
	return (
		<section {...css(cardCss)} data-testid="connect-oauth-device-step">
			{input.errorMessage ? (
				<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
					<p {...css({ '--margin': 0, '--color': colors.text })}>
						{input.errorMessage}
					</p>
					<Button
						type="button"
						variant="primary"
						size="md"
						onClick={() => {
							input.onRestart()
						}}
					>
						Start again
					</Button>
				</div>
			) : (
				<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
					<p {...css({ '--margin': 0, '--color': colors.text })}>
						Enter this code at {input.config.provider} to authorize access.
					</p>
					<div
						{...css(insetCardCss, {
							'--display': 'grid',
							'--gap': spacing.sm,
							'--justify-items': 'center',
							'--text-align': 'center',
						})}
					>
						<span {...css(fieldLabelCss)}>Your code</span>
						<code
							data-testid="connect-oauth-user-code"
							{...css(detailValueCss, {
								'--font-size': typography.fontSize.xl,
								'--letter-spacing': '0.08em',
								'--font-weight': typography.fontWeight.semibold,
							})}
						>
							{input.userCode}
						</code>
						<CopyTextButton
							value={input.userCode}
							idleLabel="Copy code"
							variant="secondary"
						/>
					</div>
					<p {...css(descriptionCss)}>
						{input.polling
							? 'Waiting for approval…'
							: 'Checking authorization status…'}{' '}
						Code expires in {expiryLabel}.
					</p>
					<TextLink
						reloadDocument
						href={verificationHref}
						target="_blank"
						rel="noreferrer noopener"
					>
						Open {input.config.provider} to enter the code
					</TextLink>
					<Button
						type="button"
						variant="secondary"
						size="md"
						onClick={() => {
							input.onRestart()
						}}
					>
						Cancel
					</Button>
				</div>
			)}
		</section>
	)
}

export function renderSuccessCard(input: {
	connectionHref: string
	config: ConnectOauthConfig
	nextSteps: ConnectOauthNextSteps | null
	orgSlug: string | null | undefined
}) {
	return (
		<section {...css(cardCss)}>
			<div
				data-testid="connect-oauth-whats-next"
				{...css(insetCardCss, { '--display': 'grid', '--gap': spacing.sm })}
			>
				<h2 {...css(cardTitleCss)}>What's next?</h2>
				<p {...css(descriptionCss)}>
					Not sure what to do next? Ask your agent:
				</p>
				<CopyCard
					label="Prompt"
					value={orgScopedAgentPrompt(
						input.nextSteps?.prompt ??
							buildConnectOauthWhatsNextPrompt({
								service: input.config.providerKey,
								connectionName: input.config.providerKey,
							}),
						input.orgSlug,
					)}
					copyLabel="Copy prompt"
				/>
			</div>
			<TextLink href={input.connectionHref}>View this connection</TextLink>
		</section>
	)
}
