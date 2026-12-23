/** @jsxImportSource @emotion/react */
import { useState, useSyncExternalStore } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { routes } from '#universal/routes.ts'
import {
	dismissAlert,
	recentAlerts,
	subscribeAlerts,
	type MobileAlert,
} from '../mobile-alerts.ts'
import { chatInboxQuery } from '../chat-inbox-query.ts'
import { readChatPage } from '../pages/chat/read.ts'
import { performChatAction } from '../pages/chat/session.ts'
import { muted, ChatError, useChatTask } from '../pages/chat/shared.tsx'
import { Button } from './button.tsx'
import { Dialog, DialogActions } from './dialog.tsx'
import { Textarea } from './input.tsx'
import { Stack } from './layout.tsx'
import { NotificationRow } from './notification-row.tsx'

export function MobileAlertPanel({
	person,
	initial,
	close,
}: {
	person: string
	initial?: MobileAlert
	close: () => void
}) {
	const alerts = useSyncExternalStore(subscribeAlerts, () =>
		recentAlerts(person),
	)
	const [reply, setReply] = useState(initial)
	const navigate = useNavigate()
	function open(item: MobileAlert) {
		dismissAlert(item)
		close()
		void navigate({ href: item.href })
	}
	return (
		<Dialog
			open
			placement="bottom"
			title={reply ? 'Quick reply' : 'Recent alerts'}
			onClose={close}
			dismissOnOutsideClick={!reply}
		>
			{reply ? (
				<QuickReply
					person={person}
					item={reply}
					open={() => open(reply)}
					done={close}
				/>
			) : (
				<Stack gap="sm">
					{!alerts.length ? (
						<p css={muted}>No alerts since you opened Kody.</p>
					) : null}
					{alerts.map((item) => (
						<NotificationRow
							key={item.id}
							title={item.title}
							body={item.body}
							open={() => open(item)}
							reply={item.chat?.sequence ? () => setReply(item) : undefined}
							dismiss={() => dismissAlert(item)}
						/>
					))}
					<DialogActions>
						<Button
							variant="ghost"
							size="sm"
							href={routes.accountNotifications.href()}
							onClick={close}
						>
							Settings
						</Button>
						{alerts.length ? (
							<Button variant="ghost" size="sm" onClick={() => dismissAlert()}>
								Clear all
							</Button>
						) : null}
						<Button variant="ghost" size="sm" onClick={close}>
							Done
						</Button>
					</DialogActions>
				</Stack>
			)}
		</Dialog>
	)
}

function QuickReply({
	person,
	item,
	open,
	done,
}: {
	person: string
	item: MobileAlert
	open: () => void
	done: () => void
}) {
	const { room, sequence, orgSlug, thread } = item.chat!
	const client = useQueryClient()
	const task = useChatTask()
	const [text, setText] = useState('')
	const [receipt, setReceipt] = useState(() => crypto.randomUUID())
	const { data, error } = useQuery({
		queryKey: ['mobile-alert-reply', person, item.href],
		queryFn: ({ signal }) =>
			readChatPage(
				{ orgSlug, room_id: room, after: sequence! - 1, limit: 1 },
				signal,
			),
		retry: false,
		gcTime: 0,
	})
	const message = data?.events[0]
	const valid =
		message?.type === 'message' &&
		message.sequence === sequence &&
		message.threadId === thread &&
		!message.deleted
	const allowed =
		valid &&
		!data?.paused &&
		(thread ? data?.room.actions.includes('thread') : data?.room.canWrite)
	return (
		<Stack gap="sm">
			{valid ? (
				<>
					<strong>
						{message.actor.name} · {data?.room.name}
					</strong>
					<span
						css={{
							...muted,
							whiteSpace: 'pre-wrap',
							overflowWrap: 'anywhere',
							maxHeight: '24vh',
							overflow: 'auto',
						}}
					>
						{message.text || message.attachments[0]?.name}
					</span>
				</>
			) : data || error ? (
				<ChatError message="This message is unavailable." />
			) : (
				<span role="status">Loading message…</span>
			)}
			{allowed ? (
				<Textarea
					aria-label="Quick reply"
					maxLength={16000}
					rows={2}
					css={{ fieldSizing: 'content', maxHeight: '25dvh', fontSize: '1rem' }}
					value={text}
					readOnly={task.pending}
					onChange={(e) => {
						setText(e.target.value)
						setReceipt(crypto.randomUUID())
					}}
				/>
			) : null}
			{task.error ? <ChatError message={task.error} /> : null}
			<DialogActions>
				<Button
					variant="ghost"
					size="sm"
					disabled={task.pending}
					onClick={done}
				>
					Cancel
				</Button>
				<Button
					variant="ghost"
					size="sm"
					disabled={task.pending}
					onClick={open}
				>
					Open chat
				</Button>
				{allowed ? (
					<Button
						size="sm"
						pending={task.pending}
						disabled={!text.trim()}
						onClick={() =>
							void task.run(async () => {
								await performChatAction(orgSlug, {
									type: 'send',
									room_id: room,
									thread_id: thread,
									reply_to: sequence,
									client_id: receipt,
									text: text.trim(),
								})
								dismissAlert(item)
								done()
								await performChatAction(orgSlug, {
									type: 'seen',
									room_id: room,
									sequence: sequence!,
								}).catch(() => {})
								void client.invalidateQueries({
									queryKey: chatInboxQuery(person, {}).queryKey,
								})
							})
						}
					>
						Send
					</Button>
				) : null}
			</DialogActions>
		</Stack>
	)
}
