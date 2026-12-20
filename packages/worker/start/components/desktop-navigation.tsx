import { css, type TokenamiProperties } from '@tokenami/css'
import { useState, useSyncExternalStore } from 'react'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import { toast } from '#client/toast.ts'
import type { DesktopNavigationState, DesktopShell } from '../desktop-shell.ts'
import { renderIcon } from './icon.tsx'
import { Input } from './input.tsx'
import { Button } from './button.tsx'

export function DesktopNavigation({ homeHref }: { homeHref: string }) {
	const { shell, state } = useSyncExternalStore(
		subscribeNavigation,
		readNavigation,
		readServerNavigation,
	)
	const [addressOpen, setAddressOpen] = useState(false)
	if (!shell) return null
	const integratedTitlebar = state?.integratedTitlebar && !state.fullscreen
	async function navigate(
		action: 'back' | 'forward' | 'home' | 'copyAddress' | 'openInBrowser',
	) {
		try {
			if (!shell) return
			await shell.navigation[action]()
			if (action === 'copyAddress') toast.success('Address copied')
			setAddressOpen(false)
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error))
		}
	}
	return (
		<nav
			aria-label="App navigation"
			data-desktop-navigation
			{...css({
				'--position': 'sticky',
				'--top': '0',
				'--height': 'var(--desktop-toolbar-height)',
				'--flex-shrink': 0,
				'--z-index': 100,
				'--display': 'flex',
				'--align-items': 'center',
				'--gap': spacing.xs,
				'--padding-inline': 4,
				'--padding-inline-start': integratedTitlebar ? 22 : 4,
				'--background': colors.surface,
				'--border-bottom': `1px solid ${colors.borderSubtle}`,
				'--color': colors.textMuted,
				'--box-sizing': 'border-box',
				'--font-family': typography.fontFamily,
				'--app-region': integratedTitlebar ? 'drag' : undefined,
				'--user-select': 'none',
			})}
		>
			<Button
				type="button"
				aria-label="Back"
				title="Back"
				disabled={!state?.canGoBack}
				variant="ghost"
				size="xs"
				iconOnly
				{...css(noDragCss)}
				onClick={() => void navigate('back')}
			>
				{renderIcon('arrow-left', { size: '12px' })}
			</Button>
			<Button
				type="button"
				aria-label="Forward"
				title="Forward"
				disabled={!state?.canGoForward}
				variant="ghost"
				size="xs"
				iconOnly
				{...css(noDragCss)}
				onClick={() => void navigate('forward')}
			>
				<span
					{...css({ '--display': 'flex', '--transform': 'rotate(180deg)' })}
				>
					{renderIcon('arrow-left', { size: '12px' })}
				</span>
			</Button>
			<Button
				href={homeHref}
				aria-label="Home"
				title="Home"
				variant="ghost"
				size="xs"
				iconOnly
				{...css(noDragCss)}
			>
				{renderIcon('home', { size: '12px' })}
			</Button>
			<div
				onKeyDown={(event) => {
					if (event.key === 'Escape') setAddressOpen(false)
				}}
				{...css({ '--app-region': 'no-drag' })}
			>
				<Button
					type="button"
					aria-label="Page address"
					title="Page address"
					aria-expanded={addressOpen}
					variant="ghost"
					size="xs"
					iconOnly
					{...css(noDragCss)}
					onClick={() => setAddressOpen(!addressOpen)}
				>
					{renderIcon('link', { size: '12px' })}
				</Button>
				{addressOpen ? (
					<div
						onKeyDown={(event) => {
							if (event.key === 'Escape') setAddressOpen(false)
						}}
						{...css({
							'--position': 'absolute',
							'--left': '16px',
							'--top': '100%',
							'--width': 'min(420px, calc(100vw - 32px))',
							'--box-sizing': 'border-box',
							'--background': colors.surface,
							'--border': `1px solid ${colors.border}`,
							'--border-radius': '12px',
							'--box-shadow': '0 8px 28px #0002',
							'--padding': spacing.md,
							'--display': 'flex',
							'--gap': spacing.sm,
							'--flex-wrap': 'wrap',
						})}
					>
						<Input
							size="sm"
							background="canvas"
							aria-label="Page address"
							readOnly
							value={state?.url ?? window.location.href}
							onFocus={(event) => event.currentTarget.select()}
							{...css({ '--width': '100%' })}
						/>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							{...css(noDragCss)}
							onClick={() => void navigate('copyAddress')}
						>
							Copy
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							{...css(noDragCss)}
							onClick={() => void navigate('openInBrowser')}
						>
							Open in browser
						</Button>
					</div>
				) : null}
			</div>
		</nav>
	)
}
const noDragCss: TokenamiProperties = { '--app-region': 'no-drag' }

type NavigationSnapshot = {
	shell: DesktopShell | null
	state: DesktopNavigationState | null
}
const serverNavigation: NavigationSnapshot = { shell: null, state: null }
let navigation: NavigationSnapshot | null = null
const readServerNavigation = () => serverNavigation

function readNavigation() {
	if (!navigation) {
		const bridge = window.kodyDesktop
		navigation =
			bridge?.version === 1
				? { shell: bridge, state: bridge.navigation.initialState ?? null }
				: serverNavigation
	}
	return navigation
}

function subscribeNavigation(notify: () => void) {
	const shell = readNavigation().shell
	if (!shell) return () => {}
	let active = true
	let receivedUpdate = false
	const set = (state: DesktopNavigationState | null) => {
		navigation = { shell, state }
		notify()
	}
	const unsubscribe = shell.navigation.onChange((next) => {
		receivedUpdate = true
		if (active) set(next)
	})
	void shell.navigation
		.getState()
		.then((next) => {
			if (active && !receivedUpdate) set(next)
		})
		.catch((error: unknown) => toast.error(String(error)))
	return () => {
		active = false
		unsubscribe()
	}
}
