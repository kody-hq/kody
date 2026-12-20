import { css } from '@tokenami/css'
import { useHotkeys } from '@tanstack/react-hotkeys'
import { appHotkeys } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { Button } from '../components/button.tsx'

import { useRefreshExecutionContextsPage } from '../execution-contexts-query.ts'
import { useRef, useState } from 'react'
import {
	useExternalInstanceSync,
	useLayoutMeasure,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { setExecutionChain } from '#start/server/execution-contexts'
import {
	type ExecutionChain,
	type ExecutionChainEntry,
	type ExecutionContextListItem,
	addableContexts,
	chainEntryInputs,
	chainHasCloud,
	chainIsFull,
	chainWarning,
	contextDisplayStatus,
	displayStatusLabel,
	maxChainContexts,
	moveChainContext,
	normalizeChain,
	removeChainContext,
	skippedLabel,
	unusableReasonCopy,
} from '#universal/execution-contexts.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import { AccountManagementMessage } from './account-management-components.tsx'
import { selectCss } from './package-collaborators-parts.tsx'
import { Select } from '../components/input.tsx'

const saveDelayMs = 600

const listCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.sm,
} as const
const rowCss = {
	'--display': 'grid',
	'--grid-template-columns': 'auto auto minmax(0, 1fr) auto',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--padding': spacing.sm,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.md,
	'--background': colors.surface,
	'--container-520_grid-template-columns': 'auto auto minmax(0, 1fr)',
} as const
const grabbedRowCss = {
	'--outline': `2px solid ${colors.primary}`,
	'--outline-offset': '2px',
} as const
const targetCss = { '--min-width': '44px', '--min-height': '44px' } as const
const handleProps = css(targetCss, {
	'--cursor': 'grab',
	'--border': `1px dashed ${colors.border}`,
	'--border-radius': radius.sm,
	'--background': 'transparent',
	'--color': colors.textMuted,
})
const [mutedClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.9rem',
	'--margin': 0,
})()
const actionsCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.xs,
	'--justify-content': 'end',
	'--container-520_grid-column': '1 / -1',
	'--container-520_justify-content': 'start',
} as const

type ChainFailure = {
	ok: false
	error: string
	message: string
	current?: ExecutionChain
	contextId?: string
}

export function ExecutionChainPanel(props: {
	orgSlug: string
	chain: ExecutionChain
	contexts: ReadonlyArray<ExecutionContextListItem>
}) {
	const refresh = useRefreshExecutionContextsPage()
	const [chain, setChain] = useState(props.chain)
	const committed = useRef(props.chain)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const [notice, setNotice] = useState<{
		tone?: 'error'
		text: string
		retry?: ExecutionChain
	} | null>(null)
	const [announcement, setAnnouncement] = useState('')
	const [grabbed, setGrabbed] = useState<{
		id: string
		snapshot: ExecutionChain
	} | null>(null)
	const [dragId, setDragId] = useState<string | null>(null)
	const [confirmStrict, setConfirmStrict] = useState(false)
	const [addId, setAddId] = useState('')
	const listRef = useRef<HTMLOListElement | null>(null)
	const focusAfterMove = useRef<string | null>(null)

	useLayoutMeasure(() => {
		const target = focusAfterMove.current
		if (!target || !listRef.current) return
		focusAfterMove.current = null
		const [id, control] = target.split('|')
		const find = (name: string) =>
			listRef.current?.querySelector<HTMLButtonElement>(
				`[data-chain-focus="${CSS.escape(`${id}|${name}`)}"]:not(:disabled)`,
			)
		const other = control === 'up' ? 'down' : 'up'
		;(find(control ?? 'handle') ?? find(other) ?? find('handle'))?.focus()
	}, [chain])

	const [syncedChain, setSyncedChain] = useState(props.chain)
	if (props.chain !== syncedChain) {
		setSyncedChain(props.chain)
		if (!timer.current) setChain(props.chain)
	}
	useExternalInstanceSync(() => {
		if (!timer.current) committed.current = props.chain
	}, [props.chain])
	useResourceLifetime(
		() => () => {
			if (timer.current) clearTimeout(timer.current)
		},
		[],
	)

	const byId = new Map(props.contexts.map((context) => [context.id, context]))
	const nameFor = (id: string) => byId.get(id)?.name ?? id
	const entries = normalizeChain(chain.entries)
	const contextEntries = entries.filter(
		(entry): entry is Extract<ExecutionChainEntry, { kind: 'context' }> =>
			entry.kind === 'context',
	)
	const hasCloud = chainHasCloud(entries)
	const full = chainIsFull(entries)
	const addable = addableContexts(props.contexts, chain)
	const warning = chainWarning({ chain, contextsById: byId })

	async function save(next: ExecutionChain, retried = false): Promise<void> {
		const result = (await setExecutionChain({
			data: {
				orgSlug: props.orgSlug,
				entries: chainEntryInputs(next.entries),
				strict: !chainHasCloud(next.entries),
				ifMatch: committed.current.updatedAt ?? null,
			},
		}).catch((): ChainFailure => ({
			ok: false,
			error: 'unexpected',
			message: 'Could not save your chain. Try again.',
		}))) as { ok: true; chain: ExecutionChain } | ChainFailure
		if (result.ok) {
			committed.current = result.chain
			setChain(result.chain)
			refresh()
			return
		}
		if (result.error === 'chain_changed' && result.current) {
			committed.current = result.current
			setChain(result.current)
			setNotice({
				text: 'Your chain changed somewhere else, maybe by an agent. This is the current chain.',
				retry: next,
			})
			return
		}
		if (result.error === 'context_not_usable' && result.contextId && !retried) {
			const name = nameFor(result.contextId)
			const pruned = {
				...next,
				entries: removeChainContext(next.entries, result.contextId),
			}
			setChain(pruned)
			setNotice({
				text: `${name} is no longer usable, so it was left out of your change.`,
			})
			return save(pruned, true)
		}
		setChain(committed.current)
		setNotice({
			tone: 'error',
			text:
				result.error === 'chain_too_long'
					? `Your chain is full. It holds up to ${maxChainContexts} contexts plus Kody cloud.`
					: result.message || 'Could not save your chain.',
		})
	}

	function persist(next: ExecutionChain, message?: string) {
		setChain(next)
		setNotice(null)
		if (message) setAnnouncement(message)
		if (timer.current) clearTimeout(timer.current)
		timer.current = setTimeout(() => {
			timer.current = null
			void save(next)
		}, saveDelayMs)
	}

	function move(id: string, delta: -1 | 1, commit = true) {
		const next = {
			...chain,
			entries: moveChainContext(chain.entries, id, delta),
		}
		const position =
			next.entries.findIndex(
				(entry) => entry.kind === 'context' && entry.id === id,
			) + 1
		const message = `${nameFor(id)} moved to position ${position} of ${contextEntries.length}.`
		focusAfterMove.current = `${id}|${commit ? (delta < 0 ? 'up' : 'down') : 'handle'}`
		if (commit) persist(next, message)
		else {
			setChain(next)
			setAnnouncement(message)
		}
	}

	function dropOn(targetId: string) {
		if (!dragId || dragId === targetId) return
		const ids = contextEntries.map((entry) => entry.id)
		const from = ids.indexOf(dragId)
		const to = ids.indexOf(targetId)
		if (from < 0 || to < 0) return
		let next = chain.entries
		const step = to > from ? 1 : -1
		for (let index = from; index !== to; index += step)
			next = moveChainContext(next, dragId, step)
		persist(
			{ ...chain, entries: next },
			`${nameFor(dragId)} moved to position ${to + 1} of ${ids.length}.`,
		)
		setDragId(null)
	}

	function handleId(event: globalThis.KeyboardEvent) {
		const handle =
			event.target instanceof Element
				? event.target.closest<HTMLElement>('[data-chain-focus$="|handle"]')
				: null
		return handle?.dataset.chainFocus?.split('|')[0]
	}
	function toggleGrab(event: globalThis.KeyboardEvent) {
		const id = handleId(event)
		if (!id) return
		event.preventDefault()
		if (grabbed?.id === id) {
			setGrabbed(null)
			persist(chain, `${nameFor(id)} dropped.`)
		} else {
			setGrabbed({ id, snapshot: chain })
			setAnnouncement(
				`${nameFor(id)} grabbed. Use the arrow keys to move it, Space to drop, Escape to cancel.`,
			)
		}
	}
	function moveGrabbed(event: globalThis.KeyboardEvent, direction: -1 | 1) {
		const id = handleId(event)
		if (!id || grabbed?.id !== id) return
		event.preventDefault()
		move(id, direction, false)
	}
	// The reorder handles are buttons, so these read their own activation keys.
	useHotkeys(
		[
			{ hotkey: appHotkeys['chain.grab'], callback: toggleGrab },
			{ hotkey: appHotkeys['chain.grabEnter'], callback: toggleGrab },
			{
				hotkey: appHotkeys['chain.moveUp'],
				callback: (event) => moveGrabbed(event, -1),
			},
			{
				hotkey: appHotkeys['chain.moveDown'],
				callback: (event) => moveGrabbed(event, 1),
			},
			{
				hotkey: appHotkeys['chain.cancel'],
				callback: (event) => {
					const id = handleId(event)
					if (!id || !grabbed || grabbed.id !== id) return
					event.preventDefault()
					focusAfterMove.current = `${id}|handle`
					setChain(grabbed.snapshot)
					setGrabbed(null)
					setAnnouncement(
						`Move cancelled. ${nameFor(id)} is back where it was.`,
					)
				},
			},
		],
		{ target: listRef, ignoreInputs: false, preventDefault: false },
	)

	return (
		<section
			aria-labelledby="execution-chain-title"
			data-testid="execution-chain"
			{...css({
				'--display': 'grid',
				'--gap': spacing.md,
				'--container-type': 'inline-size',
			})}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2
					id="execution-chain-title"
					{...css({ '--margin': 0, '--font-size': '1.15rem' })}
				>
					Your fallback chain in @{props.orgSlug}
				</h2>
				<p className={mutedClass}>
					Kody tries these in order for your execute runs and moves to the next
					one when a context is offline, busy or not usable. Up to{' '}
					{maxChainContexts} contexts.
				</p>
			</div>
			<div
				role="status"
				aria-live="polite"
				{...css({
					'--position': 'absolute',
					'--width': '1px',
					'--height': '1px',
					'--overflow': 'hidden',
					'--clip': 'rect(0 0 0 0)',
				})}
			>
				{announcement}
			</div>
			{warning === 'cloud-only' ? (
				<p className={mutedClass} data-testid="chain-cloud-only">
					Every run uses Kody cloud. Add a context to run code on your own
					machine.
				</p>
			) : warning === 'strict-no-usable' ? (
				<AccountManagementMessage tone="error">
					Nothing in your chain can run code right now, and Kody cloud is off,
					so your execute runs will fail. Add a usable context or add Kody cloud
					back.
				</AccountManagementMessage>
			) : warning === 'strict-none-accepting' ? (
				<AccountManagementMessage tone="error">
					No context in your chain is online, and Kody cloud is off, so your
					execute runs will fail until one comes back.
				</AccountManagementMessage>
			) : null}
			{notice ? (
				<div
					{...css({
						'--display': 'flex',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
						'--align-items': 'center',
					})}
				>
					<AccountManagementMessage tone={notice.tone}>
						{notice.text}
					</AccountManagementMessage>
					{notice.retry ? (
						<Button
							type="button"
							variant="secondary"
							onClick={() => notice.retry && persist(notice.retry)}
						>
							Apply my change again
						</Button>
					) : null}
				</div>
			) : null}
			<ol ref={listRef} {...css(listCss)} aria-label="Fallback chain">
				<ShortcutContext id="chain" />
				{contextEntries.map((entry, index) => {
					const context = byId.get(entry.id)
					const status = context ? contextDisplayStatus(context) : 'offline'
					return (
						// oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- drop target for pointer drag; keyboard and buttons reorder too
						<li
							key={entry.id}
							data-testid="chain-entry"
							data-context-id={entry.id}
							{...css(
								rowCss,
								grabbed?.id === entry.id ? grabbedRowCss : undefined,
							)}
							onDragOver={(event) => {
								if (dragId) event.preventDefault()
							}}
							onDrop={(event) => {
								event.preventDefault()
								dropOn(entry.id)
							}}
						>
							{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- drag handle with a grab affordance, not an action */}
							<button
								type="button"
								{...handleProps}
								draggable
								data-chain-focus={`${entry.id}|handle`}
								aria-pressed={grabbed?.id === entry.id}
								aria-label={`Reorder ${nameFor(entry.id)}, position ${index + 1} of ${contextEntries.length}`}
								onDragStart={(event) => {
									setDragId(entry.id)
									event.dataTransfer.effectAllowed = 'move'
									event.dataTransfer.setData('text/plain', entry.id)
								}}
								onDragEnd={() => setDragId(null)}
							>
								⠿
							</button>
							<span aria-hidden {...css({ '--font-weight': 600 })}>
								{index + 1}
							</span>
							<div
								{...css({
									'--display': 'grid',
									'--gap': '2px',
									'--min-width': '0',
								})}
							>
								<strong {...css({ '--overflow-wrap': 'anywhere' })}>
									{nameFor(entry.id)}
								</strong>
								{entry.usable ? (
									<span className={mutedClass}>
										{displayStatusLabel(status)}
									</span>
								) : (
									<span
										className={mutedClass}
										data-testid="chain-entry-unusable"
									>
										{skippedLabel(entry.unusableReason)}
										{entry.unusableReason && context
											? `. ${unusableReasonCopy({
													reason: entry.unusableReason,
													name: context.name,
													operator: context.operator.handle,
													orgSlug: props.orgSlug,
												})}`
											: null}
									</span>
								)}
							</div>
							<div {...css(actionsCss)}>
								<Button
									type="button"
									variant="secondary"
									disabled={index === 0}
									data-chain-focus={`${entry.id}|up`}
									aria-label={`Move ${nameFor(entry.id)} up`}
									onClick={() => move(entry.id, -1)}
								>
									Up
								</Button>
								<Button
									type="button"
									variant="secondary"
									disabled={index === contextEntries.length - 1}
									data-chain-focus={`${entry.id}|down`}
									aria-label={`Move ${nameFor(entry.id)} down`}
									onClick={() => move(entry.id, 1)}
								>
									Down
								</Button>
								<Button
									type="button"
									variant="secondary"
									aria-label={`Remove ${nameFor(entry.id)} from your chain`}
									onClick={() =>
										persist(
											{
												...chain,
												entries: removeChainContext(chain.entries, entry.id),
											},
											`${nameFor(entry.id)} removed from your chain.`,
										)
									}
								>
									Remove
								</Button>
							</div>
						</li>
					)
				})}
				{hasCloud ? (
					<li {...css(rowCss)} data-testid="chain-cloud">
						<span
							{...css(targetCss, {
								'--display': 'grid',
								'--place-content': 'center',
								'--color': colors.textMuted,
							})}
							aria-hidden
						>
							☁
						</span>
						<span aria-hidden {...css({ '--font-weight': 600 })}>
							{contextEntries.length + 1}
						</span>
						<div {...css({ '--display': 'grid', '--gap': '2px' })}>
							<strong>Kody cloud</strong>
							<span className={mutedClass}>
								Always last. Used when nothing above can take the run.
							</span>
						</div>
						<div
							{...css(
								actionsCss,
								confirmStrict
									? { '--grid-column': '1 / -1', '--justify-content': 'start' }
									: undefined,
							)}
						>
							{confirmStrict ? (
								<>
									<span className={mutedClass}>
										Without Kody cloud, runs fail when no context in your chain
										can take them.
									</span>
									<Button
										type="button"
										variant="secondary"
										onClick={() => {
											setConfirmStrict(false)
											persist(
												{
													...chain,
													entries: entries.filter(
														(item) => item.kind !== 'cloud',
													),
												},
												'Kody cloud removed. Your chain is strict.',
											)
										}}
									>
										Remove Kody cloud
									</Button>
									<Button
										type="button"
										variant="secondary"
										onClick={() => setConfirmStrict(false)}
									>
										Keep it
									</Button>
								</>
							) : (
								<Button
									type="button"
									variant="secondary"
									onClick={() => setConfirmStrict(true)}
								>
									Remove Kody cloud
								</Button>
							)}
						</div>
					</li>
				) : null}
			</ol>
			<div
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.sm,
					'--align-items': 'center',
				})}
			>
				{hasCloud ? null : (
					<Button
						type="button"
						variant="primary"
						onClick={() =>
							persist(
								{ ...chain, entries: [...entries, { kind: 'cloud' }] },
								'Kody cloud added back at the end of your chain.',
							)
						}
					>
						Add Kody cloud back
					</Button>
				)}
				{addable.length > 0 ? (
					<>
						<label
							{...css({
								'--display': 'inline-flex',
								'--gap': spacing.xs,
								'--align-items': 'center',
							})}
						>
							<span>Add a context</span>
							<Select
								value={addId}
								disabled={full}
								onChange={(event) => setAddId(event.target.value)}
								{...css(targetCss, selectCss)}
							>
								<option value="">Choose…</option>
								{addable.map((context) => (
									<option key={context.id} value={context.id}>
										{context.name}
									</option>
								))}
							</Select>
						</label>
						<Button
							type="button"
							variant="secondary"
							disabled={full || !addId}
							onClick={() => {
								const context = byId.get(addId)
								if (!context) return
								const next = normalizeChain([
									...entries.filter((entry) => entry.kind === 'context'),
									{ kind: 'context' as const, id: context.id, usable: true },
									...entries.filter((entry) => entry.kind === 'cloud'),
								])
								setAddId('')
								persist(
									{ ...chain, entries: next },
									`${context.name} added to your chain.`,
								)
							}}
						>
							Add to chain
						</Button>
						{full ? (
							<span className={mutedClass}>
								Your chain is full. Remove a context to add another.
							</span>
						) : null}
					</>
				) : null}
			</div>
			{chain.updatedAt ? (
				<p className={mutedClass}>
					Last changed {formatTimestamp(chain.updatedAt)}
					{chain.updatedBy ? ` by ${chain.updatedBy.label}` : ''}.
				</p>
			) : null}
		</section>
	)
}
