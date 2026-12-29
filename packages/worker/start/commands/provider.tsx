/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { orgSlugFromPathname } from '#universal/org-pages.ts'
import {
	Component,
	Suspense,
	lazy,
	useCallback,
	useContext,
	useMemo,
	useState,
	type ReactNode,
} from 'react'
import {
	HotkeysProvider,
	useAppHotkeys,
	useFormatForAria,
	useHotkey,
	useHotkeys,
} from '@tanstack/react-hotkeys'
import { useLocation, useRouter } from '@tanstack/react-router'
import { createClientOnlyFn } from '@tanstack/react-start'
import { useShellData } from '../routes/__root.tsx'
import { appHotkeys, navigationHotkeys } from './hotkeys.ts'
import { moveTableRow, openTableRowMenu, toggleTableRow } from './table-rows.ts'
import { ShortcutProvider } from './shortcut-provider.tsx'
import { commandCatalog } from './catalog.ts'
import { toast } from '#client/toast.ts'
import { CommandContext } from './context.tsx'
import type { Command } from './model.ts'
import { renderIcon } from '../components/icon.tsx'
import { useResourceLifetime } from '../lib/primitives.ts'

// Both dialogs open in response to browser input. Keep their chunks out of SSR.
const loadCommandDialog = createClientOnlyFn(() =>
	import('./dialog.tsx').then((module) => ({
		default: module.CommandDialog,
	})),
)

const loadShortcutsDialog = createClientOnlyFn(() =>
	import('./shortcuts-dialog.tsx').then((module) => ({
		default: module.ShortcutsDialog,
	})),
)

let CommandDialog = lazy(loadCommandDialog)
let ShortcutsDialog = lazy(loadShortcutsDialog)

class LazyDialogBoundary extends Component<
	{ onError: () => void; children: ReactNode },
	{ failed: boolean }
> {
	override state = { failed: false }

	static getDerivedStateFromError() {
		return { failed: true }
	}

	override componentDidCatch() {
		this.props.onError()
	}

	override render() {
		if (this.state.failed) return null
		return this.props.children
	}
}

function PendingEscapeDismiss({ onCancel }: { onCancel: () => void }) {
	useResourceLifetime(() => {
		function onKeyDown(event: KeyboardEvent) {
			if (event.key !== 'Escape') return
			event.preventDefault()
			onCancel()
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [onCancel])
	return null
}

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
	const [open, setOpen] = useState<
		true | { id: string; label: string } | false
	>(false)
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
	const closeCommands = useCallback(() => setOpen(false), [])
	const closeShortcuts = useCallback(() => setShortcuts(false), [])
	const openCommands = useCallback(() => {
		setShortcuts(false)
		setOpen(true)
	}, [])
	const handleCommandLoadError = useCallback(() => {
		CommandDialog = lazy(loadCommandDialog)
		setOpen(false)
		toast.error('Could not load command menu. Reload the page or try again.')
	}, [])
	const handleShortcutsLoadError = useCallback(() => {
		ShortcutsDialog = lazy(loadShortcutsDialog)
		setShortcuts(false)
		toast.error(
			'Could not load shortcuts dialog. Reload the page or try again.',
		)
	}, [])
	const context = useMemo(
		() => ({
			open: openCommands,
			openScoped: (id: string, label: string) => {
				setShortcuts(false)
				setOpen({ id, label })
			},
			register,
		}),
		[openCommands, register],
	)
	useHotkey(appHotkeys['commands.open'], openCommands, {
		requireReset: true,
		enabled: !open,
		ignoreInputs: 'auto',
	})
	useHotkey(
		appHotkeys['shortcuts.open'],
		() => {
			// A modal dialog or fullscreen viewer covers everything outside it.
			if (
				!open &&
				!shortcuts &&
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
		else openCommands()
	})
	// Registered once for the page, so two tables never both answer a key.
	// Rebound chords with a modifier stay out of text fields too.
	useHotkey(appHotkeys['table.next'], () => moveTableRow(1), {
		ignoreInputs: true,
	})
	useHotkey(appHotkeys['table.previous'], () => moveTableRow(-1), {
		ignoreInputs: true,
	})
	useHotkey(appHotkeys['table.select'], toggleTableRow, {
		requireReset: true,
		ignoreInputs: true,
	})
	useHotkey(appHotkeys['table.menu'], openTableRowMenu, {
		requireReset: true,
		ignoreInputs: true,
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
				<LazyDialogBoundary onError={handleCommandLoadError}>
					<HotkeysProvider scope="command-menu" exclusive>
						<Suspense
							fallback={<PendingEscapeDismiss onCancel={closeCommands} />}
						>
							<CommandDialog
								key={JSON.stringify([
									session?.username,
									session?.organizations.map((org) => [
										org.slug,
										org.role,
										org.personal,
									]),
									open === true ? null : open.id,
								])}
								session={session}
								pathname={pathname}
								pageCommands={
									open === true
										? Object.values(registrations).flat()
										: (registrations[open.id] ?? [])
								}
								scopeLabel={open === true ? undefined : open.label}
								onClose={closeCommands}
								onShortcuts={() => {
									setOpen(false)
									setShortcuts(true)
								}}
							/>
						</Suspense>
					</HotkeysProvider>
				</LazyDialogBoundary>
			) : null}
			{shortcuts ? (
				<LazyDialogBoundary onError={handleShortcutsLoadError}>
					<Suspense
						fallback={<PendingEscapeDismiss onCancel={closeShortcuts} />}
					>
						<ShortcutsDialog onClose={closeShortcuts} />
					</Suspense>
				</LazyDialogBoundary>
			) : null}
		</CommandContext>
	)
}
export function CommandTrigger({ iconSize = '18px' }: { iconSize?: string }) {
	const context = useContext(CommandContext)
	if (!context) return null
	return <CommandTriggerButton onClick={context.open} iconSize={iconSize} />
}

function CommandTriggerButton({
	onClick,
	iconSize,
}: {
	onClick: () => void
	iconSize: string
}) {
	const shortcuts = useAppHotkeys()
	const formatForAria = useFormatForAria()
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			iconOnly
			aria-label="Search and commands"
			aria-keyshortcuts={formatForAria(shortcuts['commands.open'].hotkey)}
			title="Search and commands"
			onClick={onClick}
		>
			{renderIcon('search', { size: iconSize })}
		</Button>
	)
}
