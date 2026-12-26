/** @jsxImportSource @emotion/react */
import {
	useCallback,
	useState,
	type ReactNode,
	type CSSProperties,
} from 'react'
import {
	isServer,
	useQuery,
	type QueryKey,
	type UseQueryOptions,
} from '@tanstack/react-query'
import { isNotFound, isRedirect } from '@tanstack/react-router'
import { isPermissionDeniedError } from '#universal/permission-denied.ts'
import { Button } from './button.tsx'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'

export function usePageSectionVisibility(loadWhenVisible = true) {
	const [hasBeenVisible, setHasBeenVisible] = useState(false)
	const observeSection = useCallback(
		(node: HTMLDivElement | null) => {
			if (!node || !loadWhenVisible || hasBeenVisible) return
			if (typeof IntersectionObserver === 'undefined') {
				setHasBeenVisible(true)
				return
			}
			const observer = new IntersectionObserver(([entry]) => {
				if (entry?.isIntersecting) setHasBeenVisible(true)
			})
			observer.observe(node)
			return () => observer.disconnect()
		},
		[hasBeenVisible, loadWhenVisible],
	)
	return { observeSection, shouldLoad: !loadWhenVisible || hasBeenVisible }
}

export function PageSection<TData, TKey extends QueryKey>({
	query,
	label,
	id,
	minBlockSize,
	placeholder,
	loadWhenVisible = false,
	reserveSpace = true,
	children,
}: {
	query: UseQueryOptions<TData, Error, TData, TKey>
	label: string
	id?: string
	minBlockSize: CSSProperties['minBlockSize']
	placeholder: ReactNode
	loadWhenVisible?: boolean
	/**
	 * Pass false for a section that usually resolves to nothing. While it loads
	 * it is taken out of flow, so resolving to nothing moves no content.
	 * Inside a grid or flex parent the out of flow placeholder sits at the
	 * parent's start, so `loadWhenVisible` loads once the parent is in view.
	 */
	reserveSpace?: boolean
	children: (data: TData) => ReactNode
}) {
	const { observeSection, shouldLoad } =
		usePageSectionVisibility(loadWhenVisible)
	const { data, error, isPending, isFetching, refetch } = useQuery({
		...query,
		enabled: shouldLoad ? query.enabled : false,
		retry: false,
		retryOnMount: false,
	})
	const serverError = isServer && error !== null
	const showError = !isServer && error !== null
	const showPlaceholder = isPending || serverError
	const accessRejected =
		isNotFound(error) || isRedirect(error) || isPermissionDeniedError(error)
	const content =
		data !== undefined && !serverError && !accessRejected
			? children(data)
			: null
	if (content == null && !showPlaceholder && !showError) return null

	return (
		<div
			id={id}
			ref={observeSection}
			css={
				showPlaceholder && !reserveSpace
					? { position: 'absolute', inlineSize: 1, blockSize: 1 }
					: {
							display: 'flex',
							minBlockSize,
							minWidth: 0,
							'& > *': { flex: 1, minWidth: 0 },
						}
			}
			aria-busy={showPlaceholder || undefined}
			data-page-section={label}
		>
			{showPlaceholder ? placeholder : null}
			{showError ? (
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
			{content}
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
