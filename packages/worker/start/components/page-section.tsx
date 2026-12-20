import { css } from '@tokenami/css'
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
	children,
}: {
	query: UseQueryOptions<TData, Error, TData, TKey>
	label: string
	id?: string
	minBlockSize: CSSProperties['minBlockSize']
	placeholder: ReactNode
	loadWhenVisible?: boolean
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
			{...css({
				'--display': 'flex',
				'--min-block-size':
					typeof minBlockSize === 'number' ? `${minBlockSize}px` : minBlockSize,
				'--min-width': '0',
				'--{&>*}_flex': 1,
				'--{&>*}_min-width': '0',
			})}
			aria-busy={showPlaceholder || undefined}
			data-page-section={label}
		>
			{showPlaceholder ? placeholder : null}
			{showError ? (
				<section
					className={errorClass}
					aria-label={`${label} error`}
					role="alert"
				>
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

const [errorClass] = css.compose({
	'--display': 'grid',
	'--align-content': 'center',
	'--justify-items': 'start',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_lg)',
	'--border': '1px solid var(--color_border)',
	'--border-radius': 'var(--radius_card)',
	'--background-color': 'var(--color_background)',
	'--color': 'var(--color_text)',
	'--{&_p}_margin': 0,
})()
