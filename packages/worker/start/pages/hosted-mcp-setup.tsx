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
	nameTaken: boolean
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
				) : props.nameTaken ? (
					<p css={descriptionCss}>
						A different server already uses the name “{preset.name}”. Choose
						another name in the custom form and use the address above.
					</p>
				) : (
					<Stack gap="sm">
						{props.alternateName ? (
							<p css={descriptionCss}>
								“{preset.name}” is already in use. Kody will add “
								{props.alternateName}” with the reviewed permissions and leave
								your existing server unchanged.
							</p>
						) : null}
						<p css={descriptionCss}>
							After adding the server, choose{' '}
							<strong>Authorize {props.alternateName ?? preset.name}</strong> to
							sign in and review permissions.
						</p>
						<p css={descriptionCss}>
							By default, authorized tools are available to every package and
							agent execution in this workspace. To limit access, select
							specific packages under <strong>Usage</strong> before authorizing.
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
					) : props.nameTaken ? (
						<Button
							href={
								orgResourcePath(orgSlug, 'mcp-servers', 'new') +
								'?url=' +
								encodeURIComponent(preset.url)
							}
						>
							Choose another name
						</Button>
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
