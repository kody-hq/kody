import type { ReactNode } from 'react'
import { useHydrated } from '../../components/use-hydrated.ts'

export function ChatLink({
	href,
	children,
	className,
}: {
	href: string
	children: ReactNode
	className?: string
}) {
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
		>
			{children}
		</a>
	)
}
