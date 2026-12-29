/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import type { McpServerInputLoaderData } from '#universal/loader-data.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import {
	accountActionsCss,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	MetadataGrid,
} from './account-management-components.tsx'

const codeCss = {
	fontFamily: 'monospace',
	fontSize: typography.fontSize.sm,
	overflowWrap: 'anywhere',
} as const

export function AccountMcpServerInputPage({
	payload,
	currentHref: href,
}: {
	payload: McpServerInputLoaderData
	currentHref: string
}) {
	const { target } = payload
	return (
		<AccountManagementShell layout="form" currentHref={href} maxWidth="40rem">
			<AccountPageHeader
				entity="mcp-servers"
				title={`${payload.serverName} needs you`}
				description="This MCP server asked you to finish a step on its own site. Check where the link goes before you continue."
				currentHref={href}
			/>
			{target ? (
				<AccountManagementPanel
					title="Review this request"
					description={`Continue opens ${target.host} in a new tab. When you finish there, return to your agent and tell it to continue.`}
				>
					<MetadataGrid
						items={[
							{
								label: 'MCP server',
								value: (
									<span data-testid="mcp-input-server-name">
										{payload.serverName}
									</span>
								),
							},
							{
								label: 'Opens',
								value: (
									<code data-testid="mcp-input-host" css={codeCss}>
										{target.host}
									</code>
								),
							},
							{
								label: 'Message from the server',
								value: (
									<span data-testid="mcp-input-message">{target.message}</span>
								),
							},
						]}
					/>
					<div css={accountActionsCss}>
						<Button
							href={target.url}
							target="_blank"
							rel="noreferrer noopener"
							data-testid="mcp-input-continue"
							variant="primary"
							mobileFullWidth
							css={{ textDecoration: 'none', overflowWrap: 'anywhere' }}
						>
							Continue to {target.host}
						</Button>
						<Button
							href={payload.serverHref}
							variant="secondary"
							mobileFullWidth
							css={{ textDecoration: 'none' }}
						>
							Cancel
						</Button>
					</div>
				</AccountManagementPanel>
			) : (
				<AccountManagementPanel title="This request is no longer open">
					<p css={{ margin: 0, color: colors.text }}>
						The request expired or was already answered. Ask your agent to run
						the step again to get a new link.
					</p>
					<div css={accountActionsCss}>
						<Button
							href={payload.serverHref}
							variant="primary"
							mobileFullWidth
							css={{ textDecoration: 'none' }}
						>
							Open {payload.serverName}
						</Button>
					</div>
				</AccountManagementPanel>
			)}
		</AccountManagementShell>
	)
}
