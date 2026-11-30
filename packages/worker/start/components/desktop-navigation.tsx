/** @jsxImportSource @emotion/react */
import { Global, type CSSObject } from '@emotion/react'
import { useState, useSyncExternalStore } from 'react'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import { toast } from '#client/toast.ts'
import type { DesktopNavigationState, DesktopShell } from '../desktop-shell.ts'
import { SiteLink } from './site-link.tsx'
import { renderIcon } from './icon.tsx'
import { Input } from './input.tsx'

const toolbarHeight = 32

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
		<>
			<Global
				styles={{
					':root': {
						'--desktop-toolbar-height': `${toolbarHeight}px`,
						'--app-frame-min-height': '0px',
					},
					body: {
						display: 'flex',
						flexDirection: 'column',
						minHeight: '100dvh',
					},
					'body:has([data-workspace-files])': {
						height: '100dvh',
						'& [data-workspace-content]': {
							display: 'flex',
							flexDirection: 'column',
							minHeight: 0,
						},
						'& [data-workspace-files]': {
							flex: 1,
							minHeight: 0,
							gridTemplateRows: 'minmax(0, 1fr)',
							'@media (max-width: 600px)': {
								gridTemplateRows: 'auto minmax(0, 1fr)',
							},
							'& > aside': { height: 'auto' },
							'& > [data-workspace-panel]': {
								minHeight: 0,
								flexDirection: 'column',
								'&::before': { maxHeight: 'calc(100% + 3rem)' },
							},
						},
						'& [data-workspace-files-content]': {
							height: 'auto',
							minHeight: 0,
							flex: 1,
						},
					},
				}}
			/>
			<nav
				aria-label="App navigation"
				data-desktop-navigation
				css={{
					position: 'sticky',
					top: 0,
					height: toolbarHeight,
					flexShrink: 0,
					zIndex: 100,
					display: 'flex',
					alignItems: 'center',
					gap: spacing.xs,
					paddingInline: integratedTitlebar ? '88px 16px' : '16px',
					background: colors.surface,
					borderBottom: `1px solid ${colors.borderSubtle}`,
					color: colors.textMuted,
					boxSizing: 'border-box',
					fontFamily: typography.fontFamily,
					WebkitAppRegion: integratedTitlebar ? 'drag' : undefined,
					userSelect: 'none',
				}}
			>
				<button
					type="button"
					aria-label="Back"
					title="Back"
					disabled={!state?.canGoBack}
					css={buttonCss}
					onClick={() => void navigate('back')}
				>
					{renderIcon('arrow-left', { size: '12px' })}
				</button>
				<button
					type="button"
					aria-label="Forward"
					title="Forward"
					disabled={!state?.canGoForward}
					css={buttonCss}
					onClick={() => void navigate('forward')}
				>
					<span css={{ display: 'flex', transform: 'rotate(180deg)' }}>
						{renderIcon('arrow-left', { size: '12px' })}
					</span>
				</button>
				<SiteLink
					href={homeHref}
					aria-label="Home"
					title="Home"
					css={buttonCss}
				>
					{renderIcon('home', { size: '12px' })}
				</SiteLink>
				<div
					onKeyDown={(event) => {
						if (event.key === 'Escape') setAddressOpen(false)
					}}
					css={{
						WebkitAppRegion: 'no-drag',
					}}
				>
					<button
						type="button"
						aria-label="Page address"
						title="Page address"
						aria-expanded={addressOpen}
						css={buttonCss}
						onClick={() => setAddressOpen(!addressOpen)}
					>
						{renderIcon('link', { size: '12px' })}
					</button>
					{addressOpen ? (
						<div
							onKeyDown={(event) => {
								if (event.key === 'Escape') setAddressOpen(false)
							}}
							css={{
								position: 'absolute',
								left: 16,
								top: '100%',
								width: 'min(420px, calc(100vw - 32px))',
								boxSizing: 'border-box',
								background: colors.surface,
								border: `1px solid ${colors.border}`,
								borderRadius: 12,
								boxShadow: '0 8px 28px #0002',
								padding: spacing.md,
								display: 'flex',
								gap: spacing.sm,
								flexWrap: 'wrap',
							}}
						>
							<Input
								size="sm"
								background="canvas"
								aria-label="Page address"
								readOnly
								value={state?.url ?? window.location.href}
								onFocus={(event) => event.currentTarget.select()}
								css={{
									width: '100%',
								}}
							/>
							<button
								type="button"
								css={textButtonCss}
								onClick={() => void navigate('copyAddress')}
							>
								Copy
							</button>
							<button
								type="button"
								css={textButtonCss}
								onClick={() => void navigate('openInBrowser')}
							>
								Open in browser
							</button>
						</div>
					) : null}
				</div>
			</nav>
		</>
	)
}
const buttonCss: CSSObject = {
	WebkitAppRegion: 'no-drag',
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	width: 28,
	height: 28,
	padding: 0,
	border: 0,
	borderRadius: 7,
	background: 'transparent',
	color: 'inherit',
	cursor: 'pointer',
	'&:hover:not(:disabled)': { background: colors.primarySoft },
	'&:disabled': { opacity: 0.3, cursor: 'default' },
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 2,
	},
}
const textButtonCss: CSSObject = {
	...buttonCss,
	width: 'auto',
	paddingInline: spacing.sm,
	fontFamily: 'inherit',
	fontSize: 13,
}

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
