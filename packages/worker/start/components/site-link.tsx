/** @jsxImportSource @emotion/react */
import { linkNavigation } from '../link-navigation.ts'
import { createLink, useRouter, useRouterState } from '@tanstack/react-router'
import { forwardRef, type ComponentProps } from 'react'

// Router supplies aria-current="page" for exact active URLs. Section and wizard
// links can have a more specific current state, which belongs to their caller.
const RouterAnchor = createLink(
	forwardRef<
		HTMLAnchorElement,
		ComponentProps<'a'> & {
			current?: ComponentProps<'a'>['aria-current']
		}
	>(function RouterAnchor({ current, children, ...props }, ref) {
		return (
			<a {...props} ref={ref} aria-current={current ?? props['aria-current']}>
				{children}
			</a>
		)
	}),
)

/**
 * Protocol handshakes and non-page endpoints use document navigation, as does
 * any link that passes `reloadDocument`.
 */
export function SiteLink({
	href,
	children,
	preload,
	resetScroll,
	reloadDocument,
	...props
}: ComponentProps<'a'> & {
	preload?: false | 'intent' | 'viewport' | 'render'
	resetScroll?: boolean
	reloadDocument?: boolean
}) {
	const destination =
		!reloadDocument &&
		href?.startsWith('/') &&
		!href.startsWith('//') &&
		(props.download === undefined || props.download === false)
			? new URL(href, 'https://kody.local')
			: null
	if (!destination)
		return (
			<a href={href} {...props}>
				{children}
			</a>
		)
	return (
		<RoutedLink
			destination={destination}
			href={href}
			preload={preload}
			resetScroll={resetScroll}
			{...props}
		>
			{children}
		</RoutedLink>
	)
}

function RoutedLink({
	destination,
	href,
	children,
	preload,
	resetScroll,
	...props
}: ComponentProps<typeof SiteLink> & { destination: URL }) {
	const router = useRouter()
	const navigation = linkNavigation(router, destination.pathname)
	const destinationHash = destination.hash.slice(1)
	const scroll = useRouterState({
		structuralSharing: true,
		select: (state) => {
			if (navigation.reloadDocument) return null
			const location = state.resolvedLocation ?? state.location
			const samePath = location.pathname === destination.pathname
			return {
				viewTransition: samePath && location.pathname.endsWith('/-/files'),
				// Filters, sorting and pagination keep the reader at the current control.
				resetScroll:
					resetScroll ??
					(!samePath ||
						location.hash !== destinationHash ||
						location.searchStr === destination.search),
			}
		},
	})
	if (!scroll) {
		return (
			<a href={href} {...props}>
				{children}
			</a>
		)
	}
	return (
		<RouterAnchor
			viewTransition={scroll.viewTransition}
			to={destination.pathname}
			search={router.options.parseSearch!(destination.search)}
			hash={destinationHash}
			resetScroll={scroll.resetScroll}
			current={props['aria-current']}
			// Section navigation supplies its own current state for descendants.
			// Ordinary links should not mark their parent URL as the current page.
			activeOptions={{ exact: true }}
			preload={navigation.preload === false ? false : preload}
			{...props}
		>
			{children}
		</RouterAnchor>
	)
}
