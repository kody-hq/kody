/** @jsxImportSource @emotion/react */
import { ProviderMark } from '../components/provider-icons.tsx'
import { recordCellClamp } from './record-table.tsx'
import { matchesSearchQuery } from '#client/search-filter.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import type { CSSObject } from '@emotion/react'

const clampedCellCss = recordCellClamp(26)

/** One titled band of the server detail, ruled off from the band above. */
export const mcpDetailSectionCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	minWidth: 0,
	paddingTop: spacing.lg,
	borderTop: `1px solid ${colors.borderSubtle}`,
}

/** Server URLs, tool names, and client ids: monospace that wraps anywhere. */
export const mcpCodeCss: CSSObject = {
	fontFamily: 'monospace',
	fontSize: typography.fontSize.sm,
	overflowWrap: 'anywhere',
	color: colors.text,
}

export function hostFromUrl(url: string | null | undefined) {
	if (!url) return null
	try {
		return new URL(url).hostname || null
	} catch {
		return null
	}
}

export function renderNamedServer(input: {
	name: string
	url: string
	autoLogoPath?: string | null
	catalogLogoPath?: string | null
}) {
	return (
		<span
			css={{
				display: 'inline-flex',
				alignItems: 'center',
				gap: spacing.sm,
				minWidth: 0,
			}}
		>
			<ProviderMark
				providerKey={input.name}
				label={input.name}
				autoLogoPath={input.autoLogoPath}
				catalogLogoPath={input.catalogLogoPath}
				host={hostFromUrl(input.url)}
				size="1.75rem"
			/>
			<span css={clampedCellCss}>{input.name}</span>
		</span>
	)
}

export type McpServerListItem = {
	id: string
	name: string
	url: string
	enabled: boolean
	state: string
	connected: boolean
	toolCount: number
	authUrl: string | null
	error: string | null
	hasRefreshToken: boolean
	tools: Array<string>
	createdAt: string
	updatedAt: string
	autoLogoPath: string | null
	catalogLogoPath: string | null
	usageMode: 'any' | 'packages'
	allowedPackageIds: Array<string>
	oauthClientId: string | null
}

export type AccountMcpServersPayload = {
	ok: true
	email: string
	username: string
	oauthClientOrigin: string
	oauthCallbackUrl: string
	oauthClientMetadataUrl: string | null
	servers: Array<McpServerListItem>
	savedPackages: Array<{ id: string; kodyId: string }>
	selectedServerId?: string
}

export type MessageTone = 'info' | 'error'

export type McpServerUsageDraft = {
	usageMode: 'any' | 'packages'
	allowedPackageIds: Array<string>
}

/** The add-server form's starting `name` and `url`, from a credential creation link. */
export function readAddServerPrefill(href: string) {
	const params = new URL(href, 'http://localhost').searchParams
	return {
		name: params.get('name')?.trim() ?? '',
		url: params.get('url')?.trim() ?? '',
	}
}

export function filterServers(
	servers: Array<McpServerListItem>,
	search: string,
) {
	return servers.filter((server) =>
		matchesSearchQuery(search, [
			server.name,
			server.url,
			server.state,
			server.error,
			server.usageMode,
		]),
	)
}

/** Discovery can finish before sign-in fails. A known count does not imply access. */
export function discoveredToolCount(
	server: Pick<McpServerListItem, 'connected' | 'state' | 'toolCount'>,
) {
	return server.connected || server.state === 'authorization_failed'
		? server.toolCount
		: null
}

export function stateLabel(
	server: Pick<McpServerListItem, 'state' | 'enabled' | 'error'>,
) {
	if (!server.enabled) return 'Disabled'
	if (isIncompleteToolDiscovery(server)) {
		return "Tool discovery didn't finish"
	}
	switch (server.state) {
		case 'unknown':
			return 'Status unknown'
		case 'ready':
			return 'Connected'
		case 'authorization_failed':
			return 'Sign-in blocked'
		case 'authenticating':
			return 'Authorization required'
		case 'connecting':
			return 'Connecting'
		case 'connected':
		case 'discovering':
			return 'Discovering tools'
		case 'failed':
			return 'Connection failed'
		default:
			return 'Disconnected'
	}
}

export function stateColor(
	server: Pick<McpServerListItem, 'state' | 'enabled' | 'error'>,
) {
	if (!server.enabled) return colors.textMuted
	if (
		isIncompleteToolDiscovery(server) ||
		server.state === 'failed' ||
		server.state === 'authorization_failed'
	) {
		return colors.error
	}
	switch (server.state) {
		case 'ready':
			return colors.primary
		case 'authenticating':
			return colors.textMuted
		default:
			return colors.textMuted
	}
}

function isIncompleteToolDiscovery(
	server: Pick<McpServerListItem, 'state' | 'error'>,
) {
	return (
		Boolean(server.error) &&
		(server.state === 'connected' || server.state === 'discovering')
	)
}

export function readOAuthResultFromHref(href: string): {
	message: string
	tone: MessageTone
} | null {
	const url = new URL(href, 'http://localhost')
	const auth = url.searchParams.get('auth')
	if (auth === 'success') {
		const server = url.searchParams.get('server')
		return {
			message: server
				? `Authorized MCP server "${server}".`
				: 'Authorized MCP server.',
			tone: 'info',
		}
	}
	if (auth === 'required') {
		return {
			message:
				'Authorization needed. Open the new authorization link and approve access once more.',
			tone: 'info',
		}
	}
	if (auth === 'retry') {
		return {
			message:
				'That authorization attempt can no longer be used. Choose the server and click Reconnect to try again.',
			tone: 'info',
		}
	}
	if (auth === 'error') {
		return {
			message: 'MCP server authorization failed.',
			tone: 'error',
		}
	}
	return null
}
