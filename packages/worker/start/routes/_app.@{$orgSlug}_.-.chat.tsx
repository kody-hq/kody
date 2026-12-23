import { createFileRoute, notFound } from '@tanstack/react-router'
import { parseChatFocus } from '#universal/chat-focus.ts'
import { parseUuid } from '#universal/uuid.ts'
import { loadChatPage, listChat } from '#start/server/chat'
import { useResourceLifetime } from '../lib/primitives.ts'
import { chatInboxQuery } from '../chat-inbox-query.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { isInMobileApp } from '../mobile-shell.ts'
import { staticDocumentHead } from '../components/document-head.ts'
import { ChatPage, ChatExperiment } from '../pages/chat.tsx'
import { phoneAppDrafts } from '../pages/chat/drafts.ts'
import { BroadcastControls, Recording } from '../pages/chat-recordings.tsx'

const badgeQuery = createPageQuery('listChat', listChat, {
	staleTime: 0,
	freshAuthorization: true,
	restartPendingReads: true,
})
const pageQuery = createPageQuery('loadChatPage', loadChatPage, {
	freshAuthorization: true,
	restartPendingReads: true,
	staleTime: 5_000,
})

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/chat')({
	validateSearch: (
		search: Record<string, unknown>,
	): { room?: string; focus?: string } => ({
		room: parseUuid(search.room),
		focus:
			typeof search.focus === 'string' && parseChatFocus(search.focus)
				? search.focus
				: undefined,
	}),
	loaderDeps: ({ search }) => ({ roomId: search.room, focus: search.focus }),
	beforeLoad: ({ params, search }) => {
		if (!params.orgSlug) throw notFound()
		return {
			pageQueryInput: {
				orgSlug: params.orgSlug,
				roomId: search.room,
				focus: search.room ? search.focus : undefined,
			},
		}
	},
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: { section: 'chat' },
		navigation: { rail: 'workspace', item: 'chat' },
		orgScope: { section: 'chat' },
	},
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	// Reading and posting here changed the inbox's previews and unread counts.
	onLeave: ({ context }) =>
		void context.queryClient.invalidateQueries({
			queryKey: chatInboxQuery(context.actorKey, {}).queryKey,
		}),
	head: staticDocumentHead('orgChat'),
	component: Page,
})

function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const { data, dataUpdatedAt } = usePageQuery(
		pageQuery(actorKey, pageQueryInput),
	)
	if (!data.enabled) return <ChatExperiment />
	return <EnabledChat data={data} dataUpdatedAt={dataUpdatedAt} />
}

function EnabledChat({
	data,
	dataUpdatedAt,
}: {
	data: Awaited<ReturnType<typeof loadChatPage>>
	dataUpdatedAt: number
}) {
	const { actorKey, pageQueryInput, queryClient } = Route.useRouteContext()
	const { orgSlug, roomId, focus } = pageQueryInput
	const navigate = Route.useNavigate()
	// Each cached room includes a copy of the directory. After a write, the
	// destination loader must not reuse an older list or deleted room.
	const invalidateRooms = usePageInvalidation(['loadChatPage', 'listChat'], {
		refetchType: 'none',
		restartPendingReads: true,
	})
	// Badge fan-out never blocks history, the composer or the initial render.
	const directory = usePageQuery({
		...badgeQuery(actorKey, { orgSlug }),
		initialData: { rooms: data.rooms },
		initialDataUpdatedAt: dataUpdatedAt,
		refetchInterval: 30_000,
	})
	// Refresh badges promptly for a burst of pushes without creating a
	// second poller or trusting notification data as a source of counts.
	const refresh = directory.refetch
	useResourceLifetime(() => {
		const worker = navigator.serviceWorker
		let timer: ReturnType<typeof setTimeout> | undefined
		function receive(event: MessageEvent) {
			if (
				event.data?.type !== 'chat-notifications-changed' ||
				document.hidden ||
				timer !== undefined
			)
				return
			timer = setTimeout(() => {
				timer = undefined
				if (!document.hidden) void refresh({ cancelRefetch: false })
			}, 1000)
		}
		worker?.addEventListener('message', receive)
		return () => {
			clearTimeout(timer)
			worker?.removeEventListener('message', receive)
		}
	}, [refresh])
	return (
		<ChatPage
			key={actorKey}
			keptDrafts={
				!import.meta.env.SSR && isInMobileApp() && actorKey
					? phoneAppDrafts(queryClient, actorKey)
					: undefined
			}
			onDirectoryChange={invalidateRooms}
			orgSlug={orgSlug}
			roomId={roomId}
			focus={focus}
			initialRooms={
				directory.data && directory.dataUpdatedAt >= dataUpdatedAt
					? directory.data.rooms
					: data.rooms
			}
			canCreate={data.canCreate}
			canDirect={data.canDirect}
			initialSnapshot={data.snapshot}
			selectRoom={(room) =>
				// The phone app has one list, over every workspace.
				!room && isInMobileApp()
					? void navigate({ to: '/account/chat' })
					: void navigate({ search: { room }, resetScroll: false })
			}
			liveControls={(snapshot) => <BroadcastControls snapshot={snapshot} />}
			renderRecording={(event, room, transcript, compact) => (
				<Recording
					room={room}
					event={event}
					transcript={transcript}
					compact={compact}
				/>
			)}
		/>
	)
}
