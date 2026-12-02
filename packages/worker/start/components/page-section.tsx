/** @jsxImportSource @emotion/react */
import type { ReactNode, CSSProperties } from 'react'
import {
	useQuery,
	type QueryKey,
	type UseQueryOptions,
} from '@tanstack/react-query'
import { Button } from './button.tsx'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'

export function PageSection<TData, TKey extends QueryKey>({
	query,
	label,
	minBlockSize,
	placeholder,
	children,
}: {
	query: UseQueryOptions<TData, Error, TData, TKey>
	label: string
	minBlockSize: CSSProperties['minBlockSize']
	placeholder: ReactNode
	children: (data: TData) => ReactNode
}) {
	const { data, error, isPending, isFetching, refetch } = useQuery({
		...query,
		retry: false,
		retryOnMount: false,
	})
	return (
		<div
			css={{
				display: 'flex',
				minBlockSize,
				minWidth: 0,
				'& > *': { flex: 1, minWidth: 0 },
			}}
			aria-busy={isPending || undefined}
			data-page-section={label}
		>
			{isPending ? placeholder : null}
			{error ? (
				<section css={errorCss} aria-label={`${label} error`} role="alert">
					<p>{label} could not load.</p>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						disabled={isFetching}
						onClick={() => void refetch()}
					>
						Try again
					</Button>
				</section>
			) : null}
			{data !== undefined ? children(data) : null}
		</div>
	)
}

const errorCss = {
	display: 'grid',
	alignContent: 'center',
	justifyItems: 'start',
	gap: spacing.sm,
	padding: spacing.lg,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.card,
	backgroundColor: colors.background,
	color: colors.text,
	'& p': { margin: 0 },
}
