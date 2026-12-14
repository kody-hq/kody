/** @jsxImportSource @emotion/react */
import type { CredentialListItem } from '#universal/credential-contracts.ts'
import { credentialStatusLabel } from '#universal/credentials-list.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { renderIcon } from '../components/icon.tsx'
import type { ReactNode } from 'react'

export function credentialTypeLabel(kind: CredentialListItem['kind']) {
	return {
		secret: 'API key',
		oauth: 'Connected account',
		mcp: 'Tool server',
		url: 'Private link',
		login: 'Login',
		signing: 'Signing key',
	}[kind]
}
export const credentialIcons = {
	secret: 'key',
	oauth: 'link',
	mcp: 'server',
	login: 'lock',
	signing: 'shield',
	url: 'link',
} as const

export function CredentialStatus({
	credential,
}: {
	credential: CredentialListItem
}) {
	const attention =
		credential.status === 'expired' || credential.status === 'needs_attention'
	return (
		<span
			title={credential.statusMessage ?? undefined}
			css={{
				display: 'inline-flex',
				alignItems: 'center',
				gap: spacing.xs,
				fontSize: typography.fontSize.sm,
				color: attention ? colors.error : colors.textMuted,
			}}
		>
			{credential.status === 'ok' ? (
				<span
					css={{
						width: 7,
						height: 7,
						borderRadius: '50%',
						background: colors.primary,
					}}
				/>
			) : null}
			{credentialStatusLabel(credential.status)}
		</span>
	)
}

export function CredentialSection({
	title,
	summary,
	children,
}: {
	title: string
	summary?: ReactNode
	children: ReactNode
}) {
	return (
		<details
			css={{
				borderTop: `1px solid ${colors.borderSubtle}`,
				'&[open] > summary svg': { transform: 'rotate(180deg)' },
			}}
		>
			<summary
				css={{
					display: 'flex',
					alignItems: 'center',
					cursor: 'pointer',
					gap: spacing.sm,
					paddingBlock: spacing.md,
					listStyle: 'none',
					'&::-webkit-details-marker': { display: 'none' },
					'&:hover': { color: colors.primaryText },
				}}
			>
				<strong css={{ flex: 1 }}>{title}</strong>
				<span
					css={{
						color: colors.textMuted,
						fontSize: typography.fontSize.sm,
						maxWidth: '48%',
						textAlign: 'right',
					}}
				>
					{summary}
				</span>
				{renderIcon('chevron-down')}
			</summary>
			<div
				css={{
					display: 'grid',
					gap: spacing.lg,
					paddingBottom: spacing.lg,
					minWidth: 0,
					gridTemplateColumns: 'minmax(0,1fr)',
				}}
			>
				{children}
			</div>
		</details>
	)
}
