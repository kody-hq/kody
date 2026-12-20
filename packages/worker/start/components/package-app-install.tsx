import { controlCorners } from './control-corners.ts'
import { css } from '@tokenami/css'
import { useState, useSyncExternalStore } from 'react'
import type { PackageAppInstallTarget } from '#universal/package-repo-actions.ts'
import type { DesktopAppsBridge } from '../desktop-shell.ts'
import { Button } from './button.tsx'
import { Dialog, DialogActions } from './dialog.tsx'
import { renderIcon } from './icon.tsx'

const subscribeNever = () => () => {}

/** The `kody://` link the desktop shell opens, or offers to install. */
export function packageAppDesktopLink(owner: string, packageName: string) {
	return `kody://app/${encodeURIComponent(owner)}/${encodeURIComponent(packageName)}`
}

/** Query the desktop shell adds when a `kody://` link names a missing app. */
const installSearchParam = 'install'

type InstallState = 'idle' | 'installing' | 'installed' | 'error'

/**
 * Show the package page's server-authorized Install action.
 *
 * Use {@link PackageAppInstallDialog} when the desktop bridge is available,
 * or {@link PackageAppHandoffDialog} to open or download Kody.
 */
export function PackageAppInstallControl(props: {
	install: PackageAppInstallTarget
	openHref: string
	className?: string
	style?: React.CSSProperties
}) {
	const apps = useSyncExternalStore(
		subscribeNever,
		() => window.kodyDesktop?.apps ?? 'browser',
		() => null,
	)
	const requested = useSyncExternalStore(
		subscribeNever,
		() =>
			new URLSearchParams(window.location.search).get(installSearchParam) ===
			'desktop',
		() => false,
	)
	const [choice, setChoice] = useState<boolean | null>(null)
	const open = choice ?? requested
	function close() {
		setChoice(false)
		const url = new URL(window.location.href)
		if (!url.searchParams.has(installSearchParam)) return
		url.searchParams.delete(installSearchParam)
		window.history.replaceState(window.history.state, '', url)
	}
	if (!apps) return null
	return (
		<>
			<Button
				type="button"
				data-testid="install-package-app"
				variant="secondary"
				className={props.className}
				style={props.style}
				onClick={() => setChoice(true)}
			>
				{renderIcon('monitor', { size: '1.1em' })}
				<span>Install</span>
			</Button>
			{open ? (
				apps === 'browser' ? (
					<PackageAppHandoffDialog install={props.install} onClose={close} />
				) : (
					<PackageAppInstallDialog
						apps={apps}
						install={props.install}
						openHref={props.openHref}
						onClose={close}
					/>
				)
			) : null}
		</>
	)
}

export function PackageAppInstallDialog(props: {
	apps: Pick<DesktopAppsBridge, 'install'>
	install: PackageAppInstallTarget
	openHref: string
	onClose: () => void
}) {
	const [state, setState] = useState<InstallState>('idle')
	const [error, setError] = useState<string | null>(null)
	const { install } = props
	async function confirm() {
		setState('installing')
		setError(null)
		try {
			await props.apps.install({
				...install,
				openUrl: new URL(props.openHref, window.location.origin).href,
			})
			setState('installed')
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause))
			setState('error')
		}
	}
	return (
		<Dialog
			open
			onClose={props.onClose}
			dismissOnOutsideClick={state !== 'installing'}
			title={
				state === 'installed'
					? `${install.name} is installed`
					: `Install ${install.name}?`
			}
			description={
				state === 'installed'
					? 'It opens in its own window. Find it with your other apps.'
					: 'It opens in its own window with a launcher on this computer and always runs the latest published version.'
			}
			data-testid="install-package-app-dialog"
		>
			<InstallStage install={install} state={state} />
			{error ? (
				<p role="alert" className={errorClass}>
					{error}
				</p>
			) : null}
			<DialogActions>
				{state === 'installed' ? (
					<Button
						type="button"
						variant="primary"
						data-testid="install-package-app-done"
						onClick={props.onClose}
					>
						Done
					</Button>
				) : (
					<>
						<Button
							type="button"
							variant="secondary"
							disabled={state === 'installing'}
							onClick={props.onClose}
						>
							Cancel
						</Button>
						<Button
							type="button"
							variant="primary"
							data-testid="install-package-app-confirm"
							disabled={state === 'installing'}
							onClick={() => void confirm()}
						>
							{state === 'installing' ? 'Installing' : 'Install'}
						</Button>
					</>
				)}
			</DialogActions>
		</Dialog>
	)
}

/** From a browser: open the desktop shell to install, or download it first. */
export function PackageAppHandoffDialog(props: {
	install: PackageAppInstallTarget
	onClose: () => void
}) {
	const { install } = props
	return (
		<Dialog
			open
			onClose={props.onClose}
			title={`Install ${install.name}?`}
			description="Open Kody on this computer to install it in its own window with a launcher. If you do not have the Kody desktop app yet, download it, then open this page again."
			data-testid="install-package-app-handoff"
		>
			<InstallStage install={install} state="idle" />
			<DialogActions>
				<Button
					href="/download"
					reloadDocument
					variant="secondary"
					data-testid="install-package-app-download"
				>
					Download Kody
				</Button>
				<Button
					href={packageAppDesktopLink(install.owner, install.packageName)}
					variant="primary"
					data-testid="install-package-app-open-in-kody"
					onClick={props.onClose}
				>
					Open in Kody
				</Button>
			</DialogActions>
		</Dialog>
	)
}

function InstallStage(props: {
	install: PackageAppInstallTarget
	state: InstallState
}) {
	const { install, state } = props
	return (
		<div className={stageClass} data-state={state} aria-hidden>
			<div {...css(tileCss)} data-state={state}>
				{install.iconUrl ? (
					<img src={install.iconUrl} alt="" className={iconClass} />
				) : (
					<span className={iconFallbackClass}>
						{install.name.slice(0, 1).toUpperCase()}
					</span>
				)}
			</div>
			<div {...css(dockCss)} data-state={state} />
		</div>
	)
}

const [stageClass] = css.compose({
	'--position': 'relative',
	'--height': '132px',
	'--display': 'grid',
	'--place-items': 'center',
	'--margin-block': 'var(--space_sm)',
})()
const [, tileCss] = css.compose({
	includes: [controlCorners],
	'--width': '72px',
	'--height': '72px',
	'--display': 'grid',
	'--place-items': 'center',
	'--overflow': 'hidden',
	'--background': 'var(--color_surface)',
	'--border': '1px solid var(--color_border)',
	'--z-index': 1,
	'--motion_{&[data-state="installing"]}_animation':
		'var(--anim_install-bob) 900ms ease-in-out infinite',
	'--motion_{&[data-state="installed"]}_animation':
		'var(--anim_install-drop) 700ms cubic-bezier(0.3, 0.7, 0.4, 1) forwards',
	'--reduce-motion_{&[data-state="installed"]}_transform':
		'translateY(30px) scale(0.66)',
})()
const [, dockCss] = css.compose({
	includes: [controlCorners],
	'--position': 'absolute',
	'--inset-inline': '22%',
	'--bottom': '8px',
	'--height': '28px',
	'--background': 'var(--color_primary-soft)',
	'--border': '1px solid var(--color_border)',
	'--motion_{&[data-state="installed"]}_animation':
		'var(--anim_install-settle) 700ms ease-out forwards',
})()
const [iconClass] = css.compose({
	'--width': '100%',
	'--height': '100%',
	'--object-fit': 'cover',
})()
const [iconFallbackClass] = css.compose({
	'--font-size': 'var(--size_xl)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
})()
const [errorClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_danger)',
	'--font-size': 'var(--size_sm)',
})()
