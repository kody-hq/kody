import {
	createContext,
	useContext,
	type ComponentProps,
	type ReactNode,
} from 'react'
import { SiteLink } from '../../components/site-link.tsx'
import { TextLink } from '../../components/text-link.tsx'
import { useHydrated } from '../../components/use-hydrated.ts'
import { useResourceLifetime } from '../../lib/primitives.ts'
import type { ChatDrafts } from './drafts.ts'

export const ChatLinkDrafts = createContext<ChatDrafts | null>(null)

export function useChatLeaveGuard(active: boolean) {
	const drafts = useContext(ChatLinkDrafts)
	useResourceLifetime(() => {
		if (active && drafts) return drafts.trackChange()
		return () => {}
	}, [active, drafts])
}

export function ChatLink({
	href,
	children,
	className,
	preview = false,
}: {
	href: string
	children: ReactNode
	className?: string
	preview?: boolean
}) {
	const drafts = useContext(ChatLinkDrafts)
	// The desktop shell opens same-origin _blank links in a new Kody window.
	const hydrated = useHydrated()
	const desktop = !import.meta.env.SSR && hydrated && window.kodyDesktop
	const url = desktop && new URL(href)
	const inApp =
		desktop &&
		url &&
		url.origin === window.location.origin &&
		!desktop.navigation?.initialState?.browserSections?.includes(
			url.pathname.split('/')[1] ?? '',
		)
	const props: ComponentProps<typeof SiteLink> = {
		href,
		children,
		className,
		reloadDocument: true,
		target: inApp ? '_self' : '_blank',
		rel: 'noopener noreferrer nofollow ugc',
		onClick(event) {
			if (import.meta.env.SSR) return
			if (
				!inApp ||
				event.defaultPrevented ||
				event.button !== 0 ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey
			)
				return
			// A fragment jump keeps this document alive. A URL without a
			// fragment can reload it, even when the rest of the URL matches.
			const destination = new URL(event.currentTarget.href)
			const current = new URL(window.location.href)
			destination.hash = ''
			current.hash = ''
			if (
				destination.href !== event.currentTarget.href &&
				destination.href === current.href
			)
				return
			if (
				drafts?.hasUnsentWork() &&
				!window.confirm(
					'Leave chat? You’ll lose unsaved work and the option to retry unconfirmed messages.',
				)
			)
				event.preventDefault()
		},
	}
	return preview ? (
		<SiteLink {...props} />
	) : (
		<TextLink tone="prose" {...props} />
	)
}
