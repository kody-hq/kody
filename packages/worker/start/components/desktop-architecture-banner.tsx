import { css } from '@tokenami/css'
import { useSyncExternalStore } from 'react'
import { colors, radius, shadows, spacing } from '#universal/styles/tokens.ts'
import type { DesktopArchitectureState } from '../desktop-shell.ts'
import { Alert } from './alert.tsx'
import { Button } from './button.tsx'

function architectureName(platform: string, arch: string) {
	if (platform === 'darwin') return arch === 'arm64' ? 'Apple Silicon' : 'Intel'
	return arch === 'arm64' ? 'Arm' : arch
}

/**
 * Fixed to the bottom of the window so it never moves page content when the
 * desktop bridge reports a mismatch after hydration.
 */
export function DesktopArchitectureBanner() {
	const state = useSyncExternalStore(
		subscribeArchitecture,
		readArchitecture,
		readServerArchitecture,
	)
	if (!state || state.status === 'switching') return null
	const running = architectureName(state.platform, state.arch)
	const native = architectureName(state.platform, state.native)
	return (
		<div
			{...css({
				'--position': 'fixed',
				'--inset-inline': spacing.md,
				'--bottom': spacing.md,
				'--z-index': 100,
				'--max-width': '40rem',
				'--margin-inline': 'auto',
				'--border-radius': radius.md,
				'--background-color': colors.surface,
				'--box-shadow': shadows.md,
			})}
		>
			<Alert
				role="status"
				data-testid="desktop-architecture-banner"
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--align-items': 'center',
					'--gap': spacing.sm,
				})}
			>
				<span {...css({ '--flex': '1 1 16rem' })}>
					This is the {running} build of Kody, and this computer runs {native}{' '}
					apps natively. Install the {native} build to run at full speed.
				</span>
				<Button
					variant="primary"
					size="sm"
					href={state.downloadUrl}
					reloadDocument
					onClick={(event) => {
						const bridge = window.kodyDesktop?.architecture
						if (!bridge) return
						event.preventDefault()
						void bridge.download()
					}}
				>
					Download for {native}
				</Button>
			</Alert>
		</div>
	)
}

let architecture: DesktopArchitectureState | null | undefined

function readArchitecture() {
	if (architecture === undefined) {
		const bridge = window.kodyDesktop
		architecture =
			bridge?.version === 1 ? (bridge.architecture?.initialState ?? null) : null
	}
	return architecture
}

function readServerArchitecture() {
	return null
}

function subscribeArchitecture(notify: () => void) {
	const bridge = window.kodyDesktop?.architecture
	if (!bridge) return () => {}
	return bridge.onChange((next) => {
		architecture = next
		notify()
	})
}
