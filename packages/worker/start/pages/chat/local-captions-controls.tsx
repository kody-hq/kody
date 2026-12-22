/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { maxBotMentions } from '@kody-internal/shared/chat-mentions.ts'
import type { ChatSnapshot } from '#universal/kody-chat.ts'
import { routes } from '#universal/routes.ts'
import { spacing } from '#universal/styles/tokens.ts'
import { Alert } from '../../components/alert.tsx'
import { Button } from '../../components/button.tsx'
import { Checkbox } from '../../components/choice-controls.tsx'
import { inlineCss, Stack } from '../../components/layout.tsx'
import { TextLink } from '../../components/text-link.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import type { CaptionSettings } from './local-captions.ts'
import { checkLocalSpeech } from './local-captions-speech.ts'
import { joinedBots } from './mentions.tsx'
import { actorDetails, muted } from './shared.tsx'

type Support = Awaited<ReturnType<typeof checkLocalSpeech>>

export function LocalCaptionControls({
	snapshot,
	settings,
	onChange,
}: {
	snapshot: ChatSnapshot
	settings?: CaptionSettings
	onChange: (settings?: CaptionSettings) => void
}) {
	const [speech, setSpeech] = useState<Support | 'checking'>('checking')
	const [installing, setInstalling] = useState(false)
	const [failed, setFailed] = useState(false)
	useResourceLifetime(() => {
		let active = true
		void checkLocalSpeech().then((support) => {
			if (!active) return
			setSpeech(support)
			if (support?.status !== 'available') onChange(undefined)
		})
		return () => {
			active = false
		}
	}, [onChange])

	if (speech === 'checking')
		return (
			<span css={muted} role="status">
				Checking on-device captions…
			</span>
		)
	if (speech?.status !== 'available') {
		const checkPack = async () => {
			if (!speech) return
			setInstalling(true)
			setFailed(false)
			try {
				if (speech.status === 'downloadable' && !(await speech.install())) {
					setFailed(true)
				}
				setSpeech(await checkLocalSpeech(speech.lang))
			} catch {
				setFailed(true)
			} finally {
				setInstalling(false)
			}
		}
		return (
			<Stack gap="xs" align="start">
				<p css={muted}>
					{speech
						? 'On-device captions need a browser speech pack (' +
							speech.lang +
							').'
						: 'On-device captions are unavailable in this browser.'}{' '}
					A trusted{' '}
					<TextLink
						href={
							routes.docDetail.href({ slug: 'chat' }) +
							'#who-transcribes-and-who-spoke'
						}
						target="_blank"
						rel="noreferrer"
					>
						transcription package
					</TextLink>{' '}
					with room access can use the recording ID to add captions.
				</p>
				{speech ? (
					<Button
						size="sm"
						variant="secondary"
						pending={installing}
						onClick={() => void checkPack()}
					>
						{installing
							? 'Checking speech pack…'
							: speech.status === 'downloadable'
								? 'Download ' + speech.lang + ' speech pack'
								: 'Check download progress'}
					</Button>
				) : null}
				{failed ? (
					<Alert role="alert" tone="error">
						The browser couldn’t install the speech pack.
					</Alert>
				) : null}
			</Stack>
		)
	}
	const bots = joinedBots(snapshot.participants)
	const example = settings?.voiceTargets[0]?.handle ?? bots.keys().next().value
	function toggleBot(handle: string, id: string, checked: boolean) {
		if (!settings) return
		const { voiceTargets } = settings
		if (checked && voiceTargets.length >= maxBotMentions) return
		onChange({
			...settings,
			voiceTargets: checked
				? [...voiceTargets, { handle, participant_id: id }]
				: voiceTargets.filter((target) => target.participant_id !== id),
		})
	}
	return (
		<Stack gap="xs" css={{ overflowWrap: 'anywhere' }}>
			<label css={inlineCss('sm', 'center', 'start', false)}>
				<Checkbox
					checked={!!settings}
					onChange={(event) =>
						onChange(
							event.currentTarget.checked
								? { lang: speech.lang, voiceTargets: [] }
								: undefined,
						)
					}
				/>
				Share on-device captions ({speech.lang})
			</label>
			<p css={muted}>
				Your browser transcribes the broadcast audio on this device. People and
				agents with transcript access can read the saved text live and later,
				even without playback access.
			</p>
			{settings && example && snapshot.room.actions.includes('mention') ? (
				<>
					<p css={muted}>
						Optional · Alert up to {maxBotMentions} bots when anyone in the
						audio addresses them. Start a sentence with “Hey{' '}
						{example.replaceAll('-', ' ')}, can you recap?” Captions can be
						wrong.
					</p>
					<Stack
						gap="xs"
						role="group"
						aria-label="Spoken bot callouts"
						css={{
							maxHeight: 'min(24dvh, 12rem)',
							overflowY: 'auto',
							padding: spacing.xs,
						}}
					>
						{[...bots].map(([handle, actor]) => {
							const selected = settings.voiceTargets.some(
								(target) =>
									target.handle === handle &&
									target.participant_id === actor.id,
							)
							return (
								<label
									key={actor.id}
									css={inlineCss('sm', 'center', 'start', false)}
								>
									<Checkbox
										checked={selected}
										disabled={
											!selected &&
											settings.voiceTargets.length >= maxBotMentions
										}
										onChange={(event) =>
											toggleBot(handle, actor.id, event.currentTarget.checked)
										}
									/>
									<span>
										<bdi>@{handle}</bdi>{' '}
										<bdi css={muted}>{actorDetails(actor)}</bdi>
									</span>
								</label>
							)
						})}
					</Stack>
				</>
			) : null}
		</Stack>
	)
}
