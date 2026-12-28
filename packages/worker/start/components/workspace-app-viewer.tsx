/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { routes } from '#universal/routes.ts'
import { workspaceAppKey } from '#universal/workspace-apps.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { appFramePath, type AppLauncher } from '../app-launch.ts'
import { LoadingIndicator } from './loading-indicator.tsx'
import { Button } from './button.tsx'
import { renderIcon } from './icon.tsx'
import { IdentityIconMark } from './identity-icon-mark.tsx'
import {
	Menu,
	MenuTrigger,
	MenuContent,
	MenuLinkItem,
	MenuItem,
	MenuCheckboxItem,
	MenuSeparator,
} from './menu.tsx'

type WorkspaceApp = {
	name: string
	kodyId: string
	appId?: string | null
	iconUrl: string | null
	appHref: string | null
	canOpenDetail?: boolean
}

type AppActions = {
	app: WorkspaceApp
	launcher: AppLauncher
}

export function AppMenu({
	app,
	launcher,
	reload,
}: AppActions & { reload?: () => void }) {
	const { work } = launcher
	const hosted = launcher.frames !== false && appFramePath(launcher.slug, app)
	const id = workspaceAppKey(app)
	const browser = launcher.defaults.has(id)
	const label = 'Options for ' + app.name
	return (
		<Menu>
			<MenuTrigger
				aria-label={label}
				title={label}
				render={<Button variant="ghost" size="sm" iconOnly />}
			>
				{renderIcon('dots-horizontal', { size: '1.15rem' })}
			</MenuTrigger>
			<MenuContent aria-label={label} align="end">
				{hosted && app.appHref && !reload ? (
					<MenuLinkItem
						href={app.appHref}
						closeOnClick
						reloadDocument
						{...launcher.link(app, browser ? 'kody' : 'browser')}
					>
						{renderIcon(browser ? 'apps' : 'arrow-up-right')}
						{browser ? 'Open in Kody' : 'Open in browser'}
					</MenuLinkItem>
				) : null}
				{reload ? (
					<MenuItem
						css={{ '@media (min-width: 481px)': { display: 'none' } }}
						onClick={reload}
					>
						{renderIcon('refresh')} Reload app
					</MenuItem>
				) : null}
				<MenuItem onClick={() => void work.toggle(id)}>
					{renderIcon('star')}
					{work.isPinned(id) ? 'Unpin' : 'Pin'}
				</MenuItem>
				{app.canOpenDetail !== false ? (
					<MenuLinkItem
						href={routes.communityPackage.href({
							username: launcher.slug,
							kodyId: app.kodyId,
						})}
					>
						{renderIcon('box')}View package
					</MenuLinkItem>
				) : null}
				{hosted ? (
					<>
						<MenuSeparator />
						<MenuCheckboxItem
							closeOnClick
							checked={browser}
							onCheckedChange={(checked) => launcher.setBrowser(app, checked)}
						>
							Always open in browser
						</MenuCheckboxItem>
					</>
				) : null}
			</MenuContent>
		</Menu>
	)
}

type ViewerProps = {
	apps: Array<WorkspaceApp>
	selected: string | undefined
	launcher: AppLauncher
	close: () => void
}

export function WorkspaceAppViewer({
	apps,
	selected,
	launcher,
	close,
}: ViewerProps) {
	// Keep forms and scroll position when switching apps. React moving an
	// iframe reloads it, so DOM order must stay independent of recency.
	const [recent, setRecent] = useState<Array<string>>([])
	const available = new Map<string, WorkspaceApp>()
	let fallback: WorkspaceApp | undefined
	for (const app of apps) {
		const id = workspaceAppKey(app)
		if (id === selected) fallback = app
		else if (!recent.includes(id)) continue
		if (launcher.frames && appFramePath(launcher.slug, app))
			available.set(id, app)
	}
	const current = selected ? available.get(selected) : undefined
	const retained = recent.filter((id) => available.has(id))
	if (selected && current && retained[0] !== selected) {
		setRecent(
			[selected, ...retained.filter((id) => id !== selected)].slice(0, 3),
		)
	} else if (retained.length !== recent.length) {
		setRecent(retained)
	}
	if (!selected && recent.length === 0) return null
	if (launcher.frames === null) return <LoadingIndicator label="Opening app" />
	return (
		<section
			aria-label={current?.name ?? 'Apps'}
			data-workspace-files-content
			data-app-immersive={selected ? 'app' : undefined}
			hidden={!selected}
			css={{
				display: selected ? 'flex' : 'none',
				flexDirection: 'column',
				width: '100%',
				minWidth: 0,
				height: '100dvh',
				background: colors.surface,
				'@media (max-width: 600px)': {
					paddingBottom: 'env(safe-area-inset-bottom, 0px)',
				},
			}}
		>
			{selected && !current ? (
				<div role="status" css={{ margin: 'auto', textAlign: 'center' }}>
					<p>This app isn’t available in Kody.</p>
					<Button onClick={close} data-app-back>
						Back to Apps
					</Button>
					{fallback && fallback.appHref && (
						<Button variant="primary" href={fallback.appHref} reloadDocument>
							Open app
						</Button>
					)}
				</div>
			) : null}
			{[...available]
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([id, app]) => (
					<AppWindow
						key={id}
						app={app}
						launcher={launcher}
						active={app === current}
						close={close}
					/>
				))}
		</section>
	)
}

function AppWindow({
	app,
	launcher,
	active,
	close,
}: AppActions & { active: boolean; close: () => void }) {
	const [generation, setGeneration] = useState(0)
	const [status, setStatus] = useState<
		'loading' | 'app' | 'approval' | 'unavailable'
	>('loading')
	const src = appFramePath(launcher.slug, app)
	if (!src || !app.appHref) return null
	const reload = () => {
		setStatus('loading')
		setGeneration(generation + 1)
	}
	return (
		<div
			hidden={!active}
			css={{
				display: active ? 'flex' : 'none',
				flexDirection: 'column',
				flex: 1,
				minHeight: 0,
			}}
		>
			<header
				css={{
					display: 'flex',
					alignItems: 'center',
					gap: spacing.sm,
					padding: spacing.sm,
					borderBottom: '1px solid ' + colors.borderSubtle,
					'& [data-button]': { flexShrink: 0 },
					'@media (max-width: 480px)': {
						gap: spacing.xs,
						paddingInline: spacing.xs,
						'& [data-app-mark], & [data-app-back] span, & [data-app-reload]': {
							display: 'none',
						},
						'& [data-app-back]': { paddingInline: spacing.sm },
					},
				}}
			>
				<Button
					variant="ghost"
					size="sm"
					onClick={close}
					data-app-back
					aria-label="Back to Apps"
				>
					{renderIcon('arrow-left')}
					<span>Apps</span>
				</Button>
				<span data-app-mark>
					<IdentityIconMark name={app.name} iconUrl={app.iconUrl} size="rail" />
				</span>
				<h1
					title={app.name}
					css={{
						flex: 1,
						fontSize: '1rem',
						minWidth: 0,
						whiteSpace: 'nowrap',
						overflow: 'hidden',
						textOverflow: 'ellipsis',
						margin: 0,
					}}
				>
					{app.name}
				</h1>
				<Button
					variant="ghost"
					size="sm"
					iconOnly
					data-app-reload
					onClick={reload}
					aria-label="Reload app"
					title="Reload app"
				>
					{renderIcon('refresh')}
				</Button>
				<Button
					variant="secondary"
					size="sm"
					href={app.appHref}
					{...launcher.link(app, 'browser')}
					reloadDocument
				>
					Open in browser {renderIcon('arrow-up-right')}
				</Button>
				<AppMenu app={app} launcher={launcher} reload={reload} />
			</header>
			{status === 'approval' || status === 'unavailable' ? (
				<p
					role="status"
					css={{ margin: 'auto', padding: spacing.lg, textAlign: 'center' }}
				>
					{status === 'approval'
						? 'Open this app in your browser to approve access, then reload it here.'
						: 'This app couldn’t load here. Try reloading it or open it in your browser.'}
				</p>
			) : (
				<>
					{status === 'loading' ? (
						<LoadingIndicator overlay label={'Opening ' + app.name} />
					) : null}
					<iframe
						key={generation}
						data-workspace-app-frame
						title={app.name}
						src={src}
						referrerPolicy="no-referrer"
						aria-busy={status === 'loading'}
						onLoad={(event) => {
							// Only the scriptless Kody wrapper is readable. Never inspect the app.
							const result =
								event.currentTarget.contentDocument?.body?.dataset.kodyLaunch
							setStatus(
								result === 'app' || result === 'approval'
									? result
									: 'unavailable',
							)
						}}
						css={{
							flex: 1,
							width: '100%',
							minHeight: 0,
							border: 0,
							background: colors.surface,
						}}
					/>
				</>
			)}
		</div>
	)
}
