/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { loadActiveIncidents } from '#start/server/shell'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Button } from './button.tsx'
import { renderIcon } from './icon.tsx'

const since = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
	timeZoneName: 'short',
})

export function IncidentIndicator() {
	const load = useServerFn(loadActiveIncidents)
	const { data, isError } = useQuery({
		queryKey: ['public-incidents'],
		queryFn: () => load(),
		enabled: typeof window !== 'undefined',
		staleTime: 30_000,
		refetchInterval: 60_000,
		retry: false,
	})
	const [collapsed, setCollapsed] = useState(false)
	const incidents = isError ? [] : (data ?? [])
	const first = incidents[0]
	return (
		<div
			role="status"
			aria-atomic="true"
			css={{
				position: 'fixed',
				zIndex: 40,
				right: spacing.md,
				bottom:
					'calc(1rem + max(var(--app-tabs-height, 0px), env(safe-area-inset-bottom, 0px)))',
				maxWidth: 'min(24rem, calc(100% - 2rem))',
				fontSize: typography.fontSize.sm,
				lineHeight: 1.45,
			}}
		>
			{first ? (
				<div
					css={{
						background: colors.surface,
						color: colors.text,
						borderRadius: radius.lg,
						border: '1px solid ' + colors.warning,
						boxShadow: shadows.md,
						padding: spacing.sm,
						overflowWrap: 'anywhere',
					}}
				>
					<Button
						variant="ghost"
						size="sm"
						type="button"
						aria-expanded={!collapsed}
						onClick={() => setCollapsed(!collapsed)}
						css={{
							display: 'flex',
							alignItems: 'center',
							gap: spacing.sm,
							width: '100%',
							textAlign: 'left',
							color: colors.warningText,
							fontWeight: typography.fontWeight.semibold,
						}}
					>
						<span
							aria-hidden="true"
							css={{
								width: '0.55rem',
								height: '0.55rem',
								borderRadius: radius.full,
								background: colors.warning,
								flexShrink: 0,
							}}
						/>
						<span css={{ flex: 1 }}>
							{incidents.length === 1
								? 'Active incident'
								: incidents.length + ' active incidents'}
						</span>
						{renderIcon(collapsed ? 'chevron-right' : 'chevron-down')}
					</Button>
					{collapsed ? null : (
						<div css={{ padding: spacing.xs }}>
							<div css={{ maxHeight: '32dvh', overflowY: 'auto' }}>
								{incidents.map(({ components, startedAt, detail }) => (
									<div
										key={startedAt + components.join() + detail}
										css={{ marginBottom: spacing.sm }}
									>
										<strong>{components.join(', ')}</strong>{' '}
										<time
											dateTime={startedAt}
											css={{ color: colors.textMuted }}
										>
											since {since.format(new Date(startedAt))}
										</time>
										<div>{detail}</div>
									</div>
								))}
							</div>
							<a
								href="https://status.kody.build"
								target="_blank"
								rel="noreferrer"
								css={{
									color: colors.primaryText,
									display: 'inline-flex',
									gap: spacing.xs,
									alignItems: 'center',
									textDecoration: 'underline',
								}}
							>
								View status {renderIcon('arrow-up-right', { size: '1em' })}
							</a>
						</div>
					)}
				</div>
			) : null}
		</div>
	)
}
