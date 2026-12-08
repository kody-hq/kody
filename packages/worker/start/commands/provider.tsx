/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { orgSlugFromPathname } from '#universal/org-pages.ts'
import {
	Suspense,
	lazy,
	useCallback,
	useContext,
	useMemo,
	useState,
	type ReactNode,
} from 'react'
import { HotkeysProvider, useHotkey, useHotkeys } from '@tanstack/react-hotkeys'
import { useLocation, useRouter } from '@tanstack/react-router'
import { useShellData } from '../routes/__root.tsx'
import { appHotkeys, navigationHotkeys } from './hotkeys.ts'
import { ShortcutProvider } from './shortcut-provider.tsx'
import { commandCatalog } from './catalog.ts'
import { toast } from '#client/toast.ts'
import { CommandContext } from './context.tsx'
import type { Command } from './model.ts'
import { renderIcon } from '../components/icon.tsx'

const CommandDialog = lazy(() =>
	import('./dialog.tsx').then((module) => ({ default: module.CommandDialog })),
)
const ShortcutsDialog = lazy(() =>
	import('./shortcuts-dialog.tsx').then((module) => ({
		default: module.ShortcutsDialog,
	})),
)

export function CommandProvider({ children }: { children: ReactNode }) {
	const { session } = useShellData()
	return (
		<ShortcutProvider
			key={session?.username ?? 'public'}
			actor={session?.username ?? 'public'}
		>
			<CommandController>{children}</CommandController>
		</ShortcutProvider>
	)
}
function CommandController({ children }: { children: ReactNode }) {
	const { session } = useShellData()
	const pathname = useLocation({ select: (location) => location.pathname })
	const [open, setOpen] = useState(false)
	const [shortcuts, setShortcuts] = useState(false)
	const [registrations, setRegistrations] = useState<
		Record<string, Array<Command>>
	>({})
	const register = useCallback((id: string, commands: Array<Command>) => {
		setRegistrations((previous) => ({ ...previous, [id]: commands }))
		return () =>
			setRegistrations((previous) => {
				const next = { ...previous }
				delete next[id]
				return next
			})
	}, [])
	const context = useMemo(
		() => ({ open: () => setOpen(true), register }),
		[register],
	)
	useHotkey(appHotkeys['commands.open'], () => setOpen((value) => !value), {
		requireReset: true,
		enabled: !open,
		ignoreInputs: 'auto',
	})
	useHotkey(
		appHotkeys['shortcuts.open'],
		() => {
			// A modal dialog or fullscreen viewer covers everything outside it.
			if (
				!document.fullscreenElement &&
				!document.querySelector('dialog:modal')
			)
				setShortcuts(true)
		},
		{ requireReset: true },
	)
	// The page's own search field when it has one, otherwise search and commands.
	useHotkey(appHotkeys['search.focus'], () => {
		const field = [
			...document.querySelectorAll<HTMLInputElement>(
				'main input[type="search"], main input[role="searchbox"]',
			),
		].find((input) => input.getClientRects().length > 0 && !input.disabled)
		if (field) field.focus()
		else setOpen(true)
	})
	const router = useRouter()
	const slug =
		session?.organizations.find(
			(org) => orgSlugFromPathname(pathname) === org.slug,
		)?.slug ?? session?.organizations.find((org) => org.personal)?.slug
	const catalog = commandCatalog(session, slug, pathname)
	useHotkeys(
		navigationHotkeys.map(([id, title]) => {
			const command = catalog.find(
				(item) => item.kind === 'page' && item.title === title,
			)
			return {
				hotkey: appHotkeys[id],
				callback: () => {
					if (command?.href)
						void router
							.navigate({ href: command.href })
							.catch((error) => toast.error(String(error)))
				},
				// Rebound chords with a modifier stay out of text fields too.
				options: { enabled: Boolean(command), ignoreInputs: true },
			}
		}),
	)
	return (
		<CommandContext value={context}>
			{children}
			{open ? (
				<Suspense fallback={null}>
					<HotkeysProvider scope="command-menu" exclusive>
						<CommandDialog
							key={JSON.stringify([
								session?.username,
								session?.organizations.map((org) => [org.slug, org.role]),
							])}
							session={session}
							pathname={pathname}
							pageCommands={Object.values(registrations).flat()}
							onClose={() => setOpen(false)}
							onShortcuts={() => {
								setOpen(false)
								setShortcuts(true)
							}}
						/>
					</HotkeysProvider>
				</Suspense>
			) : null}
			{shortcuts ? (
				<Suspense fallback={null}>
					<ShortcutsDialog onClose={() => setShortcuts(false)} />
				</Suspense>
			) : null}
		</CommandContext>
	)
}
export function CommandTrigger() {
	const context = useContext(CommandContext)
	if (!context) return null
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			iconOnly
			aria-label="Search and commands"
			title="Search and commands"
			onClick={context.open}
		>
			{renderIcon('search', { size: '18px' })}
		</Button>
	)
}
