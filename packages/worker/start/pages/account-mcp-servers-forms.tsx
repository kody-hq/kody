/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { recordBodyCss } from './record-table.tsx'
import { accountActionsCss } from './account-management-components.tsx'
import { mcpCodeCss } from './account-mcp-servers-shared.tsx'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import {
	cardTitleCss,
	descriptionCss,
	fieldCss,
	fieldDescriptionCss,
	fieldLabelCss,
	insetCardCss,
	sectionTitleCss,
} from '#universal/styles/style-primitives.ts'

const callbackValueCss = {
	...mcpCodeCss,
	display: 'block',
	padding: `${spacing.xs} ${spacing.sm}`,
	borderRadius: radius.md,
	border: `1px solid ${colors.borderSubtle}`,
	backgroundColor: colors.surface,
} as const
import { Input } from '../components/input.tsx'

/**
 * The form opens under the page header, the OAuth card and the table
 * toolbar, which is below the fold on a phone. Bring it into view and put
 * the cursor in the first field, as "Add server" promised. Module scope
 * keeps the ref stable, so this runs once when the form mounts.
 */
function revealAddServerForm(form: HTMLFormElement | null) {
	if (!form) return
	// After the router's own scroll restoration has run.
	requestAnimationFrame(() =>
		requestAnimationFrame(() => {
			if (!form.isConnected) return
			const rect = form.getBoundingClientRect()
			if (rect.top < 0 || rect.bottom > window.innerHeight) {
				// Instant: an animated scroll keeps moving the page after the
				// person has started typing in another field.
				form.scrollIntoView({ block: 'start', behavior: 'instant' })
			}
			const name = form.elements.namedItem('name')
			if (name instanceof HTMLInputElement) name.focus({ preventScroll: true })
		}),
	)
}

export type OauthCallbackSectionProps = {
	oauthClientOrigin: string
	oauthCallbackUrl: string
	oauthClientMetadataUrl: string | null
}

export function renderOauthCallbackSection(props: OauthCallbackSectionProps) {
	const { oauthClientOrigin, oauthCallbackUrl, oauthClientMetadataUrl } = props
	return (
		<section
			aria-labelledby="mcp-oauth-redirect-heading"
			css={{ ...insetCardCss, gap: spacing.sm, minWidth: 0 }}
		>
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<h2 id="mcp-oauth-redirect-heading" css={sectionTitleCss}>
					OAuth redirect URI
				</h2>
				<p css={fieldDescriptionCss}>
					If a server&apos;s identity provider allowlists client origins or
					redirect URIs (for example FusionAuth), add
					{oauthClientOrigin ? ` ${oauthClientOrigin} and` : ''} this exact
					callback before authorizing.
					{oauthClientMetadataUrl
						? " Servers that support Client ID Metadata Documents use the CIMD URL as Kody's client_id."
						: ''}
				</p>
			</div>
			<code css={callbackValueCss}>{oauthCallbackUrl}</code>
			{oauthClientMetadataUrl ? (
				<div css={fieldCss}>
					<span css={fieldLabelCss}>OAuth client metadata URL</span>
					<code css={callbackValueCss}>{oauthClientMetadataUrl}</code>
				</div>
			) : null}
			<div css={accountActionsCss}>
				<CopyTextButton
					value={oauthCallbackUrl}
					idleLabel="Copy redirect URI"
					variant="secondary"
					size="sm"
				/>
				{oauthClientMetadataUrl ? (
					<CopyTextButton
						value={oauthClientMetadataUrl}
						idleLabel="Copy CIMD URL"
						variant="secondary"
						size="sm"
					/>
				) : null}
			</div>
		</section>
	)
}

export type AddMcpServerFormProps = {
	addName: string
	addUrl: string
	addBearerToken: string
	isMutating: boolean
	isBusy: boolean
	onSubmit: (form: HTMLFormElement) => void
	onNameInput: (value: string) => void
	onUrlInput: (value: string) => void
	onBearerTokenInput: (value: string) => void
}

export function renderAddMcpServerForm(props: AddMcpServerFormProps) {
	const {
		addName,
		addUrl,
		addBearerToken,
		isMutating,
		isBusy,
		onSubmit,
		onNameInput,
		onUrlInput,
		onBearerTokenInput,
	} = props
	return (
		<form
			ref={revealAddServerForm}
			method="post"
			noValidate
			onSubmit={(event) => {
				event.preventDefault()
				if (event.currentTarget instanceof HTMLFormElement) {
					onSubmit(event.currentTarget)
				}
			}}
			css={[recordBodyCss, { scrollMarginTop: spacing.md }]}
		>
			<div css={{ display: 'grid', gap: spacing.xs }}>
				<h2 css={cardTitleCss}>Add MCP server</h2>
				<p css={descriptionCss}>
					Name the server and paste its MCP endpoint. Remote servers use https,
					and Kody discovers their tools as soon as it connects.
				</p>
			</div>

			<label css={fieldCss}>
				<span css={fieldLabelCss}>Server name</span>
				<Input
					name="name"
					type="text"
					value={addName}
					placeholder="linear"
					disabled={isMutating}
					required
					autoComplete="off"
					onInput={(event) => {
						onNameInput(event.currentTarget.value)
					}}
				/>
				<span css={fieldDescriptionCss}>
					Lowercase letters, numbers, and dashes. Used as the
					kody.mcp[&quot;name&quot;] namespace.
				</span>
			</label>

			<label css={fieldCss}>
				<span css={fieldLabelCss}>Server URL</span>
				<Input
					name="url"
					type="url"
					value={addUrl}
					placeholder="https://mcp.example.com/mcp"
					disabled={isMutating}
					required
					autoComplete="off"
					onInput={(event) => {
						onUrlInput(event.currentTarget.value)
					}}
				/>
				<span css={fieldDescriptionCss}>
					Use the MCP endpoint path, not the vendor&apos;s marketing site.
					PostHog is https://mcp.posthog.com/mcp.
				</span>
			</label>

			<label css={fieldCss}>
				<span css={fieldLabelCss}>
					Bearer token <span css={{ color: colors.textMuted }}>(optional)</span>
				</span>
				<Input
					name="bearerToken"
					type="password"
					value={addBearerToken}
					placeholder="Paste token (or Bearer …)"
					disabled={isMutating}
					autoComplete="off"
					onInput={(event) => {
						onBearerTokenInput(event.currentTarget.value)
					}}
				/>
				<span css={fieldDescriptionCss}>
					Sent as Authorization: Bearer &lt;token&gt; on every request. You can
					paste a bare token, a scheme-prefixed value (Bearer, token, etc.), or
					a full Authorization header line. Leave blank for OAuth or
					unauthenticated servers. The token is stored only in your private MCP
					client hub and is never shown again.
				</span>
			</label>

			<div>
				<Button
					type="submit"
					disabled={isMutating}
					variant="primary"
					mobileFullWidth
				>
					{isBusy ? 'Adding...' : 'Add server'}
				</Button>
			</div>
		</form>
	)
}
