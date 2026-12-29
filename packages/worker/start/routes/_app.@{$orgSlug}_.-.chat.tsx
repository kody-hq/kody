import { createFileRoute, notFound } from '@tanstack/react-router'
import { parseChatFocus } from '#universal/chat-focus.ts'
import { parseUuid } from '#universal/uuid.ts'
import { loadChatPage, listChat } from '#start/server/chat'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { chatInboxQuery } from '../chat-inbox-query.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { useReturnToList } from '../pages/record-navigation.tsx'
import { isInMobileApp } from '../mobile-shell.ts'
import { staticDocumentHead } from '../components/document-head.ts'
import { ChatPage, ChatExperiment } from '../pages/chat.tsx'
import { orderedRooms } from '#universal/chat-order.ts'
import {
	readWorkspaceBadges,
	readRoomOrder,
	roomOrderKey,
} from '../chat-order.ts'
import { phoneAppDrafts } from '../pages/chat/drafts.ts'
import { BroadcastControls, Recording } from '../pages/chat-recordings.tsx'

const badgeQuery = createPageQuery(
	'listChat',
	(
		{ data, signal }: { data: { orgSlug: string }; signal: AbortSignal },
		cache,
	) => {
		return readWorkspaceBadges(cache, data.orgSlug, (order) =>
			listChat({ signal, data: { ...data, order } }),
		)
	},
	{
		staleTime: 0,
		freshAuthorization: true,
		restartPendingReads: true,
	},
)
const pageQuery = createPageQuery('loadChatPage', loadChatPage, {
	freshAuthorization: true,
	restartPendingReads: true,
	staleTime: 5_000,
})

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/chat')({
	validateSearch: (
		search: Record<string, unknown>,
	): { room?: string; focus?: string; left?: string } => ({
		room: parseUuid(search.room),
		left: parseUuid(search.left),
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
	const returnToList = useReturnToList()
	const { left } = Route.useSearch()
	const orderKey = roomOrderKey(actorKey, orgSlug)
	const key = actorKey
		? 'kody.chat.last.' + JSON.stringify([actorKey, orgSlug])
		: null
	// Each cached room includes a copy of the directory. After a write, the
	// destination loader must not reuse an older list or deleted room.
	const invalidateRooms = usePageInvalidation(['loadChatPage', 'listChat'], {
		refetchType: 'none',
		restartPendingReads: true,
	})
	// Badge fan-out never blocks history, the composer or the initial render.
	const directory = usePageQuery({
		...badgeQuery(actorKey, { orgSlug }),
		initialData: { rooms: data.rooms, layout: data.layout },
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
	const { rooms, layout } =
		directory.data && directory.dataUpdatedAt >= dataUpdatedAt
			? directory.data
			: data
	// Leaving keeps read access. Don't automatically rejoin the room on exit.
	const first =
		rooms.find((item) => item.id !== left && item.kind === 'room') ??
		rooms.find((item) => item.id !== left)
	// A background tab refreshing unread counts must not become the last room.
	const active = data.snapshot?.room.id
	useResourceLifetime(() => {
		if (!key || !active || active !== roomId) return () => {}
		const remember = () => {
			try {
				localStorage.setItem(key, active)
			} catch {
				// The directory still works when storage is unavailable.
			}
		}
		if (!document.hidden) remember()
		window.addEventListener('focus', remember)
		return () => window.removeEventListener('focus', remember)
	}, [active, roomId, key])
	useExternalInstanceSync(() => {
		if (roomId || !first) return
		let recent: string | null = null
		try {
			if (key) recent = localStorage.getItem(key)
		} catch {
			// Use the first conversation in display order.
		}
		const target =
			rooms.find((item) => item.id === recent && item.id !== left) ??
			orderedRooms(
				rooms.filter((item) => item.kind === 'room' && item.id !== left),
				readRoomOrder(orderKey),
				layout,
			)[0] ??
			first
		void navigate({
			search: { room: target.id },
			replace: true,
			resetScroll: false,
		})
	}, [roomId, key, orderKey, rooms, layout, first, left, navigate])
	return (
		<ChatPage
			key={actorKey}
			orderKey={orderKey}
			keptDrafts={
				!import.meta.env.SSR && isInMobileApp() && actorKey
					? phoneAppDrafts(queryClient, actorKey)
					: undefined
			}
			onDirectoryChange={invalidateRooms}
			orgSlug={orgSlug}
			roomId={roomId}
			opening={!roomId && !!first}
			focus={focus}
			initialRooms={rooms}
			initialLayout={layout}
			refreshDirectory={async () => {
				await invalidateRooms()
				await refresh({ throwOnError: true })
			}}
			canCreate={data.canCreate}
			canDirect={data.canDirect}
			initialSnapshot={data.snapshot}
			selectRoom={(room, leftRoom) =>
				// The phone app has one list, over every workspace.
				!room && isInMobileApp()
					? void returnToList('/account/chat')
					: void navigate({
							search: { room, left: leftRoom },
							resetScroll: false,
						})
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
