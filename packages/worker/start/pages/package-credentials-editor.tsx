import { css } from '@tokenami/css'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { Button } from '../components/button.tsx'
import { Select } from '../components/input.tsx'
import { useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { loadPackageMappingPicker } from '#start/server/credentials'
import { packageMappingPickerKey } from '../package-credentials-cache.ts'
import { isRedirect } from '@tanstack/react-router'
import { postPackageCredentialChanges } from '../package-credential-changes.ts'
import { TextLink } from '../components/text-link.tsx'

import { type ReactNode, useState, useRef } from 'react'
import { useResourceLifetime } from '../lib/primitives.ts'
import { useCredentialMutation } from '../credential-mutation.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import type {
	CredentialMappingTarget,
	PackageCredentialsView,
	PackageCredentialsWriteError,
} from '#universal/credential-contracts.ts'
import { credentialRefLabel } from '#universal/package-credentials-page.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	type MappingDraft,
	describeMappingTarget,
	draftForMappingEditor,
	draftToChange,
	mappingEditorKey,
	mappingOptions,
	packageBoundKeysPickerNote,
	mappingSaveAgentPrompt,
	toggleDraftPick,
	triggerDraftProblem,
	triggerWillEnable,
} from '#client/routes/package-credentials-editing.ts'
import {
	type MappingCellInput,
	renderStored,
} from './package-credentials-tabs.tsx'
import { Checkbox, Radio } from '../components/choice-controls.tsx'
const [optionClass] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_xs)',
	'--align-items': 'baseline',
	'--font-size': 'var(--size_sm)',
})()
type EditorMessage = {
	text: string
	createUrl?: string
}
type PickerChoices = Awaited<ReturnType<typeof loadPackageMappingPicker>>

type OpenEditor = {
	picker?:
		| { status: 'loading' | 'error' }
		| { status: 'ready'; choices: PickerChoices }
	key: string
	target: CredentialMappingTarget
	needKey: string
	draft: MappingDraft
	saving: boolean
	messages: Array<EditorMessage>
}
function writeErrorMessages(
	errors: ReadonlyArray<PackageCredentialsWriteError>,
): Array<EditorMessage> {
	return errors.map((error) => ({
		text: error.message,
		createUrl: error.createUrl,
	}))
}
/**
 * Inline editing for one mapping at a time. A save posts one change and,
 * on success, hands the refreshed view back to the page.
 */
export function usePackageMappingEditor(
	orgSlug: string,
	options: {
		actorKey: string | null
		readPage: () => {
			username: string
			kodyId: string
			orgSlug: string
		}
		onSaved: (
			view: PackageCredentialsView,
			postedTo: {
				username: string
				kodyId: string
			},
		) => void | Promise<void>
	},
) {
	const [open, setOpen] = useState<OpenEditor | null>(null)
	const session = useRef(0)
	const client = useQueryClient()
	const loadChoices = useServerFn(loadPackageMappingPicker)
	useResourceLifetime(
		() => () => {
			session.current += 1
		},
		[],
	)
	const mutation = useCredentialMutation(
		{ orgSlug },
		postPackageCredentialChanges,
	)
	function update(next: Partial<OpenEditor>) {
		if (!open) return
		setOpen({ ...open, ...next })
	}
	function openEditor(next: OpenEditor | null) {
		session.current += 1
		setOpen(next)
	}
	async function openMapping(input: MappingCellInput) {
		const initial: OpenEditor = {
			key: mappingEditorKey(input.target, input.need.key),
			target: input.target,
			needKey: input.need.key,
			draft: { mode: 'inherit' },
			saving: false,
			messages: [],
		}
		if (input.clearable) {
			openEditor(initial)
			return
		}
		openEditor({ ...initial, picker: { status: 'loading' } })
		const started = session.current
		const { username, kodyId } = options.readPage()
		const { actorKey } = options
		try {
			const choices = await client.ensureQueryData({
				queryKey: [
					...packageMappingPickerKey({ actorKey, username, kodyId }),
					input.need.key,
				],
				queryFn: () =>
					loadChoices({
						data: { orgSlug: username, kodyId, needKey: input.need.key },
					}),
				meta: { actorKey },
				staleTime: 30_000,
				revalidateIfStale: true,
			})
			if (session.current !== started) return
			setOpen({
				...initial,
				picker: { status: 'ready', choices },
				draft: draftForMappingEditor(
					{ ...input.need, ...choices },
					input.target,
					input.stored,
				),
			})
		} catch (error) {
			if (session.current !== started || isRedirect(error)) return
			setOpen({ ...initial, picker: { status: 'error' } })
		}
	}
	async function save(input: MappingCellInput) {
		if (!open || open.saving) return
		const clearingPublisherNeed =
			input.need.supplier === 'publisher' && open.draft.mode === 'inherit'
		const unchanged = clearingPublisherNeed
			? null
			: triggerDraftProblem(input.trigger, open.draft, input.target)
		if (unchanged) {
			update({ messages: [{ text: unchanged }] })
			return
		}
		const planned = draftToChange({
			target: input.target,
			need: input.need,
			draft: open.draft,
		})
		if (!planned.ok) {
			update({ messages: [{ text: planned.error }] })
			return
		}
		update({ saving: true, messages: [] })
		const started = session.current
		const page = options.readPage()
		let result
		try {
			result = await mutation.mutateAsync({
				username: page.username,
				kodyId: page.kodyId,
				changes: [planned.change],
			})
		} catch (error) {
			// Query has already handed this redirect to the router.
			if (isRedirect(error)) return
			throw error
		}
		if (result.kind === 'saved') await options.onSaved(result.view, page)
		// The editor was closed or replaced (a tab change resets it) while
		// the write was in flight; its outcome belongs to that old form.
		if (session.current !== started) return
		switch (result.kind) {
			case 'saved':
				openEditor(null)
				return
			case 'refused':
				update({ saving: false, messages: writeErrorMessages(result.errors) })
				return
			case 'error':
				update({ saving: false, messages: [{ text: result.message }] })
				return
			case 'unauthorized':
				window.location.assign(
					`/login?redirectTo=${encodeURIComponent(window.location.pathname)}`,
				)
				return
			default: {
				const exhaustive: never = result
				return exhaustive
			}
		}
	}
	function renderMessages(input: MappingCellInput, state: OpenEditor) {
		if (state.messages.length === 0) return null
		const pageUrl = typeof window === 'undefined' ? '' : window.location.href
		return (
			<div
				role="alert"
				data-testid="package-mapping-error"
				{...css({
					'--display': 'grid',
					'--gap': spacing.xs,
					'--justify-items': 'start',
				})}
			>
				{state.messages.map((message) => (
					<p
						key={message.text}
						{...css({ '--margin': 0, '--color': colors.danger })}
					>
						{message.text}
						{message.createUrl ? (
							<>
								{' '}
								<TextLink href={message.createUrl}>Add a credential</TextLink>
							</>
						) : null}
					</p>
				))}
				<CopyTextButton
					value={orgScopedAgentPrompt(
						mappingSaveAgentPrompt({
							pageUrl,
							needKey: input.need.key,
							target: input.target,
							message: state.messages.map((message) => message.text).join(' '),
						}),
						options.readPage().orgSlug,
					)}
					idleLabel="Copy prompt for your agent"
					variant="ghost"
					size="sm"
				/>
			</div>
		)
	}
	function renderForm(input: MappingCellInput, state: OpenEditor): ReactNode {
		const choices = mappingOptions(
			{
				...input.need,
				...(state.picker?.status === 'ready' ? state.picker.choices : {}),
			},
			input.target,
		)
		const group = `mapping-${state.key}`
		const multiple = input.need.multiple
		const Choice = multiple ? Checkbox : Radio
		const draft = state.draft
		const radio = (mode: 'inherit' | 'none', label: string) => (
			<label className={optionClass}>
				<Radio
					name={group}
					value={mode}
					checked={draft.mode === mode}
					disabled={state.saving}
					onChange={() => update({ draft: { mode }, messages: [] })}
				/>
				<span>{label}</span>
			</label>
		)
		return (
			<form
				data-testid="package-mapping-editor"
				{...css({ '--display': 'grid', '--gap': spacing.sm })}
				onSubmit={(event) => {
					event.preventDefault()
					void save(input)
				}}
			>
				<fieldset
					{...css({
						'--margin': 0,
						'--padding': 0,
						'--border': 'none',
						'--display': 'grid',
						'--gap': spacing.xs,
					})}
				>
					<legend
						{...css({ '--padding': 0, '--font-size': typography.fontSize.sm })}
					>
						{multiple
							? `Credentials for ${input.need.key}`
							: `Credential for ${input.need.key}`}
					</legend>
					{choices.map((choice) => (
						<label key={choice.id} className={optionClass}>
							<Choice
								name={group}
								value={choice.id}
								checked={draft.mode === 'pick' && draft.ids.includes(choice.id)}
								disabled={state.saving}
								onChange={(event) =>
									update({
										draft: toggleDraftPick(draft, choice.id, {
											multiple,
											checked: event.currentTarget.checked,
										}),
										messages: [],
									})
								}
							/>
							<span>{credentialRefLabel(choice)}</span>
						</label>
					))}
					{choices.length === 0 ? (
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							No credential you can map matches this need.{' '}
							<TextLink href={input.need.createUrl}>Add a credential</TextLink>
						</p>
					) : (
						<p
							{...css({
								'--margin': 0,
								'--color': colors.textMuted,
								'--font-size': typography.fontSize.sm,
							})}
							data-testid="package-mapping-bound-keys-note"
						>
							{packageBoundKeysPickerNote}
						</p>
					)}
					{radio('none', 'None on purpose (runs get no credential)')}
					{radio('inherit', input.inheritLabel)}
				</fieldset>
				{input.trigger &&
				triggerWillEnable(input.trigger, draft, input.target) ? (
					<p {...css({ '--margin': 0, '--color': colors.warningText })}>
						{input.target.type === 'trigger' && input.target.createInstance
							? 'Saving turns on another instance for you.'
							: 'Saving turns this trigger on for you.'}
					</p>
				) : null}
				{input.stored && input.stored.unusableIds.length > 0 ? (
					<p
						{...css({ '--margin': 0, '--color': colors.warningText })}
						data-testid="package-mapping-drops-unusable"
					>
						{input.stored.unusableIds.length === 1
							? 'Saving replaces this mapping and drops the credential you can no longer use.'
							: `Saving replaces this mapping and drops the ${input.stored.unusableIds.length} credentials you can no longer use.`}
					</p>
				) : null}
				{renderMessages(input, state)}
				<div
					{...css({
						'--display': 'flex',
						'--gap': spacing.sm,
						'--flex-wrap': 'wrap',
					})}
				>
					<Button
						type="submit"
						disabled={state.saving}
						data-testid="package-mapping-save"
						variant="primary"
					>
						{state.saving ? 'Saving…' : 'Save mapping'}
					</Button>
					<Button
						type="button"
						disabled={state.saving}
						variant="secondary"
						onClick={() => {
							openEditor(null)
						}}
					>
						Cancel
					</Button>
				</div>
			</form>
		)
	}
	function renderCandidatePicker(
		input: MappingCellInput,
		key: string,
		candidates: NonNullable<MappingCellInput['candidates']>,
	): ReactNode {
		const state = open?.key === key ? open : null
		const selected = state?.draft.mode === 'pick' ? state.draft.ids[0] : ''
		const saving = open?.saving === true
		return (
			<form
				{...css({
					'--display': 'grid',
					'--gap': spacing.sm,
					'--justify-items': 'start',
				})}
				onSubmit={(event) => {
					event.preventDefault()
					if (selected) void save(input)
				}}
			>
				<Select
					size="sm"
					aria-label={`Credential for ${input.need.key} in ${describeMappingTarget(input.target)}`}
					value={selected ?? ''}
					disabled={saving}
					onChange={(event) => {
						const draft: MappingDraft = {
							mode: 'pick',
							ids: [event.currentTarget.value],
						}
						if (state) {
							update({ draft, messages: [] })
						} else {
							openEditor({
								key,
								target: input.target,
								needKey: input.need.key,
								draft,
								saving: false,
								messages: [],
							})
						}
					}}
				>
					<option value="" disabled>
						Choose a credential
					</option>
					{candidates.map((candidate) => (
						<option key={candidate.id} value={candidate.id}>
							{credentialRefLabel(candidate)}
						</option>
					))}
				</Select>
				{state && renderMessages(input, state)}
				<div
					{...css({
						'--display': 'flex',
						'--gap': spacing.sm,
						'--flex-wrap': 'wrap',
					})}
				>
					<Button type="submit" size="sm" disabled={saving || !selected}>
						{state?.saving ? 'Saving…' : 'Save mapping'}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label={`More options for ${input.need.key} in ${describeMappingTarget(input.target)}`}
						disabled={saving}
						onClick={() => void openMapping(input)}
					>
						More options
					</Button>
				</div>
			</form>
		)
	}
	function renderCell(input: MappingCellInput): ReactNode {
		const key = mappingEditorKey(input.target, input.need.key)
		if (
			input.editable &&
			input.candidates?.length &&
			!(open?.key === key && open.picker)
		) {
			return renderCandidatePicker(input, key, input.candidates)
		}
		if (open?.key === key && input.clearable) {
			return (
				<form
					data-testid="package-mapping-clear-form"
					{...css({
						'--display': 'grid',
						'--gap': spacing.sm,
						'--justify-items': 'start',
					})}
					onSubmit={(event) => {
						event.preventDefault()
						void save(input)
					}}
				>
					<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
						Clear this saved mapping so the default can be used.
					</p>
					{renderMessages(input, open)}
					<div {...css({ '--display': 'flex', '--gap': spacing.sm })}>
						<Button
							type="submit"
							disabled={open.saving}
							data-testid="package-mapping-clear"
							variant="primary"
						>
							{open.saving ? 'Clearing…' : 'Clear mapping'}
						</Button>
						<Button
							type="button"
							disabled={open.saving}
							variant="secondary"
							onClick={() => openEditor(null)}
						>
							Cancel
						</Button>
					</div>
				</form>
			)
		}
		if (open?.key === key && input.editable) {
			if (open.picker?.status === 'ready') return renderForm(input, open)
			return (
				<div>
					{open.picker?.status === 'error' ? (
						<>
							<span role="alert">Could not load credentials.</span>{' '}
							<Button type="button" onClick={() => void openMapping(input)}>
								Retry
							</Button>
						</>
					) : (
						<span role="status">Loading credentials…</span>
					)}{' '}
					<Button type="button" onClick={() => openEditor(null)}>
						Cancel
					</Button>
				</div>
			)
		}
		const page = options.readPage()
		return (
			<span
				{...css({
					'--display': 'flex',
					'--flex-wrap': 'wrap',
					'--gap': spacing.sm,
					'--align-items': 'baseline',
				})}
			>
				{renderStored(page.orgSlug, input.stored, input.inheritLabel)}
				{input.editable || input.clearable ? (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						aria-label={`${input.clearable ? 'Clear' : 'Change'} ${describeMappingTarget(input.target)} for ${input.need.key}`}
						disabled={open?.saving === true}
						onClick={() => void openMapping(input)}
					>
						{input.clearable ? 'Clear' : 'Change'}
					</Button>
				) : null}
			</span>
		)
	}
	return {
		renderCell,
		reset() {
			openEditor(null)
		},
	}
}
