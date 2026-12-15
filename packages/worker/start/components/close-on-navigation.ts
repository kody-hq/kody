import { useRouter } from '@tanstack/react-router'
import { useCallback, type MouseEvent, type RefObject } from 'react'

/**
 * Ref callback that runs `close` with the node after each navigation that
 * changes the href (or only the pathname with `on: 'path'`). Attach it to the
 * panel, menu, or drawer that should close. Pass a stable `close` and an
 * optional `ref` that should point at the same node.
 */
export function useCloseOnNavigation<T extends Element>(
	close: (node: T) => void,
	options: { on?: 'href' | 'path'; ref?: RefObject<T | null> } = {},
) {
	const router = useRouter()
	const { on = 'href', ref } = options
	return useCallback(
		(node: T | null) => {
			if (ref) ref.current = node
			if (!node) return
			const unsubscribe = router.subscribe('onResolved', (event) => {
				if (on === 'path' ? event.pathChanged : event.hrefChanged) close(node)
			})
			return () => {
				unsubscribe()
				if (ref) ref.current = null
			}
		},
		[router, on, ref, close],
	)
}

export function closeDetails(details: HTMLDetailsElement) {
	details.open = false
}

export function mobileNavigationLink(event: MouseEvent<HTMLElement>) {
	if (
		event.defaultPrevented ||
		event.button !== 0 ||
		event.metaKey ||
		event.altKey ||
		event.ctrlKey ||
		event.shiftKey ||
		!(event.target instanceof Element)
	) {
		return null
	}
	const link = event.target.closest<HTMLAnchorElement>('a[href]')
	if (
		!link ||
		!event.currentTarget.contains(link) ||
		(link.target && link.target !== '_self') ||
		link.hasAttribute('download')
	) {
		return null
	}
	if (link.href === link.ownerDocument.location.href) event.preventDefault()
	return link
}

export function closeDetailsOnLinkClick(event: MouseEvent<HTMLDetailsElement>) {
	if (!mobileNavigationLink(event)) return
	closeDetailsAndFocusToggle(event.currentTarget)
}

export function closeDetailsAndFocusToggle(details: HTMLDetailsElement) {
	closeDetails(details)
	details.querySelector('summary')?.focus({ preventScroll: true })
}
