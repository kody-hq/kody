/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import type { ChatSnapshot } from '#universal/kody-chat.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { useResourceLifetime } from '../../lib/primitives.ts'
import { Button } from '../../components/button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import type { ChatSession } from './session.ts'
import { clipped, muted } from './shared.tsx'

/** Leading heartbeat, at most once every three seconds during a draft.
 * Serialize changes so a slow start cannot arrive after its matching idle.
 * These hints must never block a send or surface a draft to the server. */
export function typingSignal(
	session: Pick<ChatSession, 'submit' | 'roomId'>,
	threadId?: number,
) {
	let desired = false
	let sent = false
	let sentAt = 0
	let pending = false
	async function flush() {
		if (
			pending ||
			(sent === desired && (!desired || Date.now() - sentAt < 3_000))
		)
			return
		pending = true
		sent = desired
		sentAt = Date.now()
		try {
			await session.submit({
				type: 'activity',
				room_id: session.roomId,
				state: sent ? 'typing' : 'idle',
				thread_id: threadId,
			})
		} catch {
			// The short lease also clears interrupted connections and closed tabs.
		} finally {
			pending = false
			if (desired !== sent) void flush()
		}
	}
	return (active: boolean) => {
		desired = active
		void flush()
	}
}

/** Reserve exactly one line for the lifetime of the composer, including SSR.
 * A missed socket update must not leave a bot permanently "responding". */
export function ActivityLine({
	snapshot,
	threadId,
	notice,
}: {
	snapshot: Pick<ChatSnapshot, 'self' | 'participants' | 'paused'>
	threadId?: number
	notice?: {
		text: string
		type: 'agent' | 'warning' | 'hint'
		review?: () => void
	}
}) {
	const [now, setNow] = useState(() => Date.now())
	const active = snapshot.paused
		? []
		: snapshot.participants.flatMap(({ actor, activity, stopped }) =>
				actor.id !== snapshot.self.id &&
				!stopped &&
				activity &&
				activity.threadId === threadId &&
				Date.parse(activity.expiresAt) > now
					? [{ actor, activity }]
					: [],
			)
	const expires = Math.min(
		...active.map((item) => Date.parse(item.activity.expiresAt)),
	)
	useResourceLifetime(() => {
		if (!Number.isFinite(expires)) return () => {}
		const timeout = setTimeout(
			() => setNow(Math.max(expires, Date.now())),
			Math.max(0, expires - Date.now()),
		)
		return () => clearTimeout(timeout)
	}, [expires])
	const items = active.map(({ actor, activity }) => {
		const target = activity.sequence ? ' #' + activity.sequence : ''
		const text =
			activity.state === 'typing'
				? 'is typing…'
				: activity.state === 'acknowledged'
					? 'acknowledged' + target
					: 'is preparing a reply' + (target ? ' to' + target : '') + '…'
		return { actor, text }
	})
	const first = items[0]
	return (
		<div
			role="status"
			aria-atomic="true"
			title={
				notice?.text ||
				items.map(({ actor, text }) => actor.name + ' ' + text).join('\n') ||
				undefined
			}
			css={{
				...muted,
				...clipped,
				fontSize: typography.fontSize.xs,
				// Reserve the whole action target even when idle. Reuse the
				// form's vertical gap so suggestions never push the log up.
				height: '1.5rem',
				lineHeight: '1.5rem',
				'@media (any-pointer: coarse)': {
					height: '2.25rem',
					lineHeight: '2.25rem',
				},
				flex: 'none',
				marginBlock: `calc(-1 * ${spacing.sm})`,
				paddingInline: spacing.xs,
			}}
		>
			{notice ? (
				<span
					css={{
						display: 'flex',
						height: '100%',
						gap: spacing.sm,
						alignItems: 'center',
						color:
							notice.type === 'warning'
								? colors.warningText
								: notice.type === 'agent'
									? colors.primaryText
									: colors.textMuted,
					}}
				>
					{notice.type === 'agent' && (
						<span
							aria-label="Agent"
							role="img"
							css={{ display: 'flex', flexShrink: 0 }}
						>
							{renderIcon('robot', { size: '0.9rem' })}
						</span>
					)}
					<bdi css={clipped}>{notice.text}</bdi>
					{notice.review && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onMouseDown={(event) => event.preventDefault()}
							onClick={notice.review}
							css={{
								marginInlineStart: 'auto',
								minHeight: 0,
								height: '100%',
								paddingBlock: 0,
								flexShrink: 0,
								textDecoration: 'underline',
								textUnderlineOffset: '0.16em',
							}}
						>
							Choose again
						</Button>
					)}
				</span>
			) : (
				first && (
					<>
						{first.actor.kind === 'agent' ? (
							<span
								aria-label="Agent"
								role="img"
								css={{ verticalAlign: 'middle', marginInlineEnd: spacing.xs }}
							>
								{renderIcon('robot', { size: '0.9rem' })}
							</span>
						) : null}
						<strong css={{ color: colors.text }}>
							<bdi>{first.actor.name}</bdi>
						</strong>{' '}
						{first.text}
						{items.length > 1 ? ' · +' + (items.length - 1) + ' more' : null}
					</>
				)
			)}
		</div>
	)
}
