/** @jsxImportSource @emotion/react */
import type { CredentialListItem } from '#universal/credential-contracts.ts'
import { credentialStatusLabel } from '#universal/credentials-list.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { renderIcon } from '../components/icon.tsx'
import { useCallback, useSyncExternalStore, type ReactNode } from 'react'
import { useRouter } from '@tanstack/react-router'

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
			{credential.status === 'ok' && credential.kind !== 'mcp' ? (
				<span
					css={{
						width: 7,
						height: 7,
						borderRadius: '50%',
						background: colors.primary,
					}}
				/>
			) : null}
			{credentialStatusLabel(credential)}
		</span>
	)
}

/** A router navigation can change the fragment without a native hashchange. */
export function useCredentialFragment() {
	const router = useRouter()
	const subscribe = useCallback(
		(notify: () => void) => {
			const unsubscribe = router.subscribe('onRendered', notify)
			window.addEventListener('hashchange', notify)
			return () => {
				unsubscribe()
				window.removeEventListener('hashchange', notify)
			}
		},
		[router],
	)
	return useSyncExternalStore(
		subscribe,
		() => window.location.hash.slice(1),
		() => '',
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
	const fragment = useCredentialFragment()
	const reveal = useCallback(
		(section: HTMLDetailsElement | null) => {
			if (!section || !fragment) return
			const target = document.getElementById(fragment)
			if (!target || !section.contains(target)) return
			section.open = true
			// Let the router restore scroll and the placement editor render first.
			const frame = requestAnimationFrame(() =>
				target.scrollIntoView({ block: 'start', behavior: 'instant' }),
			)
			return () => cancelAnimationFrame(frame)
		},
		[fragment],
	)
	return (
		<details
			ref={reveal}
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
