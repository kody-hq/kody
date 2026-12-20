import { css } from '@tokenami/css'
import { Field } from './field.tsx'
import { Button } from './button.tsx'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
	loadAutomationExecution,
	setAutomationExecution,
} from '#start/server/execution-contexts'
import {
	type AutomationExecutionForm,
	type AutomationExecutionSettingView,
	type AutomationExecutionValue,
	automationChainMaxContexts,
	automationExecutionFormFrom,
	automationExecutionFromForm,
	automationQueueMaxMinutes,
	describeAutomationExecution,
} from '#universal/automation-execution.ts'
import {
	cardTitleCss,
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { AccountManagementMessage } from '../pages/account-management-components.tsx'
import { selectCss } from '../pages/package-collaborators-parts.tsx'
import { Input, Select } from './input.tsx'
import { Checkbox } from './choice-controls.tsx'

export type AutomationExecutionTarget = {
	kind: 'job' | 'webhook' | 'subscription'
	jobId?: string
	packageId?: string
	name?: string
}

type Setting = AutomationExecutionSettingView

type Loaded = {
	ok: true
	setting: Setting
	contexts: Array<{ id: string; name: string }>
}
type Failure = { ok: false; error: string; message?: string }

const [sectionClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--padding-top': 'var(--space_md)',
	'--border-top': '1px solid var(--color_border)',
})()
const rowCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
	'--align-items': 'center',
} as const

/**
 * Where an automation runs. Renders nothing when the execution-contexts flag
 * is off for the viewer, so the surface stays unchanged for everyone else.
 */
export function AutomationExecutionSettings(props: {
	orgSlug: string
	target: AutomationExecutionTarget
}) {
	const [status, setStatus] = useState<{
		tone: 'error' | 'info'
		text: string
	} | null>(null)
	const [saving, setSaving] = useState(false)
	const targetKey = JSON.stringify(props.target)
	const queryClient = useQueryClient()
	const queryKey = ['automation-execution', props.orgSlug, targetKey]
	const loaded =
		useQuery({
			queryKey,
			queryFn: async (): Promise<Loaded | null> => {
				try {
					const result = (await loadAutomationExecution({
						data: {
							orgSlug: props.orgSlug,
							target: JSON.parse(targetKey) as typeof props.target,
						},
					})) as Loaded | Failure
					return result.ok ? result : null
				} catch {
					return null
				}
			},
			retry: false,
			refetchOnWindowFocus: false,
		}).data ?? null
	const [draft, setDraft] = useState<{
		key: string
		form: AutomationExecutionForm
	} | null>(null)
	const form =
		draft?.key === targetKey
			? draft.form
			: loaded
				? automationExecutionFormFrom(loaded.setting.effective, loaded.contexts)
				: null
	const setForm = (next: AutomationExecutionForm) =>
		setDraft({ key: targetKey, form: next })

	if (!loaded || !form) return null
	const nameFor = (ref: string) =>
		loaded.contexts.find(
			(context) => context.id === ref || context.name === ref,
		)?.name ?? ref
	const { setting } = loaded

	async function save(execution: AutomationExecutionValue | null) {
		setSaving(true)
		setStatus(null)
		const result = (await setAutomationExecution({
			data: {
				orgSlug: props.orgSlug,
				target: props.target,
				execution,
			},
		}).catch((): Failure => ({ ok: false, error: 'unexpected' }))) as
			| { ok: true; setting: Setting }
			| Failure
		setSaving(false)
		if (!result.ok) {
			setStatus({
				tone: 'error',
				text: result.message ?? 'Could not save where this runs. Try again.',
			})
			return
		}
		const saved: Loaded = { ...loaded!, setting: result.setting }
		queryClient.setQueryData(queryKey, saved)
		setDraft(null)
		setStatus({ tone: 'info', text: 'Saved.' })
	}

	const update = (patch: Partial<AutomationExecutionForm>) =>
		setForm({ ...form, ...patch })
	const contextOptions = loaded.contexts.map((context) => (
		<option key={context.id} value={context.id}>
			{context.name}
		</option>
	))

	return (
		<section
			className={sectionClass}
			aria-labelledby="automation-execution-title"
		>
			<h3 id="automation-execution-title" {...css(cardTitleCss)}>
				Where it runs
			</h3>
			<p {...css(descriptionCss)}>
				Now:{' '}
				{describeAutomationExecution(
					setting.effective,
					nameFor,
					setting.chainNames,
				)}
				{setting.override
					? ' (set here, overriding the package)'
					: setting.declared
						? ' (from the package manifest)'
						: ''}
				. Runs use the access of the person this automation runs as, and
				contexts never see credential values.
			</p>
			<Field label="Run on">
				<Select
					{...css(selectCss)}
					value={form.mode}
					onChange={(event) =>
						update({
							mode: event.target.value as AutomationExecutionForm['mode'],
						})
					}
				>
					<option value="default">
						{setting.declared
							? 'Use package setting (clear override)'
							: 'Follows your chain (default)'}
					</option>
					<option value="cloud">Kody cloud</option>
					<option value="context">One context</option>
					<option value="chain">Its own chain</option>
				</Select>
			</Field>
			{form.mode === 'context' ? (
				<div {...css(rowCss)}>
					<Field label="Context">
						<Select
							{...css(selectCss)}
							value={form.context}
							onChange={(event) => update({ context: event.target.value })}
						>
							<option value="">Choose a context</option>
							{contextOptions}
						</Select>
					</Field>
					<label {...css(rowCss)}>
						<Checkbox
							checked={form.fallbackToChain}
							onChange={(event) =>
								update({ fallbackToChain: event.target.checked })
							}
						/>
						Fall back to your chain if it can't run
					</label>
				</div>
			) : null}
			{form.mode === 'chain' ? (
				<div {...css(rowCss)}>
					{Array.from(
						{
							length: Math.min(
								automationChainMaxContexts,
								form.chain.length + 1,
							),
						},
						(_, index) => (
							<label key={index} {...css(fieldCss)}>
								<span {...css(fieldLabelCss)}>{index + 1}.</span>
								<Select
									{...css(selectCss)}
									value={form.chain[index] ?? ''}
									aria-label={`Chain entry ${index + 1}`}
									onChange={(event) => {
										const chain = [...form.chain]
										chain[index] = event.target.value
										update({ chain: chain.filter(Boolean) })
									}}
								>
									<option value="">None</option>
									{contextOptions}
								</Select>
							</label>
						),
					)}
					<label {...css(rowCss)}>
						<Checkbox
							checked={form.cloudLast}
							onChange={(event) => update({ cloudLast: event.target.checked })}
						/>
						Kody cloud last
					</label>
				</div>
			) : null}
			<fieldset
				{...css(rowCss, { '--border': '0', '--padding': 0, '--margin': 0 })}
			>
				<legend {...css(fieldLabelCss)}>Needs</legend>
				{(['fs', 'lan'] as const).map((requirement) => (
					<label key={requirement} {...css(rowCss)}>
						<Checkbox
							checked={form.requires.includes(requirement)}
							onChange={(event) =>
								update({
									requires: event.target.checked
										? [...form.requires, requirement]
										: form.requires.filter((entry) => entry !== requirement),
								})
							}
						/>
						{requirement === 'fs' ? 'Local files (fs)' : 'Local network (lan)'}
					</label>
				))}
			</fieldset>
			{form.mode !== 'default' || form.requires.length > 0 ? (
				<div {...css(rowCss)}>
					<Field label="When offline">
						<Select
							{...css(selectCss)}
							value={form.whenOffline}
							onChange={(event) =>
								update({
									whenOffline:
										event.target.value === 'queue' ? 'queue' : 'fail',
								})
							}
						>
							<option value="fail">Fail the run</option>
							<option value="queue">Queue until it reconnects</option>
						</Select>
					</Field>
					{form.whenOffline === 'queue' ? (
						<Field label="Queue for (minutes)">
							<Input
								type="number"
								min={1}
								max={automationQueueMaxMinutes}
								value={form.queueMinutes}
								onChange={(event) =>
									update({ queueMinutes: Number(event.target.value) || 1 })
								}
							/>
						</Field>
					) : null}
				</div>
			) : null}
			<div {...css(rowCss)}>
				<Button
					type="button"
					variant="primary"
					disabled={saving}
					onClick={() => {
						if (form.mode === 'default' && !form.requires.length) {
							void save(null)
							return
						}
						const execution = automationExecutionFromForm(form)
						if (!execution) {
							setStatus({
								tone: 'error',
								text: 'Pick a context, or at least one chain entry, before saving.',
							})
							return
						}
						void save(execution)
					}}
				>
					{saving ? 'Saving…' : 'Save'}
				</Button>
				{setting.override ? (
					<Button
						type="button"
						variant="secondary"
						disabled={saving}
						onClick={() => void save(null)}
					>
						Use the package setting
					</Button>
				) : null}
			</div>
			{status ? (
				<AccountManagementMessage tone={status.tone}>
					{status.text}
				</AccountManagementMessage>
			) : null}
		</section>
	)
}
