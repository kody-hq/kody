import { css } from '@tokenami/css'
import { Badge } from './badge.tsx'
import { Button } from './button.tsx'
import { Switch } from './choice-controls.tsx'
import { renderIcon } from './icon.tsx'
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuSeparator,
	MenuTrigger,
} from './menu.tsx'
import { useId, useRef, useState, type ReactNode } from 'react'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import {
	loadExecutionContextsPage,
	runExecutionContextDaemonAction,
} from '#start/server/execution-contexts'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { desktopSetupPanelAction } from '#universal/desktop-setup-stages.ts'
import type { ExecutionContextListItem } from '#universal/execution-contexts.ts'
import type {
	DesktopExecutionState,
	DesktopMachineMenuCommand,
} from '../desktop-shell.ts'
import { oneRunnerCopy, useDesktopMachine } from './desktop-execution.tsx'
import type { DesktopMenuClaim } from './desktop-machine-menu.ts'

type MachineFeedback = {
	routingError?: string
	notice?: string | null
	logLines?: Array<string>
}

/** `orgSlug`: the team org this page is for, if not the personal workspace. */
export function DesktopMachinePanel({
	orgSlug: selectedOrgSlug = null,
}: {
	orgSlug?: string | null
} = {}) {
	const machine = useDesktopMachine()
	const contextId = machine?.state?.contextId
	const commands = useRef(machine?.commands)
	commands.current = machine?.commands
	useQuery({
		queryKey: ['desktop-machine-status-poll', contextId],
		queryFn: async () => {
			await commands.current?.('status')
			return true
		},
		enabled: Boolean(contextId),
		refetchInterval: 15000,
		refetchIntervalInBackground: true,
		refetchOnWindowFocus: false,
		retry: false,
		gcTime: 0,
	})
	const orgSlug = machine?.orgSlug ?? null
	const loadPage = useServerFn(loadExecutionContextsPage)
	const daemonAction = useServerFn(runExecutionContextDaemonAction)
	const client = useQueryClient()
	const serverKey = ['desktop-machine-server', orgSlug, contextId]
	const server = useQuery({
		queryKey: serverKey,
		queryFn: async () => {
			const page = await loadPage({
				data: { orgSlug: orgSlug!, contextId: contextId!, search: [] },
			})
			return page.payload.enabled ? page.payload.selected : null
		},
		enabled: Boolean(orgSlug && contextId),
		refetchInterval: 15000,
		retry: false,
	})
	const [routingBusy, setRoutingBusy] = useState(false)
	const routingInFlight = useRef(false)
	const [feedback, setFeedback] = useState<
		MachineFeedback & { orgSlug: typeof orgSlug; contextId: typeof contextId }
	>({ orgSlug, contextId })
	if (feedback.orgSlug !== orgSlug || feedback.contextId !== contextId)
		setFeedback({ orgSlug, contextId })
	const { routingError, notice, logLines } = feedback
	async function daemon(action: DesktopMachineMenuCommand) {
		if (!orgSlug || !contextId || routingInFlight.current) return
		routingInFlight.current = true
		setRoutingBusy(true)
		// Forgetting and reattaching the same registration retires this request.
		// Keep the command lock until the action and status refresh settle.
		const pending = { orgSlug, contextId, logLines }
		setFeedback(pending)
		const report = (result: MachineFeedback) =>
			setFeedback((current) =>
				current === pending ? { ...pending, ...result } : current,
			)
		try {
			const result = (await daemonAction({
				data: { orgSlug, contextId, action },
			})) as
				| { ok: true; message: string | null; lines: Array<string> | null }
				| { ok: false; message?: string }
			if (!result.ok)
				report({
					routingError: result.message ?? `Could not ${action} this machine.`,
				})
			else if (action === 'logs') report({ logLines: result.lines ?? [] })
			else if (action === 'update') report({ notice: result.message })
		} catch (error) {
			report({
				routingError: error instanceof Error ? error.message : String(error),
			})
		} finally {
			try {
				await client.invalidateQueries({ queryKey: serverKey, exact: true })
			} finally {
				routingInFlight.current = false
				setRoutingBusy(false)
			}
		}
	}
	const serverReady = server.isSuccess && Boolean(server.data)
	const menu = machine?.menuBridge
	const [menuCommand, setMenuCommand] = useState<DesktopMenuClaim | null>(null)
	useResourceLifetime(() => {
		if (
			!menu ||
			menuCommand ||
			!orgSlug ||
			!contextId ||
			!serverReady ||
			routingBusy
		)
			return () => {}
		let stopped = false
		const take = () => {
			void menu
				.claim(orgSlug, contextId)
				.then((claim) => {
					if (!stopped && claim) setMenuCommand(claim)
				})
				.catch(() => {
					// The desktop bridge can disconnect while navigating.
				})
		}
		const remove = menu.onMenuCommand?.(take)
		take()
		return () => {
			stopped = true
			remove?.()
		}
	}, [menu, menuCommand, orgSlug, contextId, serverReady, routingBusy])
	const daemonRef = useRef(daemon)
	daemonRef.current = daemon
	useExternalInstanceSync(() => {
		// The native menu stays available while panel controls are disabled.
		// Consume its command only when the previous request has settled.
		if (
			!menu ||
			!menuCommand ||
			!orgSlug ||
			!contextId ||
			!serverReady ||
			routingBusy ||
			routingInFlight.current
		)
			return
		setMenuCommand(null)
		if (menu.consume(menuCommand, orgSlug, contextId))
			void daemonRef.current(menuCommand.command)
	}, [menu, menuCommand, orgSlug, contextId, serverReady, routingBusy])
	if (!machine) return null
	return (
		<DesktopMachineCard
			machine={machine}
			serverContext={server.isError ? null : (server.data ?? null)}
			selectedOrgSlug={selectedOrgSlug}
			daemon={daemon}
			routingBusy={routingBusy}
			routingError={
				routingError ??
				(server.isError
					? 'Could not refresh machine status. Retrying automatically.'
					: null)
			}
			notice={notice}
			logLines={logLines}
		/>
	)
}

export function DesktopMachineCard({
	machine,
	serverContext,
	selectedOrgSlug = null,
	daemon,
	routingBusy = false,
	routingError = null,
	notice = null,
	logLines = null,
}: {
	machine: Omit<
		NonNullable<ReturnType<typeof useDesktopMachine>>,
		'orgSlug' | 'menuBridge'
	>
	serverContext: Pick<
		ExecutionContextListItem,
		| 'status'
		| 'client'
		| 'paused'
		| 'canPause'
		| 'canResume'
		| 'canControlDaemon'
		| 'canReadDaemonLogs'
	> | null
	selectedOrgSlug?: string | null
	daemon: (action: DesktopMachineMenuCommand) => Promise<void>
	routingBusy?: boolean
	routingError?: string | null
	notice?: string | null
	logLines?: Array<string> | null
}) {
	const id = useId()
	const routingLabel = `${id}-routing`
	const commandsLabel = `${id}-commands`
	const autoUpdateLabel = `${id}-auto-update`
	const state = machine.state
	const pausedInKody = serverContext?.paused ?? null
	const panelAction = desktopSetupPanelAction({
		state,
		needsAccountOnboarding: machine.needsAccountOnboarding,
	})
	const ready = Boolean(state?.supported && !state.blocked)
	const status = machineStatus(state, pausedInKody)
	const online = serverContext?.status === 'online'
	const canUpdate =
		ready &&
		online &&
		serverContext.canControlDaemon === true &&
		serverContext.client?.outdated === true
	const canReadLogs = ready && Boolean(serverContext?.canReadDaemonLogs)
	const canManage = ready && panelAction.kind === 'manage'
	const canForget = Boolean(state?.hasSetup)
	const canRoute = pausedInKody
		? serverContext?.canResume === true
		: serverContext?.canPause === true
	const showRouting =
		ready && Boolean(serverContext) && (canRoute || !!pausedInKody)
	const showCommands = Boolean(state?.contextId && state.supported)
	const showAutoUpdate =
		ready && typeof state?.autoUpdate === 'boolean' && !!machine.autoUpdate
	const runnerMode = state?.runner?.mode
	const showFooter =
		ready &&
		(runnerMode === 'service' ||
			runnerMode === 'external' ||
			(!state?.contextId && !!state?.existingContext))
	return (
		<section
			aria-label="This machine"
			data-testid="desktop-machine"
			{...css({
				'--margin-bottom': spacing.lg,
				'--background': colors.surface,
				'--border': `1px solid ${colors.border}`,
				'--border-radius': radius.lg,
				'--box-shadow': shadows.sm,
			})}
		>
			<div className={headClass}>
				<div
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.md,
						'--min-width': '0',
					})}
				>
					<span aria-hidden="true" className={iconWellClass}>
						{renderIcon('monitor', { size: '1.375rem' })}
					</span>
					<div {...css({ '--min-width': '0' })}>
						<h2 className={nameClass}>
							{state?.name || 'This machine'}
							{state?.name ? <Badge>This machine</Badge> : null}
						</h2>
						<p
							data-testid="desktop-machine-status"
							title={state?.runner?.label || undefined}
							className={statusClass}
						>
							{status.tone ? (
								<span aria-hidden="true" {...css(dotCss(status.tone))} />
							) : null}
							{status.label}
						</p>
					</div>
				</div>
				<div className={actionsClass}>
					{ready && state?.contextId ? (
						<Button
							type="button"
							variant="secondary"
							disabled={state.busy}
							onClick={() => void machine.toggle()}
						>
							{state.running ? 'Pause' : 'Resume'}
						</Button>
					) : null}
					{ready &&
					state?.contextId &&
					state.runner?.canRestart &&
					machine.restart ? (
						<Button
							type="button"
							variant="secondary"
							disabled={state.busy}
							onClick={() => void machine.restart?.()}
						>
							Restart
						</Button>
					) : null}
					{ready && !canManage ? (
						<Button
							type="button"
							variant="primary"
							disabled={state?.busy || panelAction.kind === 'unavailable'}
							onClick={() => machine.open(selectedOrgSlug)}
						>
							{panelAction.label}
						</Button>
					) : null}
					{canReadLogs || canUpdate || canManage || canForget ? (
						<Menu>
							<MenuTrigger
								render={
									<Button
										variant="secondary"
										iconOnly
										aria-label="More actions for this machine"
										data-testid="desktop-machine-more"
									/>
								}
							>
								{renderIcon('dots-horizontal', { size: '1.25rem' })}
							</MenuTrigger>
							<MenuContent
								align="end"
								aria-label="Machine actions"
								{...css({ '--min-width': '14rem' })}
							>
								{canReadLogs ? (
									<MenuItem
										disabled={routingBusy}
										onClick={() => void daemon('logs')}
										data-testid="desktop-machine-logs"
									>
										{logLines ? 'Refresh runner log' : 'Show runner log'}
									</MenuItem>
								) : null}
								{canUpdate ? (
									<MenuItem
										disabled={state?.busy || routingBusy}
										onClick={() => void daemon('update')}
										data-testid="desktop-machine-update"
									>
										Update runner now
									</MenuItem>
								) : null}
								{canManage ? (
									<MenuItem
										disabled={state?.busy}
										onClick={() => machine.open(selectedOrgSlug)}
									>
										{panelAction.label}
									</MenuItem>
								) : null}
								{canForget ? (
									<>
										{canReadLogs || canUpdate || canManage ? (
											<MenuSeparator />
										) : null}
										<MenuItem
											tone="danger"
											disabled={state?.busy}
											onClick={machine.forget}
											data-testid="desktop-machine-forget"
										>
											Forget this machine…
										</MenuItem>
									</>
								) : null}
							</MenuContent>
						</Menu>
					) : null}
				</div>
			</div>
			{showRouting || showCommands || showAutoUpdate ? (
				<div {...css({ '--border-top': `1px solid ${colors.borderSubtle}` })}>
					{showRouting ? (
						<SettingRow
							id={routingLabel}
							label="Accept new executes"
							description={
								pausedInKody ? (
									<span data-testid="desktop-machine-paused">
										Paused in Kody
										{pausedInKody.reason ? `: ${pausedInKody.reason}` : ''}.
										Chains skip this machine and host commands are refused until
										it is resumed. The runner stays connected.
									</span>
								) : (
									'Turn off to stop routing work here without stopping the runner.'
								)
							}
						>
							<Switch
								aria-labelledby={routingLabel}
								aria-busy={routingBusy}
								checked={!pausedInKody}
								disabled={!canRoute || state?.busy || routingBusy}
								onCheckedChange={() =>
									void daemon(pausedInKody ? 'resume' : 'pause')
								}
								data-testid="desktop-machine-routing"
							/>
						</SettingRow>
					) : null}
					{showCommands && state ? (
						<SettingRow
							id={commandsLabel}
							label="Host commands"
							description={`Let packages run commands directly on this ${platformNoun(state.platform)}.`}
						>
							<Switch
								aria-labelledby={commandsLabel}
								checked={state.commandsEnabled === true}
								disabled={state.busy || state.commandsEnabled === null}
								onCheckedChange={() =>
									void machine.commands(state.commandsEnabled ? 'off' : 'on')
								}
								data-testid="desktop-machine-commands"
							/>
						</SettingRow>
					) : null}
					{showAutoUpdate && state ? (
						<SettingRow
							id={autoUpdateLabel}
							label="Automatic updates"
							description={autoUpdateCopy(
								state.autoUpdate === true,
								serverContext,
							)}
						>
							{canUpdate ? (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={state.busy || routingBusy}
									onClick={() => void daemon('update')}
									data-testid="desktop-machine-update-now"
								>
									Update now
								</Button>
							) : null}
							<Switch
								aria-labelledby={autoUpdateLabel}
								checked={state.autoUpdate === true}
								disabled={state.busy}
								onCheckedChange={(enabled) =>
									void machine.autoUpdate?.(enabled)
								}
								data-testid="desktop-machine-auto-update"
							/>
						</SettingRow>
					) : null}
				</div>
			) : null}
			{(ready && panelAction.kind === 'unavailable') ||
			notice ||
			logLines ||
			machine.error ||
			routingError ? (
				<div
					{...css({
						'--display': 'grid',
						'--gap': spacing.sm,
						'--padding': `${spacing.md} ${spacing.lg}`,
						'--border-top': `1px solid ${colors.borderSubtle}`,
						'--{&>p}_margin': 0,
					})}
				>
					{ready && panelAction.kind === 'unavailable' ? (
						<p
							data-testid="desktop-setup-unavailable"
							{...css({ '--color': colors.textMuted })}
						>
							{panelAction.reason}
						</p>
					) : null}
					{notice ? <p role="status">{notice}</p> : null}
					{logLines ? (
						<pre
							data-testid="desktop-machine-log"
							{...css({
								'--margin': 0,
								'--max-height': '16rem',
								'--overflow': 'auto',
								'--padding': spacing.sm,
								'--background': colors.background,
								'--border': `1px solid ${colors.border}`,
								'--border-radius': radius.sm,
								'--font-size': '0.8125rem',
								'--white-space': 'pre-wrap',
							})}
						>
							{logLines.length ? logLines.join('\n') : 'No log lines yet.'}
						</pre>
					) : null}
					{machine.error ? <p role="alert">{machine.error}</p> : null}
					{routingError ? <p role="alert">{routingError}</p> : null}
				</div>
			) : null}
			{showFooter ? (
				<p data-testid="desktop-machine-runner-note" className={footerClass}>
					{runnerMode === 'external' ? (
						<>
							{oneRunnerCopy} It was started with <code>kody daemon</code>{' '}
							outside this app.
						</>
					) : (
						<>
							Runs as a background service installed by{' '}
							<code>kody daemon install</code>. This app controls it, so there's
							only one runner per machine.
						</>
					)}
				</p>
			) : null}
		</section>
	)
}

type StatusTone = 'ok' | 'warning' | 'idle'

function machineStatus(
	state: DesktopExecutionState | undefined,
	pausedInKody: { by?: string | null } | null,
): { label: string; tone: StatusTone | null } {
	if (!state) return { label: 'Checking this machine…', tone: null }
	if (!state.supported)
		return {
			label: 'Local execution is not available on this platform.',
			tone: null,
		}
	if (state.blocked)
		return {
			label:
				'This app manages a registration for another workspace. Switch to that account to manage it.',
			tone: null,
		}
	if (state.contextId) {
		if (pausedInKody)
			return {
				label: `Paused in Kody${pausedInKody.by ? ` by @${pausedInKody.by}` : ''}`,
				tone: 'warning',
			}
		if (state.running)
			return {
				label:
					state.runner?.mode === 'service' || state.runner?.mode === 'external'
						? 'Running · shared with the kody CLI'
						: 'Running',
				tone: 'ok',
			}
		return { label: state.runner?.label || 'Runner paused', tone: 'idle' }
	}
	if (state.existingContext)
		return { label: 'Registered with the kody CLI', tone: 'idle' }
	if (state.cliReady)
		return { label: 'Signed in · Setup incomplete', tone: 'idle' }
	return { label: 'Not set up', tone: 'idle' }
}

function platformNoun(platform: string) {
	if (platform === 'darwin') return 'Mac'
	if (platform === 'win32') return 'PC'
	return 'machine'
}

function autoUpdateCopy(
	enabled: boolean,
	context: {
		client?: {
			version?: string | null
			outdated?: boolean
			latestVersion?: string | null
		} | null
	} | null,
) {
	const client = context?.client
	if (client?.outdated && client.latestVersion)
		return `Outdated: ${client.latestVersion} is out.`
	if (client?.version)
		return client.latestVersion
			? 'Runner is up to date.'
			: "Couldn't check for updates."
	return `Automatic runner updates are ${enabled ? 'on' : 'off'}.`
}

function SettingRow({
	id,
	label,
	description,
	children,
}: {
	id: string
	label: string
	description: ReactNode
	children: ReactNode
}) {
	return (
		<div
			{...css({
				'--display': 'flex',
				'--align-items': 'center',
				'--justify-content': 'space-between',
				'--gap': spacing.md,
				'--padding': `${spacing.md} ${spacing.lg}`,
				'--siblings_border-top': `1px solid ${colors.borderSubtle}`,
			})}
		>
			<div {...css({ '--min-width': '0' })}>
				<p id={id} {...css({ '--margin': 0, '--font-weight': 600 })}>
					{label}
				</p>
				<p
					{...css({
						'--margin': 0,
						'--color': colors.textMuted,
						'--font-size': typography.fontSize.sm,
					})}
				>
					{description}
				</p>
			</div>
			<div
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--gap': spacing.md,
					'--flex': 'none',
				})}
			>
				{children}
			</div>
		</div>
	)
}

const [headClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_lg) var(--space_lg) var(--space_md)',
})()

const [iconWellClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--flex': 'none',
	'--width': '2.5rem',
	'--height': '2.5rem',
	'--border-radius': 'var(--radius_md)',
	'--background': 'var(--color_primary-soft)',
	'--color': 'var(--color_primary-text)',
})()

const [nameClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--margin': 0,
	'--font-size': 'var(--size_lg)',
	'--overflow-wrap': 'anywhere',
})()

const [statusClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--margin': 'var(--space_xs) 0 0',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const toneColor: Record<StatusTone, string> = {
	ok: colors.primary,
	warning: colors.warning,
	idle: colors.textMuted,
}

function dotCss(tone: StatusTone) {
	return {
		'--flex': 'none',
		'--width': '0.5rem',
		'--height': '0.5rem',
		'--border-radius': radius.full,
		'--background': toneColor[tone],
		'--box-shadow': `0 0 0 3px color-mix(in srgb, ${toneColor[tone]} 20%, transparent)`,
	} as const
}

const [actionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const [footerClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_md) var(--space_lg)',
	'--border-top': '1px solid var(--color_border-subtle)',
	'--background': 'var(--color_background)',
	'--border-radius': '0 0 var(--radius_lg) var(--radius_lg)',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()
