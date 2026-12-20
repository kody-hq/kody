import { css } from '@tokenami/css'
import { Table } from '../components/table.tsx'
import { Button } from '../components/button.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'

import { useQuery } from '@tanstack/react-query'
import {
	executionContextMachineAccessQuery,
	useRefreshExecutionContextsPage,
} from '../execution-contexts-query.ts'
import { type ReactNode, useState } from 'react'
import { useNow } from '../lib/use-now.ts'
import { useRouter } from '@tanstack/react-router'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	PageSection,
	usePageSectionVisibility,
} from '../components/page-section.tsx'
import { orgResourcePath } from '#universal/org-pages.ts'
import {
	cancelExecutionContextRun,
	deleteExecutionContext,
	dismissExecutionContextNotice,
	grantExecutionContextMachineAccess,
	loadExecutionContextAudit,
	previewExecutionContextShare,
	loadExecutionContextRuns,
	optIntoExecutionContext,
	optOutOfExecutionContext,
	removeExecutionContextShare,
	revokeExecutionContextMachineAccess,
	runExecutionContextDaemonAction,
	setExecutionContextHopRecording,
	setExecutionChain,
	shareExecutionContext,
	turnOffExecutionContextCommands,
} from '#start/server/execution-contexts'
import {
	optInCopy,
	presetLabels,
	shareCopy,
	stopSharingConfirm,
} from '#universal/execution-context-trust-copy.ts'
import {
	type ExecutionChain,
	type ExecutionContextAuditPage,
	type ExecutionContextListItem,
	type ExecutionContextMachineAccess,
	type ExecutionContextMachineAccessEntry,
	type ExecutionContextPreset,
	type ExecutionContextRunPage,
	type ExecutionContextShareGrant,
	type ExecutionContextShellUse,
	auditEventLabel,
	chainEntryInputs,
	chainHasCloud,
	chainIsFull,
	chainPosition,
	commandAuditSummary,
	contextDisplayStatus,
	contextOptInControl,
	daemonRunsAsLabel,
	displayStatusLabel,
	durationLabel,
	grantSummaryDetail,
	insertBeforeCloud,
	loginPredatesPermissionsMessage,
	machineAccessKindLabels,
	machineAccessSubjectLabel,
	accessBitsLabel,
	ordinal,
	runFallbackLabel,
	runOutcomeLabels,
	sharingSummary,
	unusableReasonCopy,
} from '#universal/execution-contexts.ts'
import { Inline, Stack } from '../components/layout.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { UndoToast } from '../components/undo-toast.tsx'
import { useUndoableAction } from '../components/use-undoable-action.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	accountDisclosureCss,
} from './account-management-components.tsx'
import { Badge } from '../components/badge.tsx'
import { TextLink } from '../components/text-link.tsx'
import { selectCss } from './package-collaborators-parts.tsx'
import {
	formatTimestamp,
	formatTimestampDate,
} from '../components/local-timestamp.tsx'
import { Input, Select } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

const [sectionClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()
const [mutedClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--margin': 0,
})()
const [subheadingClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
})()
const [smallMutedClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
})()
const target = { '--min-height': '44px' } as const
const [calloutClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border': '1px solid var(--color_border)',
	'--border-radius': 'var(--radius_md)',
	'--background': 'var(--color_primary-softest)',
	'--{&_p,&_ul}_margin': 0,
})()

type Failure = { ok: false; error: string; message: string }

const unexpectedErrorText = 'Something went wrong. Try again.'
const unexpectedFailure: Failure = {
	ok: false,
	error: 'unexpected',
	message: unexpectedErrorText,
}

function failureText(result: Failure) {
	return result.error === 'credential_scope'
		? loginPredatesPermissionsMessage
		: result.message
}

const allMembersKey = 'all-members'

function subjectLabel(grant: ExecutionContextShareGrant) {
	return grant.subject.kind === 'user'
		? `@${grant.subject.handle}`
		: `team ${grant.subject.slug}`
}

export function ExecutionContextDetailPage(props: {
	orgSlug: string
	context: ExecutionContextListItem
	chain: ExecutionChain
	contexts: ReadonlyArray<ExecutionContextListItem>
	accessLabel: string
	backHref: string
	currentHref: string
}) {
	const { context, orgSlug } = props
	const { actorKey } = useMatchedPageScope()
	const runHistory = usePageSectionVisibility()
	const [auditOpened, setAuditOpened] = useState(false)
	const refresh = useRefreshExecutionContextsPage()
	const status = contextDisplayStatus(context)
	const position = chainPosition(props.chain.entries, context.id)
	const daemon = useDaemonControls({ orgSlug, context, onChanged: refresh })
	const nameForId = (id: string) =>
		props.contexts.find((item) => item.id === id)?.name
	const operator = context.isOperator
		? 'A machine you operate.'
		: `A machine @${context.operator.handle} operates.`
	const chainSentence =
		context.status === 'revoked'
			? 'It is revoked.'
			: position !== null
				? `It is ${ordinal(position)} in your chain for @${orgSlug}.`
				: context.chainUsage.chainCount === 0
					? 'It is not in any chain.'
					: 'It is not in your chain.'
	return (
		<AccountManagementShell layout="detail" currentHref={props.currentHref}>
			<Stack gap="sm">
				<TextLink href={props.backHref} data-testid="execution-context-back">
					Back to execution contexts
				</TextLink>
				<AccountPageHeader
					title={context.name}
					description={`${operator} ${chainSentence}`}
					actions={daemon.headerActions}
					currentHref={props.currentHref}
				/>
			</Stack>
			<Stack gap="lg" data-testid="execution-context-detail">
				<Inline gap="sm" align="center">
					<Badge
						tone={
							status === 'online' || status === 'busy' ? 'accent' : 'neutral'
						}
						data-testid="context-status"
					>
						{displayStatusLabel(status)}
					</Badge>
					{context.client?.outdated && context.client.latestVersion ? (
						<Badge tone="warning" data-testid="context-daemon-outdated">
							Update to CLI {context.client.latestVersion}
						</Badge>
					) : null}
					{context.status === 'revoked' && context.revokedAt ? (
						<span className={smallMutedClass}>
							Revoked {formatTimestampDate(context.revokedAt)}
						</span>
					) : context.lastSeenAt ? (
						<span className={smallMutedClass}>
							Last seen {formatTimestamp(context.lastSeenAt)}
						</span>
					) : null}
				</Inline>
				{!context.usable && context.unusableReason ? (
					<AccountManagementMessage>
						{unusableReasonCopy({
							reason: context.unusableReason,
							name: context.name,
							operator: context.operator.handle,
							orgSlug,
						})}
					</AccountManagementMessage>
				) : null}
				<NoticesPanel orgSlug={orgSlug} context={context} onChanged={refresh} />
				<AccountManagementPanel title="Overview">
					<dl {...css(factGridCss)}>
						<Fact label="Operator">
							{context.isOperator ? 'You' : `@${context.operator.handle}`}
						</Fact>
						<Fact label="Owned by">@{context.ownerOrg.slug}</Fact>
						<Fact label="Your access" testId="context-chain-usage">
							{context.status === 'revoked' ? 'Revoked' : props.accessLabel}
						</Fact>
						<Fact label="Exposes">
							{grantSummaryDetail(context.grantSummary)}
						</Fact>
					</dl>
				</AccountManagementPanel>
				{daemon.panel}
				<CommandsPanel
					orgSlug={orgSlug}
					context={context}
					onChanged={refresh}
				/>
				<AccountManagementPanel
					title="Access"
					headingId="context-access-title"
					description="Who can send runs here, and what those runs may do on the machine."
				>
					<Stack gap="lg">
						{context.sharing ? (
							<SharingPanel {...props} onChanged={refresh} />
						) : null}
						<OptInControls {...props} onChanged={refresh} />
						{context.status !== 'revoked' ? (
							<PageSection
								query={executionContextMachineAccessQuery(actorKey, {
									orgSlug,
									contextId: context.id,
								})}
								label="Machine access"
								minBlockSize={1}
								placeholder={null}
								loadWhenVisible
							>
								{(access) =>
									access ? (
										<MachineAccessPanel
											orgSlug={orgSlug}
											context={context}
											access={access}
											onChanged={refresh}
										/>
									) : null
								}
							</PageSection>
						) : null}
					</Stack>
				</AccountManagementPanel>
				<AccountManagementPanel
					title="Activity"
					headingId="context-activity-title"
				>
					<Stack gap="lg">
						<div
							ref={runHistory.observeSection}
							{...css({ '--min-block-size': '1px' })}
							data-testid="context-run-history-section"
						>
							{runHistory.shouldLoad ? (
								<RunHistory
									orgSlug={orgSlug}
									context={context}
									nameForId={nameForId}
								/>
							) : null}
						</div>
						<details
							{...css(accountDisclosureCss)}
							onToggle={(event) => {
								if (event.currentTarget.open) setAuditOpened(true)
							}}
						>
							<summary>Audit log</summary>
							{auditOpened ? (
								<AuditLog orgSlug={orgSlug} context={context} />
							) : null}
						</details>
					</Stack>
				</AccountManagementPanel>
				<DeleteControls
					orgSlug={orgSlug}
					context={context}
					onDeleted={refresh}
				/>
			</Stack>
		</AccountManagementShell>
	)
}

const factGridCss = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fit, minmax(10rem, 1fr))',
	'--align-items': 'start',
	'--gap': spacing.md,
	'--margin': 0,
} as const

function Fact(props: { label: string; testId?: string; children: ReactNode }) {
	return (
		<div
			{...css({
				'--display': 'grid',
				'--gap': spacing.xs,
				'--align-content': 'start',
				'--min-width': '0',
			})}
		>
			<dt className={smallMutedClass}>{props.label}</dt>
			<dd
				data-testid={props.testId}
				{...css({ '--margin': 0, '--overflow-wrap': 'anywhere' })}
			>
				{props.children}
			</dd>
		</div>
	)
}

function DeleteControls(props: {
	orgSlug: string
	context: ExecutionContextListItem
	onDeleted: () => void
}) {
	const { context } = props
	const router = useRouter()
	const [dialogOpen, setDialogOpen] = useState(false)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const ownedHere = context.ownerOrg.slug === props.orgSlug
	if (context.status !== 'revoked' || !context.canAddShares || !ownedHere) {
		return null
	}

	async function remove() {
		setBusy(true)
		setError(null)
		const result = (await deleteExecutionContext({
			data: { orgSlug: props.orgSlug, contextId: context.id },
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		setBusy(false)
		if (!result.ok) return setError(failureText(result))
		setDialogOpen(false)
		await router.navigate({
			to: orgResourcePath(props.orgSlug, 'execution-contexts'),
			resetScroll: false,
		})
		props.onDeleted()
	}

	return (
		<AccountManagementPanel
			title="Remove this context"
			headingId="context-delete-title"
			description={`${context.name} is revoked. Deleting it removes it from this list for good. Past runs keep its name in their history.`}
		>
			<Inline gap="sm" data-testid="context-delete">
				<Button
					type="button"
					data-testid="context-delete-open"
					variant="danger"
					size="sm"
					onClick={() => {
						setError(null)
						setDialogOpen(true)
					}}
				>
					Delete {context.name}
				</Button>
			</Inline>
			<Dialog
				open={dialogOpen}
				onClose={() => setDialogOpen(false)}
				role="alertdialog"
				size="lg"
				title={`Delete ${context.name}?`}
				data-testid="context-delete-dialog"
			>
				<p>
					This permanently deletes {context.name} and removes it from every
					chain, share and org it was in. You cannot undo this. Past runs still
					show it in their history.
				</p>
				{error ? (
					<AccountManagementMessage tone="error">
						{error}
					</AccountManagementMessage>
				) : null}
				<DialogActions>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={() => setDialogOpen(false)}
					>
						Cancel
					</Button>
					<Button
						type="button"
						data-testid="context-delete-confirm"
						variant="danger"
						size="sm"
						disabled={busy}
						onClick={() => void remove()}
					>
						{busy ? 'Deleting…' : 'Delete permanently'}
					</Button>
				</DialogActions>
			</Dialog>
		</AccountManagementPanel>
	)
}

/** Host commands (ADR 0093): shows the machine opt-in and the off switch. */
const misconfigurationText: Record<string, string> = {
	operator_left:
		'The person who runs this machine left the org, so it takes no one else’s runs.',
	login_stale:
		'The login on this machine was revoked or expired. Log the machine in again.',
	profile_inactive:
		'The agent profile this machine is logged in as is revoked or expired.',
	team_deleted: 'The team this machine is for was deleted.',
	personal_login_on_team_context:
		'This machine is for a team but is logged in with a personal account.',
	profile_not_assigned_to_team:
		'This machine is for a team, but its agent profile is not assigned to that team.',
}

function entryText(entry: { permission: string; resource: string | null }) {
	if (entry.permission === 'owner') return 'everything (an org Owner)'
	return entry.resource
		? `${entry.permission} on ${entry.resource}`
		: entry.permission
}

function ShellUse(props: { use: ExecutionContextShellUse }) {
	const { use } = props
	const times = (count: number) => `${count} command${count === 1 ? '' : 's'}`
	if (use.commands === 0) {
		return (
			<p {...css({ '--margin': 0 })} data-testid="context-shell-use">
				No run used the shell in the last 30 days.
			</p>
		)
	}
	return (
		<div data-testid="context-shell-use">
			<p {...css({ '--margin': 0 })}>
				{use.more
					? `The newest ${times(use.commands)} the shell ran in the last 30 days are counted here; older ones are not. Of these`
					: `In the last 30 days the shell ran ${times(use.commands)}`}
				{use.adHocCommands > 0
					? `, ${use.adHocCommands} of them from code that is not a saved package. A package list refuses that code.`
					: ', all from saved packages.'}
			</p>
			{use.packages.length > 0 ? (
				<>
					<p {...css({ '--margin': 0 })}>Packages to list for the shell:</p>
					<ul {...css({ '--margin': 0 })}>
						{use.packages.map((entry) => (
							<li key={entry.id}>
								{entry.name} (<code>{entry.id}</code>), {times(entry.commands)}
							</li>
						))}
					</ul>
				</>
			) : null}
			<p {...css({ '--margin': 0 })}>Programs to define as named commands:</p>
			<ul {...css({ '--margin': 0 })}>
				{use.programs.map((entry) => (
					<li key={entry.program}>
						<code>{entry.program}</code>, {times(entry.commands)}
						{entry.needShell > 0
							? ` (${entry.needShell} used pipes or other shell syntax)`
							: ''}
					</li>
				))}
			</ul>
			{use.morePrograms > 0 ? (
				<p {...css({ '--margin': 0 })}>And {use.morePrograms} more.</p>
			) : null}
		</div>
	)
}

function NoticesPanel(props: {
	orgSlug: string
	context: ExecutionContextListItem
	onChanged: () => void
}) {
	const { context } = props
	const [error, setError] = useState<string | null>(null)
	const [busy, setBusy] = useState(false)
	const elevation =
		context.elevation && !context.elevation.dismissed ? context.elevation : null
	const misconfigurations = context.misconfigurations ?? []
	const review = context.accessReview ?? []
	const openShell = context.openShell ?? null
	if (
		!elevation &&
		!openShell &&
		misconfigurations.length === 0 &&
		review.length === 0
	) {
		return null
	}

	async function dismiss(fingerprint: string) {
		setBusy(true)
		setError(null)
		const result = (await dismissExecutionContextNotice({
			data: { orgSlug: props.orgSlug, contextId: context.id, fingerprint },
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		setBusy(false)
		if (!result.ok) return setError(failureText(result))
		props.onChanged()
	}

	return (
		<section
			className={sectionClass}
			data-testid="context-notices"
			aria-label="Notices"
		>
			{misconfigurations.length > 0 ? (
				<div
					role="alert"
					data-testid="context-misconfigured"
					className={calloutClass}
				>
					<strong>This machine needs fixing</strong>
					<ul {...css({ '--margin': 0 })}>
						{misconfigurations.map((code) => (
							<li key={code}>{misconfigurationText[code] ?? code}</li>
						))}
					</ul>
				</div>
			) : null}
			{openShell ? (
				<div
					role="status"
					data-testid="context-open-shell"
					className={calloutClass}
				>
					<p {...css({ '--margin': 0 })}>
						<strong>This machine has an unrestricted shell.</strong> By default,
						a run can use it only if every saved package it loads belongs to the
						context's org. This applies to ad hoc code and includes transitive
						dependencies. Limit it on the machine (list the packages that may
						use the shell, or define named commands and turn the shell off), or
						keep it as it is.
					</p>
					{openShell.use ? <ShellUse use={openShell.use} /> : null}
					<Inline gap="sm">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={busy}
							onClick={() => void dismiss(openShell.fingerprint)}
						>
							Keep the shell as it is
						</Button>
					</Inline>
				</div>
			) : null}
			{elevation ? (
				<div
					role="status"
					data-testid="context-elevation"
					className={calloutClass}
				>
					<p {...css({ '--margin': 0 })}>
						<strong>
							{context.name} can do {elevation.entries.length} thing
							{elevation.entries.length === 1 ? '' : 's'} you can't.
						</strong>{' '}
						Your runs here use only your own access, but anyone with host access
						on this machine acts with its login.
					</p>
					<ul {...css({ '--margin': 0 })}>
						{elevation.entries.map((entry) => (
							<li key={entryText(entry)}>{entryText(entry)}</li>
						))}
					</ul>
					<Inline gap="sm">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={busy}
							onClick={() => void dismiss(elevation.fingerprint)}
						>
							Dismiss
						</Button>
					</Inline>
				</div>
			) : null}
			{review.length > 0 ? (
				<details data-testid="context-access-review" className={calloutClass}>
					<summary>
						Access review: {review.length}{' '}
						{review.length === 1 ? 'person has' : 'people have'} less access
						than this machine's login
					</summary>
					<ul {...css({ '--margin': 0 })}>
						{review.map((person, index) => (
							<li key={person.handle ?? index}>
								@{person.handle ?? 'unknown'}:{' '}
								{person.entries.map(entryText).join(', ')}
							</li>
						))}
					</ul>
				</details>
			) : null}
			{error ? <p role="alert">{error}</p> : null}
		</section>
	)
}

type DaemonAction = 'pause' | 'resume' | 'restart' | 'update' | 'logs'
type DaemonProblem = { code: string; message: string; fix: string | null }

const daemonActionBusyLabel: Record<DaemonAction, string> = {
	pause: 'Pausing…',
	resume: 'Resuming…',
	restart: 'Restarting…',
	update: 'Checking…',
	logs: 'Loading…',
}

function useDaemonControls(props: {
	orgSlug: string
	context: ExecutionContextListItem
	onChanged: () => void
}) {
	const { context } = props
	const [busy, setBusy] = useState<DaemonAction | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [notice, setNotice] = useState<string | null>(null)
	const [confirmingPause, setConfirmingPause] = useState(false)
	const [reason, setReason] = useState('')
	const [logLines, setLogLines] = useState<Array<string> | null>(null)
	const canPause = context.canPause === true
	const canResume = context.canResume === true
	const canControl = context.canControlDaemon === true
	const visible =
		context.status !== 'revoked' &&
		(canPause || canResume || canControl || Boolean(context.paused))
	const paused = context.paused ?? null
	const online = context.status === 'online'
	const canUpdate = canControl && online && context.client?.outdated === true
	const serviceManaged = Boolean(context.capabilities?.service)
	const showPauseForm = confirmingPause && visible && canPause && !paused
	const { actorKey } = useMatchedPageScope()
	const problems = useQuery({
		queryKey: [
			'execution-context-daemon-problems',
			actorKey,
			props.orgSlug,
			context.id,
			context.client?.version,
		],
		enabled: online && context.isOperator,
		queryFn: async () => {
			const result = (await runExecutionContextDaemonAction({
				data: {
					orgSlug: props.orgSlug,
					contextId: context.id,
					action: 'problems',
				},
			})) as { ok: true; problems: Array<DaemonProblem> | null } | Failure
			return result.ok ? (result.problems ?? []) : []
		},
	}).data

	async function run(action: DaemonAction) {
		setBusy(action)
		setError(null)
		setNotice(null)
		try {
			const result = (await runExecutionContextDaemonAction({
				data: {
					orgSlug: props.orgSlug,
					contextId: context.id,
					action,
					...(action === 'pause' && reason.trim()
						? { reason: reason.trim() }
						: {}),
				},
			})) as
				| { ok: true; message: string | null; lines: Array<string> | null }
				| Failure
			if (!result.ok) {
				setError(failureText(result))
				return
			}
			if (action === 'logs') {
				setLogLines(result.lines ?? [])
				return
			}
			setConfirmingPause(false)
			setReason('')
			setNotice(
				action === 'restart'
					? `${context.name} is restarting. It reconnects in a few seconds.`
					: action === 'update'
						? (result.message ?? 'Update check sent.')
						: null,
			)
			props.onChanged()
		} catch {
			setError(unexpectedErrorText)
		} finally {
			setBusy(null)
		}
	}

	const headerActions = !visible ? null : showPauseForm ? null : (
		<Inline gap="sm">
			{paused && canResume ? (
				<Button
					type="button"
					variant="primary"
					size="sm"
					disabled={busy !== null}
					onClick={() => void run('resume')}
					data-testid="context-daemon-resume"
				>
					{busy === 'resume' ? daemonActionBusyLabel.resume : 'Resume'}
				</Button>
			) : null}
			{!paused && canPause ? (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={busy !== null}
					onClick={() => setConfirmingPause(true)}
					data-testid="context-daemon-pause"
				>
					Pause
				</Button>
			) : null}
			{canControl ? (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={busy !== null || !online || !serviceManaged}
					title={
						!online
							? 'The daemon is offline'
							: !serviceManaged
								? 'Runs in a terminal: restart it there, or install it as a service'
								: undefined
					}
					onClick={() => void run('restart')}
					data-testid="context-daemon-restart"
				>
					{busy === 'restart' ? daemonActionBusyLabel.restart : 'Restart'}
				</Button>
			) : null}
			{canUpdate ? (
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={busy !== null}
					onClick={() => void run('update')}
					data-testid="context-daemon-update"
				>
					{busy === 'update' ? daemonActionBusyLabel.update : 'Update now'}
				</Button>
			) : null}
		</Inline>
	)

	const pauseForm = showPauseForm ? (
		<Inline gap="sm" align="end">
			<label
				{...css({
					'--display': 'grid',
					'--gap': spacing.xs,
					'--flex': '1 1 16rem',
				})}
			>
				<span>Reason (optional, shown on the context)</span>
				<Input
					value={reason}
					maxLength={200}
					onChange={(event) => setReason(event.target.value)}
					data-testid="context-daemon-pause-reason"
				/>
			</label>
			<Button
				type="button"
				variant="danger"
				size="sm"
				disabled={busy !== null}
				onClick={() => void run('pause')}
				data-testid="context-daemon-pause-confirm"
			>
				{busy === 'pause' ? daemonActionBusyLabel.pause : 'Pause'}
			</Button>
			<Button
				type="button"
				variant="secondary"
				size="sm"
				disabled={busy !== null}
				onClick={() => setConfirmingPause(false)}
			>
				Cancel
			</Button>
		</Inline>
	) : null

	const messages = (
		<>
			{error ? (
				<AccountManagementMessage tone="error">
					{error}
				</AccountManagementMessage>
			) : null}
			{notice ? (
				<AccountManagementMessage>{notice}</AccountManagementMessage>
			) : null}
		</>
	)

	const panel = (
		<AccountManagementPanel
			title="Daemon"
			headingId="context-daemon-title"
			description={daemonStatusLine(context)}
			actions={
				context.canReadDaemonLogs ? (
					<Button
						type="button"
						variant="secondary"
						size="sm"
						disabled={busy !== null || !online}
						title={!online ? 'The daemon is offline' : undefined}
						onClick={() => void run('logs')}
						data-testid="context-daemon-logs"
					>
						{busy === 'logs'
							? daemonActionBusyLabel.logs
							: logLines
								? 'Refresh log'
								: 'View log'}
					</Button>
				) : undefined
			}
		>
			<Stack gap="sm" data-testid="context-daemon">
				<HopRecordingControl {...props} />
				{paused ? (
					<p className={mutedClass} data-testid="context-daemon-paused">
						Paused {formatTimestamp(paused.at)}
						{paused.by ? ` by @${paused.by}` : ''}
						{paused.reason ? `: ${paused.reason}` : ''}. Chains skip{' '}
						{context.name}, queued runs fail and host commands are refused until
						it is resumed. The daemon stays connected.
						{!canResume && canPause
							? ` Only ${context.isOperator ? 'you' : `@${context.operator.handle}`} or someone with Manage on it can resume it.`
							: ''}
					</p>
				) : null}
				{pauseForm}
				{messages}
				{online && problems?.length ? (
					<Stack gap="xs" data-testid="context-daemon-problems">
						<strong>Problems on the machine</strong>
						{problems.map((problem) => (
							<AccountManagementMessage key={problem.code} tone="error">
								{problem.message}
								{problem.fix ? (
									<>
										{' '}
										Fix: <code>{problem.fix}</code>
									</>
								) : null}
							</AccountManagementMessage>
						))}
					</Stack>
				) : null}
				{logLines ? (
					<pre
						data-testid="context-daemon-log"
						{...css({
							'--margin': 0,
							'--max-height': '16rem',
							'--overflow': 'auto',
							'--padding': spacing.sm,
							'--border-radius': radius.md,
							'--border': `1px solid ${colors.border}`,
							'--background': colors.surface,
							'--font-size': typography.fontSize.xs,
							'--white-space': 'pre-wrap',
							'--word-break': 'break-word',
						})}
					>
						{logLines.length ? logLines.join('\n') : 'No log lines yet.'}
					</pre>
				) : null}
				<DaemonHints
					context={context}
					showUpdateButton={canUpdate && !showPauseForm}
				/>
			</Stack>
		</AccountManagementPanel>
	)

	return {
		headerActions,
		panel: visible || context.client?.version ? panel : null,
	}
}

function HopRecordingControl(props: {
	orgSlug: string
	context: ExecutionContextListItem
	onChanged: () => void
}) {
	const { context } = props
	const now = useNow(1000)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState(false)
	const expiry = context.hopRecording?.expiresAt
	const remaining = expiry ? Math.max(0, Date.parse(expiry) - now) : 0
	const enabled = remaining > 0
	const minutes = Math.ceil(remaining / 60_000)

	async function toggle() {
		setBusy(true)
		setError(false)
		try {
			const result = await setExecutionContextHopRecording({
				data: {
					orgSlug: props.orgSlug,
					contextId: context.id,
					enabled: !enabled,
				},
			})
			if (result.ok) props.onChanged()
			else setError(true)
		} catch {
			setError(true)
		} finally {
			setBusy(false)
		}
	}

	return (
		<Stack gap="xs" data-testid="context-hop-recording">
			<strong>Hop recording</strong>
			<p className={mutedClass} aria-live="polite">
				{enabled
					? `On · ${Math.floor(minutes / 60)}h ${minutes % 60}m left`
					: 'Off'}
			</p>
			<p className={mutedClass}>
				Save full hop timings for up to 24 hours of runs.
			</p>
			{context.isOperator && context.status !== 'revoked' ? (
				<div>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						disabled={busy}
						aria-busy={busy}
						onClick={() => void toggle()}
					>
						{enabled ? 'Turn off' : 'Turn on'}
					</Button>
				</div>
			) : null}
			{error ? (
				<AccountManagementMessage tone="error">
					Could not change hop recording.
				</AccountManagementMessage>
			) : null}
		</Stack>
	)
}

function daemonStatusLine(context: ExecutionContextListItem) {
	const online = context.status === 'online'
	const state = context.paused
		? 'Paused.'
		: context.status === 'revoked'
			? 'Revoked.'
			: !online
				? 'Offline, so chains skip it.'
				: context.capabilities?.service
					? `${daemonRunsAsLabel(context.capabilities.service, context.status)}.`
					: 'Running in a terminal session.'
	const autoUpdate =
		context.capabilities?.autoUpdate === 'on'
			? ' Auto-update is on.'
			: context.capabilities?.autoUpdate === 'off'
				? ' Auto-update is off.'
				: ''
	const version = context.client?.version
		? ` ${context.client.name} ${context.client.version}.`
		: ''
	return `${state}${autoUpdate}${version}`
}

function DaemonHints(props: {
	context: ExecutionContextListItem
	showUpdateButton: boolean
}) {
	const { context } = props
	if (!context.isOperator || context.status === 'revoked') return null
	const autoUpdate = context.capabilities?.autoUpdate
	return (
		<details {...css(accountDisclosureCss)} data-testid="context-daemon-hints">
			<summary>Install, auto-update, and CLI hints</summary>
			<Stack gap="sm">
				{context.status === 'offline' ? (
					<p className={smallMutedClass}>
						Start it on the machine with <code>kody daemon start</code>.
					</p>
				) : null}
				{!context.capabilities?.service ? (
					<p className={smallMutedClass} data-testid="context-daemon-service">
						{context.status === 'offline' ? (
							<>
								Run <code>kody daemon install --context {context.id}</code> to
								keep it running.
							</>
						) : (
							<>
								To keep it running after the terminal closes, wait for in-flight
								runs to finish, stop the daemon (Ctrl+C), then run{' '}
								<code>kody daemon install --context {context.id}</code>.
							</>
						)}
					</p>
				) : null}
				<p className={smallMutedClass} data-testid="context-daemon-auto-update">
					{autoUpdate === 'on' ? (
						<>
							Auto-update moves onto new CLI versions after runs finish. Turn it
							off on the machine with <code>kody daemon auto-update off</code>.
						</>
					) : autoUpdate === 'off' ? (
						<>
							Turn auto-update on with <code>kody daemon auto-update on</code>.
						</>
					) : (
						<>
							This daemon predates auto-update. Restart it once (or run{' '}
							<code>kody update</code>) and it stays current.
						</>
					)}
					{context.client?.outdated && context.client.latestVersion ? (
						<>
							{' '}
							To get {context.client.latestVersion} now, run{' '}
							<code>kody update</code> on the machine
							{props.showUpdateButton ? ', or use Update now above.' : '.'}
						</>
					) : null}
				</p>
				{context.canReadDaemonLogs ? (
					<p className={smallMutedClass}>
						Only you see the log. Or run{' '}
						<code>kody daemon logs --context {context.name}</code>.
					</p>
				) : null}
			</Stack>
		</details>
	)
}

function CommandsPanel(props: {
	orgSlug: string
	context: ExecutionContextListItem
	onChanged: () => void
}) {
	const { context } = props
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [confirming, setConfirming] = useState(false)
	if (context.status === 'revoked') return null
	const on = context.grantSummary.commands === true
	const canTurnOff =
		context.isOperator || context.myPermissions.includes('write')
	const canRun = context.myPermissions.includes('command')

	async function turnOff() {
		setBusy(true)
		setError(null)
		try {
			const result = (await turnOffExecutionContextCommands({
				data: { orgSlug: props.orgSlug, contextId: context.id },
			})) as { ok: true } | Failure
			if (!result.ok) {
				setError(failureText(result))
				return
			}
			setConfirming(false)
			props.onChanged()
		} catch {
			setError(unexpectedErrorText)
		} finally {
			setBusy(false)
		}
	}

	return (
		<AccountManagementPanel
			title="Host commands"
			headingId="context-commands-title"
			actions={
				<Inline gap="sm" align="center">
					<Badge
						tone={on ? 'accent' : 'neutral'}
						data-testid="context-commands-state"
					>
						{on ? 'On' : 'Off'}
					</Badge>
					{on && canTurnOff && !confirming ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => setConfirming(true)}
							data-testid="context-commands-off"
						>
							Turn off
						</Button>
					) : null}
				</Inline>
			}
		>
			<Stack gap="sm" data-testid="context-commands">
				{on ? (
					<p className={smallMutedClass}>
						Runs with the command grant can run any shell command as{' '}
						{context.isOperator ? 'your' : `@${context.operator.handle}'s`}{' '}
						account on this machine, with no approval per command. Every command
						is recorded in Activity.{' '}
						{canRun
							? 'You have the command grant here.'
							: 'You do not have the command grant here.'}
					</p>
				) : (
					<p className={smallMutedClass}>
						Runs here cannot run shell commands.
						{context.isOperator ? (
							<>
								{' '}
								Only the machine can turn them on: run{' '}
								<code>
									kody context commands on --context {context.name}
								</code>{' '}
								there, or choose Machine, then Allow commands in the Kody
								desktop app.
							</>
						) : null}
					</p>
				)}
				{error ? (
					<AccountManagementMessage tone="error">
						{error}
					</AccountManagementMessage>
				) : null}
				{on && canTurnOff && confirming ? (
					<Inline gap="sm" align="center">
						<span>
							Turn off commands? Background commands stop right away. Turning
							them back on needs the machine.
						</span>
						<Button
							type="button"
							variant="danger"
							size="sm"
							disabled={busy}
							onClick={() => void turnOff()}
							data-testid="context-commands-off-confirm"
						>
							{busy ? 'Turning off…' : 'Turn off'}
						</Button>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={busy}
							onClick={() => setConfirming(false)}
						>
							Cancel
						</Button>
					</Inline>
				) : null}
			</Stack>
		</AccountManagementPanel>
	)
}

function OptInControls(props: {
	orgSlug: string
	context: ExecutionContextListItem
	chain: ExecutionChain
	onChanged: () => void
}) {
	const { context } = props
	const [dialogOpen, setDialogOpen] = useState(false)
	const [addToChain, setAddToChain] = useState(false)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [confirmLeave, setConfirmLeave] = useState(false)
	const [leftLocally, setLeftLocally] = useState(false)
	const undoable = useUndoableAction()
	const full = chainIsFull(props.chain.entries)
	const inChain = chainPosition(props.chain.entries, context.id) !== null
	if (context.isOperator) return null
	const copy = optInCopy({
		name: context.name,
		operator: context.operator.handle,
		grant: context.grantSummary,
	})

	async function optIn() {
		setBusy(true)
		setError(null)
		try {
			// Opting back in during the undo window cancels the pending leave.
			await undoable.undo()
			await optInAndChain()
		} catch {
			setError(unexpectedErrorText)
		} finally {
			setBusy(false)
		}
	}

	async function optInAndChain() {
		const result = (await optIntoExecutionContext({
			data: { orgSlug: props.orgSlug, contextId: context.id },
		})) as { ok: true } | Failure
		if (!result.ok) {
			setError(failureText(result))
			return
		}
		setLeftLocally(false)
		if (addToChain && !full) {
			const chained = (await setExecutionChain({
				data: {
					orgSlug: props.orgSlug,
					entries: insertBeforeCloud(
						chainEntryInputs(props.chain.entries),
						context.id,
					),
					strict: !chainHasCloud(props.chain.entries),
					ifMatch: props.chain.updatedAt ?? null,
				},
			})) as { ok: true } | Failure
			if (!chained.ok) {
				props.onChanged()
				setError(
					`You opted in, but ${context.name} was not added to your chain. ${failureText(chained)}`,
				)
				return
			}
		}
		setDialogOpen(false)
		props.onChanged()
	}

	function optOut() {
		setConfirmLeave(false)
		setLeftLocally(true)
		void undoable.start({
			message: `You left ${context.name}.`,
			onCommit: async () => {
				const result = (await optOutOfExecutionContext({
					data: { orgSlug: props.orgSlug, contextId: context.id },
				}).catch(() => unexpectedFailure)) as { ok: true } | Failure
				if (!result.ok) {
					setLeftLocally(false)
					setError(failureText(result))
					return
				}
				props.onChanged()
			},
			onUndo: () => setLeftLocally(false),
		})
	}

	const control = contextOptInControl(context, {
		leftLocally,
		undoPending: !!undoable.pending,
	})
	if (control.leftLocally !== leftLocally) setLeftLocally(control.leftLocally)
	return (
		<section className={sectionClass} aria-label="Your access">
			{error ? (
				<AccountManagementMessage tone="error">
					{error}
				</AccountManagementMessage>
			) : null}
			{control.kind === 'opted-in' ? (
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
						'--align-items': 'center',
					})}
				>
					<span>You are opted in.</span>
					{confirmLeave ? (
						<>
							<span className={mutedClass}>
								{inChain
									? 'This also removes it from your chain.'
									: 'Your runs stop using it.'}
							</span>
							<Button type="button" variant="danger" size="sm" onClick={optOut}>
								Confirm leave
							</Button>
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={() => setConfirmLeave(false)}
							>
								Cancel
							</Button>
						</>
					) : (
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={() => (inChain ? setConfirmLeave(true) : optOut())}
						>
							Leave
						</Button>
					)}
				</div>
			) : control.kind === 'leaving' ? (
				<p className={mutedClass} role="status">
					Leaving {context.name}…
				</p>
			) : control.kind === 'opt-in' ? (
				<div>
					<Button
						type="button"
						data-testid="context-opt-in"
						variant="primary"
						size="sm"
						onClick={() => {
							setAddToChain(false)
							setError(null)
							setDialogOpen(true)
						}}
					>
						Opt in
					</Button>
				</div>
			) : null}
			<Dialog
				open={dialogOpen}
				onClose={() => setDialogOpen(false)}
				size="lg"
				title={copy.title}
				data-testid="opt-in-dialog"
			>
				<ContextOptInForm
					copy={copy}
					chainFull={full}
					addToChain={addToChain}
					onAddToChainChange={setAddToChain}
					busy={busy}
					error={error}
					onCancel={() => setDialogOpen(false)}
					onConfirm={() => void optIn()}
				/>
			</Dialog>
			{undoable.pending ? (
				<UndoToast
					message={undoable.pending.message}
					undoLabel={undoable.pending.undoLabel}
					onUndo={() => void undoable.undo()}
				/>
			) : null}
		</section>
	)
}

const rosterPreviewCount = 12

function AccessRosterPanel(props: {
	roster: NonNullable<
		NonNullable<ExecutionContextListItem['sharing']>['accessRoster']
	>
}) {
	const { roster } = props
	const [showAllNoAccess, setShowAllNoAccess] = useState(false)
	return (
		<div
			data-testid="context-access-roster"
			{...css({ '--display': 'grid', '--gap': spacing.xs })}
		>
			<p {...css({ '--margin': 0, '--font-weight': 600 })}>
				Who has access in @{roster.orgSlug}
			</p>
			<ul
				{...css({
					'--margin': 0,
					'--padding-left': spacing.md,
					'--display': 'grid',
					'--gap': spacing.xs,
				})}
			>
				<li>
					Machine operator @{roster.operator.handle}:{' '}
					{accessBitsLabel(roster.operator)}
				</li>
				{roster.people.map((person) => (
					<li key={`person:${person.handle}:${person.source}`}>
						@{person.handle}
						{person.outside ? ' (outside collaborator)' : ''}
						{person.source === 'all_members'
							? ` (everyone in @${roster.orgSlug})`
							: ''}
						: {accessBitsLabel(person)}
					</li>
				))}
				{roster.teams.map((team) => (
					<li key={`team:${team.grantId}`}>
						Team {team.name ?? team.slug}: {accessBitsLabel(team)}
					</li>
				))}
			</ul>
			{roster.noAccess.length > 0 ? (
				<>
					<p {...css({ '--margin': 0, '--font-weight': 600 })}>
						Members without access in @{roster.orgSlug}
					</p>
					<ul
						{...css({
							'--margin': 0,
							'--padding-left': spacing.md,
							'--display': 'grid',
							'--gap': spacing.xs,
						})}
					>
						{(showAllNoAccess
							? roster.noAccess
							: roster.noAccess.slice(0, rosterPreviewCount)
						).map((member) => (
							<li key={member.handle}>@{member.handle}</li>
						))}
					</ul>
					{!showAllNoAccess && roster.noAccess.length > rosterPreviewCount ? (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							{...css({ '--justify-self': 'start' })}
							onClick={() => setShowAllNoAccess(true)}
						>
							Show all ({roster.noAccess.length})
						</Button>
					) : null}
				</>
			) : (
				<p className={mutedClass}>
					Every listed member of @{roster.orgSlug} has access, or this org has
					no other members.
				</p>
			)}
		</div>
	)
}

function SharingPanel(props: {
	orgSlug: string
	context: ExecutionContextListItem
	onChanged: () => void
}) {
	const { context } = props
	const sharing = context.sharing!
	const copy = shareCopy({
		name: context.name,
		operator: context.operator.handle,
		viewerIsOperator: context.isOperator,
		grant: context.grantSummary,
	})
	const canAdd = context.canAddShares ?? context.isOperator
	const [kind, setKind] = useState<'user' | 'team' | 'org'>('user')
	const [value, setValue] = useState('')
	const [preset, setPreset] = useState<ExecutionContextPreset>('use')
	const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [busy, setBusy] = useState(false)
	const [excessWarning, setExcessWarning] = useState<string | null>(null)

	async function share() {
		setBusy(true)
		setError(null)
		const subjectKey = `${kind}:${value}`
		if (excessWarning !== subjectKey) {
			const preview = (await previewExecutionContextShare({
				data: {
					orgSlug: props.orgSlug,
					contextId: context.id,
					subject:
						kind === 'user'
							? { kind, username: value }
							: kind === 'team'
								? { kind, slug: value }
								: { kind },
				},
			}).catch(() => unexpectedFailure)) as
				| { ok: true; excessCount: number; people: number }
				| Failure
			if (!preview.ok) {
				setBusy(false)
				return setError(failureText(preview))
			}
			if (preview.excessCount > 0) {
				setBusy(false)
				setExcessWarning(subjectKey)
				return
			}
		}
		setExcessWarning(null)
		const result = (await shareExecutionContext({
			data: {
				orgSlug: props.orgSlug,
				contextId: context.id,
				subject:
					kind === 'user'
						? { kind, username: value }
						: kind === 'team'
							? { kind, slug: value }
							: { kind },
				preset,
			},
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		setBusy(false)
		if (!result.ok) return setError(failureText(result))
		setValue('')
		props.onChanged()
	}

	async function stopSharingWithEveryone() {
		setConfirmRemove(null)
		const result = (await shareExecutionContext({
			data: {
				orgSlug: props.orgSlug,
				contextId: context.id,
				subject: { kind: 'org', enabled: false },
				preset: 'use',
			},
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		if (!result.ok) return setError(failureText(result))
		props.onChanged()
	}

	async function remove(grantId: string) {
		setConfirmRemove(null)
		const result = (await removeExecutionContextShare({
			data: { orgSlug: props.orgSlug, contextId: context.id, grantId },
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		if (!result.ok) return setError(failureText(result))
		props.onChanged()
	}

	return (
		<section
			className={sectionClass}
			aria-labelledby="context-sharing-title"
			data-testid="context-sharing"
		>
			<h3 id="context-sharing-title" className={subheadingClass}>
				Who can use it
			</h3>
			<p className={smallMutedClass}>
				{sharingSummary(sharing, props.orgSlug)}
			</p>
			{sharing.accessRoster ? (
				<AccessRosterPanel roster={sharing.accessRoster} />
			) : null}
			{error ? (
				<AccountManagementMessage tone="error">
					{error}
				</AccountManagementMessage>
			) : null}
			{sharing.allMembers ? (
				<p {...css({ '--margin': 0 })}>
					Everyone in @{props.orgSlug}, {presetLabels.use}{' '}
					{!canAdd ? null : confirmRemove === allMembersKey ? (
						<>
							<span className={mutedClass}>
								{stopSharingConfirm(`everyone in @${props.orgSlug}`)}
							</span>{' '}
							<Button
								type="button"
								variant="danger"
								size="sm"
								onClick={() => void stopSharingWithEveryone()}
							>
								Stop sharing
							</Button>{' '}
							<Button
								type="button"
								variant="secondary"
								size="sm"
								onClick={() => setConfirmRemove(null)}
							>
								Cancel
							</Button>
						</>
					) : (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => setConfirmRemove(allMembersKey)}
						>
							Remove
						</Button>
					)}
				</p>
			) : null}
			{sharing.grants.length > 0 ? (
				<ul
					{...css({
						'--margin': 0,
						'--padding-left': spacing.md,
						'--display': 'grid',
						'--gap': spacing.xs,
					})}
				>
					{sharing.grants.map((grant) => (
						<li key={grant.grantId}>
							{subjectLabel(grant)}, {presetLabels[grant.preset]}
							{grant.commands ? ' (host commands off: operator only)' : ''}{' '}
							{confirmRemove === grant.grantId ? (
								<>
									<span className={mutedClass}>
										{stopSharingConfirm(subjectLabel(grant))}
									</span>{' '}
									<Button
										type="button"
										variant="danger"
										size="sm"
										onClick={() => void remove(grant.grantId)}
									>
										Stop sharing
									</Button>{' '}
									<Button
										type="button"
										variant="secondary"
										size="sm"
										onClick={() => setConfirmRemove(null)}
									>
										Cancel
									</Button>
								</>
							) : (
								<Button
									type="button"
									variant="ghost"
									size="xs"
									onClick={() => setConfirmRemove(grant.grantId)}
								>
									Remove
								</Button>
							)}
						</li>
					))}
				</ul>
			) : null}
			{canAdd ? (
				<details
					{...css(accountDisclosureCss)}
					data-testid="context-share-form"
				>
					<summary>Share {context.name}</summary>
					<form
						{...css({ '--display': 'grid', '--gap': spacing.sm })}
						onSubmit={(event) => {
							event.preventDefault()
							void share()
						}}
					>
						{copy.paragraphs.map((paragraph) => (
							<p key={paragraph} {...css({ '--margin': 0 })}>
								{paragraph}
							</p>
						))}
						{copy.lan ? <p {...css({ '--margin': 0 })}>{copy.lan}</p> : null}
						{sharing.grants.length === 0 ? (
							<p className={mutedClass}>{copy.firstShareRuntimeNote}</p>
						) : null}
						<p className={mutedClass}>{copy.noInviteLinksNote}</p>
						<div
							{...css({
								'--display': 'flex',
								'--flex-wrap': 'wrap',
								'--gap': spacing.sm,
								'--align-items': 'end',
							})}
						>
							<label {...css({ '--display': 'grid', '--gap': '2px' })}>
								Share with
								<Select
									value={kind}
									{...css(target, selectCss)}
									onChange={(event) =>
										setKind(event.target.value as typeof kind)
									}
								>
									<option value="user">A person</option>
									<option value="team">A team</option>
									<option value="org">Everyone in @{props.orgSlug}</option>
								</Select>
							</label>
							{kind === 'org' ? null : (
								<label {...css({ '--display': 'grid', '--gap': '2px' })}>
									{kind === 'user' ? 'Username' : 'Team slug'}
									<Input
										value={value}
										required
										{...css(target)}
										onChange={(event) => setValue(event.target.value)}
									/>
								</label>
							)}
							<label {...css({ '--display': 'grid', '--gap': '2px' })}>
								Access
								<Select
									value={preset}
									{...css(target, selectCss)}
									onChange={(event) =>
										setPreset(event.target.value as ExecutionContextPreset)
									}
								>
									{(['use', 'contribute', 'manage'] as const).map((item) => (
										<option key={item} value={item}>
											{presetLabels[item]}
										</option>
									))}
								</Select>
							</label>
							<Button type="submit" variant="primary" size="sm" disabled={busy}>
								{excessWarning === `${kind}:${value}`
									? 'Share anyway'
									: 'Share'}
							</Button>
						</div>
						{excessWarning === `${kind}:${value}` ? (
							<p
								role="alert"
								data-testid="context-share-excess-warning"
								{...css({ '--margin': 0 })}
							>
								{context.name} is logged in as an account that can do things{' '}
								{kind === 'team' ? 'some members of this team' : 'this person'}{' '}
								can't do with their own access. Their runs still use only their
								own access, but anyone with host access on the machine acts with
								its login. See the{' '}
								<a href="/docs/execution-contexts#shared-box-best-practices">
									shared-box best practices
								</a>
								.
							</p>
						) : null}
					</form>
				</details>
			) : (
				<p className={mutedClass}>{copy.ownerWithoutManageNote}</p>
			)}
		</section>
	)
}

type MachineAccessSubjectKind = 'user' | 'team' | 'org' | 'profile'

const machineAccessKinds = ['shell', 'command', 'lan', 'fs'] as const

function formatNameList(names: Array<string>, max = 5) {
	if (names.length <= max) return names.join(', ')
	return `${names.slice(0, max).join(', ')} and ${names.length - max} more`
}

function MachineAccessPanel(props: {
	orgSlug: string
	context: ExecutionContextListItem
	access: ExecutionContextMachineAccess
	onChanged: () => void
}) {
	const { context, access } = props
	const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	// Someone the machine is only shared with sees what their profiles hold.
	if (!access.canGrant && access.capabilities.length === 0) return null

	async function remove(grantId: string) {
		setConfirmRemove(null)
		setError(null)
		const result = (await revokeExecutionContextMachineAccess({
			data: { orgSlug: props.orgSlug, contextId: context.id, grantId },
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		if (!result.ok) return setError(failureText(result))
		props.onChanged()
	}

	return (
		<section
			className={sectionClass}
			aria-labelledby="context-machine-access-title"
			data-testid="context-machine-access"
		>
			<h3 id="context-machine-access-title" className={subheadingClass}>
				What runs may do on the machine
			</h3>
			<p className={mutedClass}>
				{access.canGrant
					? `What ${context.name} lets a run do on the machine itself. The machine defines each entry; you choose who else can use it. Your own runs can use all of them.`
					: `What your profiles can use on ${context.name}.`}
			</p>
			{error ? (
				<AccountManagementMessage tone="error">
					{error}
				</AccountManagementMessage>
			) : null}
			{access.capabilities.length === 0 ? (
				<p className={mutedClass} data-testid="context-machine-access-empty">
					This machine defines no named commands or local network destinations
					yet. Add one on the machine with{' '}
					<code>kody context capability add</code>.
				</p>
			) : null}
			{machineAccessKinds.map((kind) => {
				const entries = access.capabilities.filter(
					(entry) => entry.kind === kind,
				)
				if (entries.length === 0) return null
				return (
					<div
						key={kind}
						{...css({ '--display': 'grid', '--gap': spacing.sm })}
					>
						<h4
							{...css({ '--margin': 0, '--font-size': typography.fontSize.sm })}
						>
							{machineAccessKindLabels[kind]}
						</h4>
						{kind === 'shell' ? (
							<p className={mutedClass}>
								Any command, as the machine's user. It is for the operator's
								runs only and is never shared.
							</p>
						) : null}
						{kind === 'fs' ? (
							<p className={mutedClass}>
								Host folders are for the operator's runs only and are never
								shared.
							</p>
						) : null}
						<ul
							{...css({
								'--margin': 0,
								'--padding': 0,
								'--list-style': 'none',
								'--display': 'grid',
								'--gap': spacing.sm,
							})}
						>
							{entries.map((entry) => (
								<li
									key={entry.id}
									data-testid="context-machine-access-entry"
									{...css({
										'--border': `1px solid ${colors.border}`,
										'--border-radius': radius.lg,
										'--padding': spacing.md,
										'--display': 'grid',
										'--gap': spacing.xs,
									})}
								>
									<strong>
										{entry.kind === 'lan' && entry.name === '*'
											? 'The whole local network'
											: entry.name}
									</strong>
									{entry.description ? (
										<span className={mutedClass}>{entry.description}</span>
									) : null}
									{entry.allowedPackages?.length ? (
										<span
											className={mutedClass}
											title={entry.allowedPackages
												.map((item) => item.name)
												.join(', ')}
										>
											Only these packages may use it:{' '}
											{formatNameList(
												entry.allowedPackages.map((item) => item.name),
											)}
										</span>
									) : null}
									{!entry.shareable ? null : entry.grants.length === 0 ? (
										<span className={mutedClass}>Only the operator</span>
									) : (
										<ul
											{...css({
												'--margin': 0,
												'--padding-left': spacing.md,
												'--display': 'grid',
												'--gap': spacing.xs,
											})}
										>
											{entry.grants.map((grant) => {
												const label = machineAccessSubjectLabel(
													grant.subject,
													props.orgSlug,
												)
												return (
													<li key={grant.grantId}>
														{label}{' '}
														{confirmRemove === grant.grantId ? (
															<>
																<span className={mutedClass}>
																	{label} stops being able to use {entry.name}{' '}
																	on the next call.
																</span>{' '}
																<Button
																	type="button"
																	variant="danger"
																	size="sm"
																	onClick={() => void remove(grant.grantId)}
																>
																	Take back
																</Button>{' '}
																<Button
																	type="button"
																	variant="secondary"
																	size="sm"
																	onClick={() => setConfirmRemove(null)}
																>
																	Cancel
																</Button>
															</>
														) : (
															<Button
																type="button"
																variant="secondary"
																size="sm"
																aria-label={`Remove ${label} from ${entry.name}`}
																onClick={() => setConfirmRemove(grant.grantId)}
															>
																Remove
															</Button>
														)}
													</li>
												)
											})}
										</ul>
									)}
									{entry.shareable ? (
										<MachineAccessGrantForm
											orgSlug={props.orgSlug}
											context={context}
											access={access}
											entry={entry}
											onChanged={props.onChanged}
										/>
									) : null}
								</li>
							))}
						</ul>
					</div>
				)
			})}
		</section>
	)
}

function MachineAccessGrantForm(props: {
	orgSlug: string
	context: ExecutionContextListItem
	access: ExecutionContextMachineAccess
	entry: ExecutionContextMachineAccessEntry
	onChanged: () => void
}) {
	const { context, entry, access } = props
	const kinds: Array<MachineAccessSubjectKind> = [
		...(access.canGrant ? (['user', 'team', 'org'] as const) : []),
		...(access.profiles.length > 0 ? (['profile'] as const) : []),
	]
	const [kind, setKind] = useState<MachineAccessSubjectKind>(
		kinds[0] ?? 'profile',
	)
	const [value, setValue] = useState('')
	const [profileId, setProfileId] = useState(access.profiles[0]?.id ?? '')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	if (kinds.length === 0 || (entry.kind !== 'command' && entry.kind !== 'lan'))
		return null
	const capability = { kind: entry.kind, name: entry.name }

	async function grant() {
		setBusy(true)
		setError(null)
		const result = (await grantExecutionContextMachineAccess({
			data: {
				orgSlug: props.orgSlug,
				contextId: context.id,
				capability,
				subject:
					kind === 'user'
						? { kind, username: value }
						: kind === 'team'
							? { kind, slug: value }
							: kind === 'profile'
								? { kind, profileId }
								: { kind },
			},
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		setBusy(false)
		if (!result.ok) return setError(failureText(result))
		setValue('')
		props.onChanged()
	}

	return (
		<form
			{...css({ '--display': 'grid', '--gap': spacing.xs })}
			onSubmit={(event) => {
				event.preventDefault()
				void grant()
			}}
		>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.sm,
					'--align-items': 'end',
				})}
			>
				<label {...css({ '--display': 'grid', '--gap': '2px' })}>
					Let {entry.name} be used by
					<Select
						value={kind}
						{...css(target, selectCss)}
						onChange={(event) =>
							setKind(event.target.value as MachineAccessSubjectKind)
						}
					>
						{kinds.map((item) => (
							<option key={item} value={item}>
								{item === 'user'
									? 'A person'
									: item === 'team'
										? 'A team'
										: item === 'org'
											? `Everyone in @${props.orgSlug}`
											: 'One of my profiles'}
							</option>
						))}
					</Select>
				</label>
				{kind === 'org' ? null : kind === 'profile' ? (
					<label {...css({ '--display': 'grid', '--gap': '2px' })}>
						Profile
						<Select
							value={profileId}
							{...css(target, selectCss)}
							onChange={(event) => setProfileId(event.target.value)}
						>
							{access.profiles.map((profile) => (
								<option key={profile.id} value={profile.id}>
									{profile.name}
								</option>
							))}
						</Select>
					</label>
				) : (
					<label {...css({ '--display': 'grid', '--gap': '2px' })}>
						{kind === 'user' ? 'Username' : 'Team slug'}
						<Input
							value={value}
							required
							{...css(target)}
							onChange={(event) => setValue(event.target.value)}
						/>
					</label>
				)}
				<Button type="submit" variant="secondary" size="sm" disabled={busy}>
					Give access
				</Button>
			</div>
			{kind === 'profile' ? (
				<p className={mutedClass}>
					A profile can use it only when you can, and its parent profiles need
					it first.
				</p>
			) : kind === 'org' ? null : (
				<p className={mutedClass}>
					They also need {context.name} itself shared with them under Sharing.
				</p>
			)}
			{error ? (
				<AccountManagementMessage tone="error">
					{error}
				</AccountManagementMessage>
			) : null}
		</form>
	)
}

function RunHistory(props: {
	orgSlug: string
	context: ExecutionContextListItem
	nameForId: (id: string) => string | undefined
}) {
	const { actorKey } = useMatchedPageScope()
	const [cursors, setCursors] = useState<Array<string | undefined>>([undefined])
	const [requester, setRequester] = useState('')
	const [requesterDraft, setRequesterDraft] = useState('')
	function applyRequester() {
		const next = requesterDraft.trim()
		if (next === requester) return
		setRequester(next)
		setCursors([undefined])
	}
	const [outcome, setOutcome] = useState('')
	const pages = useQuery({
		queryKey: [
			'execution-context-runs',
			actorKey,
			props.orgSlug,
			props.context.id,
			requester,
			outcome,
			cursors,
		],
		queryFn: async () => {
			const results = await Promise.all(
				cursors.map((cursor) =>
					loadExecutionContextRuns({
						data: {
							orgSlug: props.orgSlug,
							contextId: props.context.id,
							...(cursor ? { cursor } : {}),
							...(requester ? { requester } : {}),
							...(outcome ? { outcome } : {}),
						},
					}),
				),
			)
			return results as Array<
				{ ok: true; page: ExecutionContextRunPage } | Failure
			>
		},
	})
	const ok = (pages.data ?? []).flatMap((result) =>
		result.ok ? [result.page] : [],
	)
	const failed = (pages.data ?? []).find((result) => !result.ok) as
		| Failure
		| undefined
	const runs = ok.flatMap((page) => page.runs)
	const last = ok.at(-1)
	const manager = ok[0]?.scope === 'all'
	const [confirmCancel, setConfirmCancel] = useState<string | null>(null)
	const [cancelling, setCancelling] = useState<string | null>(null)
	const [cancelError, setCancelError] = useState<string | null>(null)
	async function cancelRun(runId: string) {
		setConfirmCancel(null)
		setCancelling(runId)
		setCancelError(null)
		const result = (await cancelExecutionContextRun({
			data: { orgSlug: props.orgSlug, contextId: props.context.id, runId },
		}).catch(() => unexpectedFailure)) as { ok: true } | Failure
		setCancelling(null)
		if (!result.ok) setCancelError(failureText(result))
		await pages.refetch()
	}
	return (
		<section
			className={sectionClass}
			aria-labelledby="context-runs-title"
			data-testid="context-runs"
		>
			<h3 id="context-runs-title" className={subheadingClass}>
				Runs
			</h3>
			{manager ? (
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
					})}
				>
					<label {...css({ '--display': 'grid', '--gap': '2px' })}>
						Requester
						<Input
							value={requesterDraft}
							placeholder="username"
							{...css(target)}
							onChange={(event) => setRequesterDraft(event.target.value)}
							onBlur={applyRequester}
							onKeyDown={(event) => {
								if (event.key === 'Enter') applyRequester()
							}}
						/>
					</label>
					<label {...css({ '--display': 'grid', '--gap': '2px' })}>
						Outcome
						<Select
							value={outcome}
							{...css(target, selectCss)}
							onChange={(event) => {
								setOutcome(event.target.value)
								setCursors([undefined])
							}}
						>
							<option value="">Any</option>
							{Object.entries(runOutcomeLabels).map(([key, label]) => (
								<option key={key} value={key}>
									{label}
								</option>
							))}
						</Select>
					</label>
				</div>
			) : ok.length > 0 ? (
				<p className={mutedClass}>You see your own runs on this context.</p>
			) : null}
			{failed?.error === 'not_granted' ? (
				<p className={mutedClass}>{failureText(failed)}</p>
			) : failed ? (
				<AccountManagementMessage tone="error">
					{failureText(failed)}
				</AccountManagementMessage>
			) : null}
			{cancelError ? (
				<AccountManagementMessage tone="error">
					{cancelError}
				</AccountManagementMessage>
			) : null}
			{pages.isPending ? (
				<LoadingIndicator label="Loading runs…" />
			) : runs.length === 0 && !failed ? (
				<p className={mutedClass}>No runs yet.</p>
			) : runs.length > 0 ? (
				<div {...css({ '--overflow-x': 'auto' })}>
					<Table>
						<thead>
							<tr>
								<th scope="col">When</th>
								<th scope="col">Requester</th>
								<th scope="col">Duration</th>
								<th scope="col">Outcome</th>
								<th scope="col">Fallback</th>
							</tr>
						</thead>
						<tbody>
							{runs.map((run) => (
								<tr key={`${run.runId}:${run.dispatchedAt}`}>
									<td>{formatTimestamp(run.dispatchedAt)}</td>
									<td>@{run.requester.handle}</td>
									<td>{durationLabel(run.durationMs)}</td>
									<td>
										{run.outcome ? (
											runOutcomeLabels[run.outcome]
										) : (
											<span
												{...css({
													'--display': 'flex',
													'--flex-wrap': 'wrap',
													'--align-items': 'center',
													'--gap': spacing.sm,
												})}
											>
												In progress
												<RunCancelControl
													runId={run.runId}
													cancelling={cancelling === run.runId}
													confirming={confirmCancel === run.runId}
													onAsk={() => setConfirmCancel(run.runId)}
													onConfirm={() => void cancelRun(run.runId)}
													onKeep={() => setConfirmCancel(null)}
												/>
											</span>
										)}
									</td>
									<td>
										{runFallbackLabel({
											run,
											contextId: props.context.id,
											nameForId: props.nameForId,
										})}
									</td>
								</tr>
							))}
						</tbody>
					</Table>
				</div>
			) : null}
			{last?.nextCursor ? (
				<div>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={() =>
							setCursors([...cursors, last.nextCursor ?? undefined])
						}
					>
						Load more
					</Button>
				</div>
			) : null}
		</section>
	)
}

/** Cancel for an in-progress run, with a confirm step before it stops. */
function RunCancelControl(props: {
	runId: string
	cancelling: boolean
	confirming: boolean
	onAsk: () => void
	onConfirm: () => void
	onKeep: () => void
}) {
	if (props.cancelling) return <span className={mutedClass}>Cancelling…</span>
	if (props.confirming) {
		return (
			<>
				<Button
					type="button"
					variant="secondary"
					size="sm"
					onClick={props.onConfirm}
				>
					Stop run
				</Button>
				<Button
					type="button"
					variant="secondary"
					size="sm"
					onClick={props.onKeep}
				>
					Keep running
				</Button>
			</>
		)
	}
	return (
		<Button
			type="button"
			variant="secondary"
			size="sm"
			aria-label={`Cancel run ${props.runId}`}
			onClick={props.onAsk}
		>
			Cancel
		</Button>
	)
}

function AuditLog(props: {
	orgSlug: string
	context: ExecutionContextListItem
}) {
	const { actorKey } = useMatchedPageScope()
	const [cursors, setCursors] = useState<Array<string | undefined>>([undefined])
	const pages = useQuery({
		queryKey: [
			'execution-context-audit',
			actorKey,
			props.orgSlug,
			props.context.id,
			cursors,
		],
		queryFn: async () =>
			(await Promise.all(
				cursors.map((cursor) =>
					loadExecutionContextAudit({
						data: {
							orgSlug: props.orgSlug,
							contextId: props.context.id,
							...(cursor ? { cursor } : {}),
						},
					}),
				),
			)) as Array<{ ok: true; page: ExecutionContextAuditPage } | Failure>,
	})
	const ok = (pages.data ?? []).flatMap((result) =>
		result.ok ? [result.page] : [],
	)
	const failed = (pages.data ?? []).find((result) => !result.ok) as
		| Failure
		| undefined
	const events = ok.flatMap((page) => page.events)
	const last = ok.at(-1)
	return (
		<section
			className={sectionClass}
			aria-labelledby="context-audit-title"
			data-testid="context-audit"
		>
			<h3 id="context-audit-title" className={subheadingClass}>
				Audit log
			</h3>
			{failed?.error === 'not_granted' ? (
				<p className={mutedClass}>{failureText(failed)}</p>
			) : failed ? (
				<AccountManagementMessage tone="error">
					{failureText(failed)}
				</AccountManagementMessage>
			) : null}
			{pages.isPending ? (
				<LoadingIndicator label="Loading audit log…" />
			) : events.length === 0 && !failed ? (
				<p className={mutedClass}>No audit events yet.</p>
			) : (
				<ul
					{...css({
						'--margin': 0,
						'--padding-left': spacing.md,
						'--display': 'grid',
						'--gap': spacing.xs,
					})}
				>
					{events.map((event) => (
						<li key={event.id}>
							{auditEventLabel(event.action)}
							{event.actor ? ` by ${event.actor.label}` : ''},{' '}
							<time dateTime={event.at}>{formatTimestamp(event.at)}</time>
							{commandAuditSummary(event.detail) ? (
								<>
									{': '}
									<code {...css({ '--overflow-wrap': 'anywhere' })}>
										{commandAuditSummary(event.detail)}
									</code>
								</>
							) : null}
						</li>
					))}
				</ul>
			)}
			{last?.nextCursor ? (
				<div>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						onClick={() =>
							setCursors([...cursors, last.nextCursor ?? undefined])
						}
					>
						Load more
					</Button>
				</div>
			) : null}
		</section>
	)
}

function ContextOptInForm(props: {
	copy: ReturnType<typeof optInCopy>
	chainFull: boolean
	addToChain: boolean
	onAddToChainChange: (next: boolean) => void
	busy: boolean
	error: string | null
	onCancel: () => void
	onConfirm: () => void
}) {
	return (
		<>
			{props.copy.paragraphs.map((paragraph) => (
				<p key={paragraph}>{paragraph}</p>
			))}
			{props.copy.lan ? <p data-testid="opt-in-lan">{props.copy.lan}</p> : null}
			<p className={mutedClass}>{props.copy.managersNote}</p>
			<label
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--align-items': 'center',
					'--min-height': '44px',
				})}
			>
				<Checkbox
					checked={props.addToChain && !props.chainFull}
					disabled={props.chainFull}
					onChange={(event) => props.onAddToChainChange(event.target.checked)}
				/>
				{props.copy.checkboxLabel}
			</label>
			{props.chainFull ? (
				<p className={mutedClass}>{props.copy.chainFullNote}</p>
			) : null}
			{props.error ? (
				<AccountManagementMessage tone="error">
					{props.error}
				</AccountManagementMessage>
			) : null}
			<DialogActions>
				<Button
					type="button"
					variant="secondary"
					size="sm"
					onClick={props.onCancel}
				>
					Cancel
				</Button>
				<Button
					type="button"
					variant="primary"
					size="sm"
					disabled={props.busy}
					onClick={props.onConfirm}
				>
					{props.busy ? 'Opting in…' : 'Opt in'}
				</Button>
			</DialogActions>
		</>
	)
}
