/** @jsxImportSource @emotion/react */
import type { HostedMcpPreset } from '#universal/hosted-mcp-presets.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import {
	descriptionCss,
	insetCardCss,
} from '#universal/styles/style-primitives.ts'
import { Button } from '../components/button.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import {
	AccountPageHeader,
	AccountManagementMessage,
} from './account-management-components.tsx'
import { mcpCodeCss } from './account-mcp-servers-shared.tsx'

export function HostedMcpSetup(props: {
	preset: HostedMcpPreset
	orgSlug: string
	currentHref: string
	existingHref: string | null
	alternateName?: string
	busy: boolean
	checking?: boolean
	error: string | null
	onAdd: () => void
}) {
	const { preset, orgSlug, existingHref } = props
	return (
		<>
			<AccountPageHeader
				entity="mcp-servers"
				currentHref={props.currentHref}
				title={`Connect ${preset.label}`}
				description={`Add the provider’s tools to @${orgSlug}.`}
			/>
			<Stack gap="lg">
				<div css={insetCardCss}>
					<p css={descriptionCss}>{preset.description}</p>
					{preset.allowedTools ? (
						<details>
							<summary>
								Tools allowed in Kody ({preset.allowedTools.length})
							</summary>
							<p css={descriptionCss}>
								Kody only calls these tools on this connection. The provider may
								grant more access. Check its consent screen before you continue.
							</p>
							<ul>
								{preset.allowedTools.map((name) => (
									<li key={name}>
										<code css={mcpCodeCss}>{name}</code>
									</li>
								))}
							</ul>
						</details>
					) : null}
					{preset.oauthScopes ? (
						<details>
							<summary>Requested permissions</summary>
							<ul>
								{preset.oauthScopes.map((scope) => (
									<li key={scope}>
										<code css={mcpCodeCss}>{scope}</code>
									</li>
								))}
							</ul>
						</details>
					) : null}
					<code css={mcpCodeCss}>{preset.url}</code>
				</div>
				{props.checking ? (
					<p role="status" css={descriptionCss}>
						Checking saved permissions…
					</p>
				) : existingHref ? (
					<p css={descriptionCss}>
						This server is already in your workspace. Open it to check access or
						finish signing in.
					</p>
				) : (
					<Stack gap="sm">
						{props.alternateName ? (
							<p css={descriptionCss}>
								“{preset.name}” is already in use. Kody will add “
								{props.alternateName}” with the reviewed permissions and leave
								the existing connection unchanged.
							</p>
						) : null}
						<p css={descriptionCss}>
							After adding the server, choose{' '}
							<strong>Authorize {props.alternateName ?? preset.name}</strong> to
							sign in and review permissions.
						</p>
						<p css={descriptionCss}>
							Kody can match this connection to packages that ask for{' '}
							{preset.label} tools. By default, authorized tools are available
							to every package and agent execution in this workspace. To limit
							access, select specific packages under <strong>Usage</strong>{' '}
							before authorizing.
						</p>
					</Stack>
				)}
				{props.error ? (
					<AccountManagementMessage tone="error">
						{props.error}
					</AccountManagementMessage>
				) : null}
				<Inline>
					{props.checking ? null : existingHref ? (
						<Button href={existingHref}>Open server</Button>
					) : (
						<Button
							type="button"
							onClick={props.onAdd}
							disabled={props.busy}
							pending={props.busy}
							pendingLabel="Adding…"
						>
							Add server
						</Button>
					)}
					<Button
						href={orgResourcePath(orgSlug, 'integrations')}
						variant="secondary"
					>
						Cancel
					</Button>
				</Inline>
			</Stack>
		</>
	)
}
