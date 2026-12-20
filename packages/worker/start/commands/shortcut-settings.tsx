import { css } from '@tokenami/css'
import { stackCss } from '../components/layout.tsx'
import { useState } from 'react'
import { Button } from '../components/button.tsx'
import {
	useAppHotkeyList,
	useCustomHotkeys,
	useFormatForDisplay,
	useHotkeyRecorder,
	resolveHotkeys,
	type AppHotkeyId,
	type RecorderRejectionReason,
} from '@tanstack/react-hotkeys'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { shortcutContexts } from './shortcut-catalog.ts'

const rejectionMessages: Record<RecorderRejectionReason, string> = {
	'alt-graph':
		'AltGr types a character and cannot be used as a shortcut modifier.',
	'missing-code': 'This key could not be identified. Try another key.',
	whitespace: 'This whitespace character cannot be used as a shortcut.',
	validation: 'This shortcut could not be saved.',
	conflict: 'This shortcut is already in use.',
}

/** Rebinds any app hotkey. Changes persist through `ShortcutProvider`. */
export function ShortcutSettings({
	backLabel,
	onBack,
	onRecordingChange,
}: {
	backLabel: string
	onBack: () => void
	/** Escape cancels a recording, so the owner keeps its surface open meanwhile. */
	onRecordingChange?: (recording: boolean) => void
}) {
	const items = useAppHotkeyList()
	const formatForDisplay = useFormatForDisplay()
	const groups = [
		{
			title: 'Global',
			items: items.filter(({ appHotkey }) => !appHotkey.scope),
		},
		...shortcutContexts.map(({ id, title }) => ({
			title,
			items: items.filter(({ appHotkey }) => appHotkey.scope === id),
		})),
	].filter((group) => group.items.length > 0)
	const { findConflicts, setCustomHotkey, resetCustomHotkey } =
		useCustomHotkeys()
	const [recordingId, setRecording] = useState<AppHotkeyId | null>(null)
	const setRecordingId = (id: AppHotkeyId | null) => {
		setRecording(id)
		onRecordingChange?.(id !== null)
	}
	const [error, setError] = useState<string | null>(null)
	const recorder = useHotkeyRecorder({
		maxSteps: 2,
		detectConflicts: true,
		ignoreInputs: false,
		validate: (hotkey, context) => {
			if (!recordingId) return false
			if (/^menu\.result[1-9]$/.test(recordingId)) {
				const steps =
					context.kind === 'chord' ? [context.event] : context.events
				if (steps.some((event) => event.key === 'Escape')) {
					return 'Escape cannot be used in command result shortcuts.'
				}
			}
			const [conflict] = findConflicts(recordingId, hotkey, context)
			return conflict
				? `Already used by ${conflict.meta?.name ?? conflict.id}.`
				: true
		},
		onReject: ({ reason, message }) =>
			setError(message ?? rejectionMessages[reason]),
		onCancel: () => {
			setRecordingId(null)
			setError(null)
		},
		onRecord: (hotkey, context) => {
			if (recordingId) {
				const conflicts = setCustomHotkey(recordingId, hotkey, context)
				if (conflicts.length) {
					setError('This shortcut is already in use.')
					return
				}
			}
			setRecordingId(null)
			setError(null)
		},
		onClear: () => {
			if (recordingId) setCustomHotkey(recordingId, null)
			recorder.stopRecording()
			setRecordingId(null)
		},
	})
	return (
		<section
			{...css({ '--padding': spacing.lg }, stackCss('sm'))}
			aria-label="Customize shortcuts"
		>
			<div
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--justify-content': 'space-between',
				})}
			>
				<h2 {...css({ '--font-size': '18px', '--margin': 0 })}>
					Customize shortcuts
				</h2>
				<Button
					variant="secondary"
					size="xs"
					onClick={() => {
						recorder.cancelRecording()
						onBack()
					}}
				>
					{backLabel}
				</Button>
			</div>
			<p
				{...css({
					'--margin': 0,
					'--font-size': '12px',
					'--color': colors.textMuted,
				})}
			>
				Record a shortcut or a two-key sequence. Enter saves, Escape cancels,
				Backspace clears.
			</p>
			{error ? (
				<p role="alert" {...css({ '--margin': 0 })}>
					{error}
				</p>
			) : null}
			<div
				{...css({
					'--display': 'grid',
					'--gap': spacing.md,
					'--max-height': '50dvh',
					'--overflow-y': 'auto',
				})}
			>
				{groups.map((group) => (
					<section
						key={group.title}
						aria-label={group.title}
						{...css(stackCss('xs'))}
					>
						<h3 className={groupTitleClass}>{group.title}</h3>
						{group.items.map(({ appHotkey, isCustom }) => (
							<div
								key={appHotkey.id}
								{...css({
									'--display': 'flex',
									'--gap': spacing.sm,
									'--align-items': 'center',
									'--min-height': '32px',
								})}
							>
								<span {...css({ '--flex': 1 })}>{appHotkey.meta?.name}</span>
								<Button
									variant="secondary"
									size="xs"
									aria-label={`Change ${appHotkey.meta?.name} shortcut`}
									onClick={() => {
										setRecordingId(appHotkey.id)
										setError(null)
										recorder.startRecording()
									}}
								>
									{recordingId === appHotkey.id
										? recorder.steps.length
											? formatForDisplay(recorder.steps)
											: 'Press keys…'
										: appHotkey.hotkey
											? formatForDisplay(appHotkey.hotkey)
											: 'Set shortcut'}
								</Button>
								{isCustom ? (
									<Button
										variant="secondary"
										size="xs"
										aria-label={`Reset ${appHotkey.meta?.name} shortcut`}
										onClick={() => {
											const [conflict] = resolveHotkeys(
												appHotkey.defaultHotkey,
											).flatMap((hotkey) => findConflicts(appHotkey.id, hotkey))
											if (conflict) {
												setError(
													`Already used by ${conflict.meta?.name ?? conflict.id}.`,
												)
												return
											}
											resetCustomHotkey(appHotkey.id)
											setError(null)
										}}
									>
										Reset
									</Button>
								) : null}
							</div>
						))}
					</section>
				))}
			</div>
		</section>
	)
}

const [groupTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': '12px',
	'--font-weight': 600,
	'--letter-spacing': '0.04em',
	'--text-transform': 'uppercase',
	'--color': 'var(--color_text-muted)',
})()
