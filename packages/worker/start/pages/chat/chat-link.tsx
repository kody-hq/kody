import { createContext, useContext, type ReactNode } from 'react'
import { useHydrated } from '../../components/use-hydrated.ts'
import type { ChatDrafts } from './drafts.ts'

export const ChatLinkDrafts = createContext<ChatDrafts | null>(null)

export function ChatLink({
	href,
	children,
	className,
}: {
	href: string
	children: ReactNode
	className?: string
}) {
	const drafts = useContext(ChatLinkDrafts)
	// The desktop shell opens same-origin _blank links in a new Kody window.
	const inApp =
		useHydrated() &&
		window.kodyDesktop &&
		new URL(href).origin === window.location.origin
	return (
		<a
			href={href}
			target={inApp ? '_self' : '_blank'}
			rel="noopener noreferrer nofollow ugc"
			className={className}
			onClick={(event) => {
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
				if (
					drafts?.hasUnsentWork() &&
					!window.confirm(
						'Leave chat? You’ll lose drafts, selected files, and the option to retry unconfirmed messages.',
					)
				)
					event.preventDefault()
			}}
		>
			{children}
		</a>
	)
}
