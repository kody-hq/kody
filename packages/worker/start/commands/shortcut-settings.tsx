/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { Button } from '../components/button.tsx'
import {
	useAppHotkeyList,
	useCustomHotkeys,
	useHotkeyRecorder,
	formatForDisplay,
	type AppHotkeyId,
} from '@tanstack/react-hotkeys'
import { colors } from '#universal/styles/tokens.ts'
import { shortcutContexts } from './shortcut-catalog.ts'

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
		recordBy: 'key',
		detectConflicts: true,
		ignoreInputs: false,
		validate: (hotkey) => {
			if (!recordingId) return false
			const [conflict] = findConflicts(recordingId, hotkey)
			return conflict
				? `Already used by ${conflict.meta?.name ?? conflict.id}.`
				: true
		},
		onReject: (rejection) => setError(rejection.message),
		onCancel: () => {
			setRecordingId(null)
			setError(null)
		},
		onRecord: (hotkey) => {
			if (recordingId) {
				const conflicts = setCustomHotkey(recordingId, hotkey)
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
		<section css={{ padding: 20 }} aria-label="Customize shortcuts">
			<div
				css={{
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'space-between',
				}}
			>
				<h2 css={{ fontSize: 18, margin: 0 }}>Customize shortcuts</h2>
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
			<p css={{ fontSize: 12, color: colors.textMuted }}>
				Record a shortcut or a two-key sequence. Enter saves, Escape cancels,
				Backspace clears.
			</p>
			{error ? <p role="alert">{error}</p> : null}
			<div
				css={{ display: 'grid', gap: 8, maxHeight: '50dvh', overflowY: 'auto' }}
			>
				{groups.map((group) => (
					<section key={group.title} aria-label={group.title}>
						<h3 css={groupTitleCss}>{group.title}</h3>
						{group.items.map(({ appHotkey, isCustom }) => (
							<div
								key={appHotkey.id}
								css={{
									display: 'flex',
									gap: 8,
									alignItems: 'center',
									minHeight: 32,
								}}
							>
								<span css={{ flex: 1 }}>{appHotkey.meta?.name}</span>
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
											const conflict = appHotkey.defaultHotkey
												? findConflicts(
														appHotkey.id,
														appHotkey.defaultHotkey,
													)[0]
												: undefined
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
			<p css={{ fontSize: 12, color: colors.textMuted }}>
				Type &gt; for commands. Filter with repo:, job:, credential:, memory:,
				workflow:, doc:, page:, or workspace:.
			</p>
		</section>
	)
}

const groupTitleCss = {
	margin: '12px 0 4px',
	fontSize: 12,
	fontWeight: 600,
	letterSpacing: '0.04em',
	textTransform: 'uppercase',
	color: colors.textMuted,
} as const
