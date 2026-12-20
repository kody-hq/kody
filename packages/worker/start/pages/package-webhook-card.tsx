import { css, type TokenamiProperties } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'

import {
	AccountManagementMessage,
	IdValue,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import {
	packageWebhookCardId,
	type WebhookIntent,
	webhookModeLabel,
	webhookStatusColor,
	webhookStatusLabel,
	webhooksDocHref,
} from '#client/routes/webhooks-shared.ts'
import { CopyCard } from './onboarding-mcp-client-cards.tsx'
import type { PackageWebhookListItem } from '#universal/loader-data.ts'
import { packageCredentialsTabHref } from '#universal/package-credentials-page.ts'
import {
	descriptionCss,
	insetCardCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Input } from '../components/input.tsx'

export type WebhookConfirmation = {
	armed: boolean
	onClick: () => void
	onBlur: () => void
}

/** Inset block inside the Webhooks panel, so cards never stack on cards. */
const cardProps = css(insetCardCss, {
	'--gap': spacing.md,

	// The card is a hash target from the account index; give the jump some
	// breathing room above the heading.
	'--scroll-margin-top': spacing.xl,
})

const cardHeadCss = {
	'--display': 'flex',
	'--align-items': 'baseline',
	'--justify-content': 'space-between',
	'--gap': spacing.md,
	'--flex-wrap': 'wrap',
} satisfies TokenamiProperties

const cardTitleCss = {
	'--margin': 0,
	'--font-size': typography.fontSize.lg,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
	'--font-family': typography.fontFamilyMono,
} satisfies TokenamiProperties

const statusPillCss = {
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--white-space': 'nowrap',
} satisfies TokenamiProperties

function verificationValue(webhook: PackageWebhookListItem) {
	const verification = webhook.verification
	if (!verification) {
		return (
			<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<span>URL secret only (no HMAC; not declared)</span>
				<span {...css({ '--color': colors.textMuted })}>
					Works as is. Optionally declare{' '}
					<code>{'verification: { "type": "url-secret" }'}</code>, or an HMAC
					type if the sender signs.
				</span>
			</span>
		)
	}
	if (verification.type === 'url-secret') return 'URL secret only (no HMAC)'
	if (verification.type === 'oidc-jwt') {
		return (
			<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<span>
					oidc-jwt · <code>{verification.issuer}</code>
				</span>
				<span {...css({ '--color': colors.textMuted })}>
					audience <code>{verification.audience}</code>
					{verification.sub ? (
						<>
							{' '}
							· sub <code>{verification.sub}</code>
						</>
					) : null}
					{verification.email ? (
						<>
							{' '}
							· email <code>{verification.email}</code>
						</>
					) : null}
				</span>
			</span>
		)
	}
	return (
		<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
			<span>
				{verification.type} · <code>{verification.header}</code>
			</span>
			<span {...css({ '--color': colors.textMuted })}>
				{verification.secretName ? (
					<>
						secret <code>{verification.secretName}</code>
					</>
				) : (
					'package-owned HMAC'
				)}
				{verification.prefix ? ` · prefix ${verification.prefix}` : ''}
				{verification.signedPayload && verification.signedPayload !== 'body'
					? ` · signs ${verification.signedPayload}`
					: ''}
			</span>
		</span>
	)
}

function replayValue(webhook: PackageWebhookListItem) {
	const replay = webhook.replay
	if (!replay) return 'Not configured'
	const parts: Array<string> = []
	if (replay.deliveryIdHeader) {
		parts.push(`delivery id ${replay.deliveryIdHeader}`)
	}
	if (replay.timestampHeader) {
		parts.push(
			`timestamp ${replay.timestampHeader} (${replay.toleranceSeconds ?? 300}s)`,
		)
	}
	return parts.length > 0 ? parts.join(' · ') : 'Not configured'
}

function challengeSecretName(
	challenge: NonNullable<PackageWebhookListItem['challenge']>,
) {
	const prove = challenge.prove
	if (!prove || prove.kind === 'none') return undefined
	return prove.secretName
}

function challengeValue(webhook: PackageWebhookListItem) {
	const challenge = webhook.challenge
	if (!challenge) return 'Not configured'
	const secretName = challengeSecretName(challenge)
	return (
		<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
			<span>
				<code>{challenge.type}</code>
			</span>
			{secretName ? (
				<span {...css({ '--color': colors.textMuted })}>
					secret <code>{secretName}</code>
				</span>
			) : null}
		</span>
	)
}

/**
 * One declared webhook on package settings: metadata, the URL slot (Mint /
 * Reveal + Copy / Hide), Approve until a person approves it, then the Rotate
 * action. The card never renders a URL it did not just receive from a reveal.
 */
export type PackageWebhookCardIntent = {
	intent: WebhookIntent
	createInstance?: boolean
	instanceLabel?: string
}

export function renderPackageWebhookCard(input: {
	webhook: PackageWebhookListItem
	username: string
	kodyId: string
	revealedUrl: string | null
	isMutating: boolean
	rotateCheck: WebhookConfirmation
	onIntent: (payload: PackageWebhookCardIntent) => void
	onHideUrl: () => void
	deliveriesHref: string
	/** Show “Mint another URL” when this card is the first minted sibling. */
	showMintAnother?: boolean
}) {
	const {
		webhook,
		username,
		kodyId,
		revealedUrl,
		isMutating,
		rotateCheck,
		onIntent,
		onHideUrl,
		showMintAnother = false,
	} = input
	const webhookLabel = `${webhook.packageKodyId}/${webhook.name}`
	const cardDomId = packageWebhookCardId({
		webhookName: webhook.name,
		endpointId: webhook.endpointId,
	})
	const titleId = `${cardDomId}-title`
	const titleText = webhook.instanceLabel
		? `${webhook.name} · ${webhook.instanceLabel}`
		: webhook.name
	return (
		<article
			id={cardDomId}
			aria-labelledby={titleId}
			{...cardProps}
			data-testid="package-webhook-card"
			data-webhook-id={webhook.id}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<div {...css(cardHeadCss)}>
					<h3 id={titleId} {...css(cardTitleCss)}>
						{titleText}
					</h3>
					<span
						{...css(statusPillCss, { '--color': webhookStatusColor(webhook) })}
					>
						{webhookStatusLabel(webhook)}
					</span>
				</div>
				<p {...css(descriptionCss)}>
					{webhook.description ??
						`Each delivery runs the bound export ${webhook.exportName}.`}
				</p>
			</div>

			<MetadataGrid
				items={[
					{
						label: 'Export',
						value: <code>{webhook.exportName}</code>,
					},
					{ label: 'Mode', value: webhookModeLabel(webhook) },
					{
						label: 'Rate limit',
						value: `${webhook.rateLimitPerMinute} / min`,
					},
					{ label: 'Verification', value: verificationValue(webhook) },
					{ label: 'Challenge', value: challengeValue(webhook) },
					{ label: 'Replay protection', value: replayValue(webhook) },
					{
						label: 'Handle',
						value: webhook.handle ? (
							<IdValue value={webhook.handle} label="webhook handle" />
						) : (
							'—'
						),
					},
					{ label: 'URL host', value: webhook.urlHost ?? '—' },
					{
						label: 'Minted',
						value: <TimestampValue value={webhook.createdAt} />,
					},
					{
						label: 'Rotated',
						value: <TimestampValue value={webhook.rotatedAt} />,
					},
					...(webhook.approved && webhook.previousUrlActiveUntil
						? [
								{
									label: 'Previous URL',
									value: (
										<span>
											active until{' '}
											<TimestampValue value={webhook.previousUrlActiveUntil} />
										</span>
									),
								},
							]
						: []),
				]}
			/>

			<div {...css(fieldCss)} data-testid="package-webhook-url">
				<span {...css(fieldLabelCss)}>Webhook URL</span>
				{renderUrlSection({
					webhook,
					revealedUrl,
					isMutating,
					onIntent,
					onHideUrl,
				})}
			</div>

			{webhook.minted ? (
				<div
					{...css({
						'--display': 'flex',
						'--gap': spacing.sm,
						'--flex-wrap': 'wrap',
						'--align-items': 'center',
					})}
				>
					{!webhook.approved ? (
						webhook.approvalUrl ? (
							<Button
								href={webhook.approvalUrl}
								aria-label={`Approve ${webhookLabel}`}
								data-testid="package-webhook-approve"
								variant="primary"
							>
								Approve
							</Button>
						) : (
							<span {...css({ '--color': colors.textMuted })}>
								Approve it from this package's Credentials page.
							</span>
						)
					) : null}
					{webhook.approved ? (
						<TextLink
							tone="muted"
							href={packageCredentialsTabHref({
								username,
								kodyId,
								tab: 'triggers',
							})}
						>
							Turn off on Triggers
						</TextLink>
					) : null}
					<Button
						type="button"
						disabled={isMutating}
						aria-label={
							rotateCheck.armed
								? `Confirm rotate URL for ${webhookLabel}`
								: `Rotate URL for ${webhookLabel}`
						}
						variant="danger"
						onClick={rotateCheck.onClick}
						onBlur={rotateCheck.onBlur}
					>
						{rotateCheck.armed ? 'Confirm rotate' : 'Rotate URL'}
					</Button>
					<TextLink tone="muted" href={input.deliveriesHref}>
						Recent deliveries
					</TextLink>
				</div>
			) : null}

			{rotateCheck.armed ? (
				<AccountManagementMessage tone="info">
					Rotating mints a new URL. The previous URL stays active for 24 hours,
					or until a delivery arrives on the new one.
				</AccountManagementMessage>
			) : null}

			{webhook.minted && !webhook.approved ? (
				<AccountManagementMessage tone="info">
					Minting a URL does not turn the webhook on. Deliveries don't run until
					you approve it (409 before the first approval, 404 after it was turned
					off).
				</AccountManagementMessage>
			) : null}

			{webhook.minted ? (
				<p {...css(descriptionCss)}>
					Turning it off on Triggers makes this URL answer 404. Turn it back on
					by Approving the same URL, or with enablementEnable while nothing
					changed since you approved it. Removing the declaration from the
					package manifest retires the ingress.{' '}
					<TextLink href={webhooksDocHref}>Inbound webhooks docs</TextLink>
				</p>
			) : null}

			{showMintAnother && webhook.minted ? (
				<details
					{...css({
						'--padding-top': spacing.sm,
						'--border-top': `1px solid ${colors.border}`,
					})}
					data-testid="package-webhook-mint-another"
				>
					<summary>Mint another URL</summary>
					<form
						{...css({
							'--display': 'grid',
							'--gap': spacing.sm,
							'--margin-top': spacing.sm,
						})}
						onSubmit={(event) => {
							event.preventDefault()
							const form = event.currentTarget as HTMLFormElement
							const label = new FormData(form)
								.get('instanceLabel')
								?.toString()
								.trim()
							if (!label) return
							onIntent({
								intent: 'mint',
								createInstance: true,
								instanceLabel: label,
							})
							form.reset()
						}}
					>
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							Creates another URL under <code>{webhook.name}</code> with its own
							Approve. Give it a short label so you can tell them apart.
						</p>
						<Field label="Instance label">
							<Input
								size="sm"
								name="instanceLabel"
								type="text"
								required
								maxLength={64}
								placeholder="staging"
								disabled={isMutating}
							/>
						</Field>
						<div>
							<Button
								type="submit"
								disabled={isMutating}
								aria-label={`Mint another URL for ${webhook.packageKodyId}/${webhook.name}`}
								data-testid="package-webhook-mint-another-submit"
								variant="primary"
							>
								Mint another URL
							</Button>
						</div>
					</form>
				</details>
			) : null}
		</article>
	)
}

function renderUrlSection(input: {
	webhook: PackageWebhookListItem
	revealedUrl: string | null
	isMutating: boolean
	onIntent: (payload: PackageWebhookCardIntent) => void
	onHideUrl: () => void
}) {
	const { webhook, revealedUrl, isMutating, onIntent, onHideUrl } = input
	if (!webhook.minted) {
		return (
			<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					No URL yet. Minting creates the URL and shows it so you can paste it
					into the provider, but the webhook only runs after you approve it.
					Treat the URL as a credential: anyone holding it can POST to this
					export once approved.
				</p>
				<div>
					<Button
						type="button"
						disabled={isMutating}
						aria-label={`Mint URL for ${webhook.packageKodyId}/${webhook.name}`}
						data-testid="package-webhook-mint"
						variant="primary"
						onClick={() => onIntent({ intent: 'mint' })}
					>
						Mint URL
					</Button>
				</div>
			</div>
		)
	}
	if (revealedUrl) {
		return (
			<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
				<CopyCard
					label="Webhook URL"
					value={revealedUrl}
					copyLabel="Copy webhook URL"
					variant="pill"
				/>
				<div>
					<Button
						type="button"
						aria-label={`Hide URL for ${webhook.packageKodyId}/${webhook.name}`}
						data-testid="package-webhook-hide-url"
						variant="secondary"
						onClick={onHideUrl}
					>
						Hide URL
					</Button>
				</div>
			</div>
		)
	}
	if (!webhook.urlRecoverable) {
		return (
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				This URL was minted before Kody kept a recoverable copy of the secret,
				so it cannot be shown here. Rotate it to get a URL you can copy.
			</p>
		)
	}
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				Hidden until you reveal it. Only you can see it here; agents connected
				over MCP never receive this URL. Each reveal is recorded in your account
				audit log.
			</p>
			<div>
				<Button
					type="button"
					disabled={isMutating}
					aria-label={`Reveal URL for ${webhook.packageKodyId}/${webhook.name}`}
					data-testid="package-webhook-reveal"
					variant="secondary"
					onClick={() => onIntent({ intent: 'reveal' })}
				>
					Reveal URL
				</Button>
			</div>
		</div>
	)
}
