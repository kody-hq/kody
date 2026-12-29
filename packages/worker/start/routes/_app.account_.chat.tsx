import { useInboxRooms } from '../chat-inbox-live.ts'
import { createFileRoute } from '@tanstack/react-router'
import { isInMobileApp } from '../mobile-shell.ts'
import { canResumeInbox, chatInboxQuery } from '../chat-inbox-query.ts'
import { staticDocumentHead } from '../components/document-head.ts'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { ChatExperiment } from '../pages/chat.tsx'
import { roomOrderKey } from '../chat-order.ts'
import { ChatInboxPage, PendingChatInbox } from '../pages/chat-inbox.tsx'

export const Route = createFileRoute('/_app/account_/chat')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'account', item: 'chat' },
	},
	context: () => ({ pageQueryInput: {} }),
	loader: ({ context, preload }) => {
		if (
			typeof document !== 'undefined' &&
			isInMobileApp() &&
			canResumeInbox(context.queryClient, context.actorKey)
		)
			return
		return loadPageQuery(
			context.queryClient,
			chatInboxQuery(context.actorKey, context.pageQueryInput),
			preload,
		)
	},
	head: staticDocumentHead('accountChat'),
	pendingComponent: PendingPage,
	component: Page,
})

// Router can present the pending boundary before even a synchronous loader
// commits. Use the same inbox in that render when the badge query is live.
function PendingPage() {
	const { queryClient, actorKey } = Route.useRouteContext()
	return typeof document !== 'undefined' &&
		isInMobileApp() &&
		canResumeInbox(queryClient, actorKey) ? (
		<Inbox pending />
	) : (
		<PendingChatInbox />
	)
}

function Page() {
	return <Inbox pending={false} />
}

function Inbox({ pending }: { pending: boolean }) {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const { data, refetch } = usePageQuery({
		...chatInboxQuery(actorKey, pageQueryInput),
		// Let the committed observer own the background read.
		refetchOnMount: !pending,
		// The phone's persistent badge observer already reconciles missed events.
		refetchInterval:
			typeof document !== 'undefined' && isInMobileApp() ? false : 20_000,
	})
	const rooms = useInboxRooms(actorKey, data.rooms)
	if (!data.enabled) return <ChatExperiment />
	return (
		<ChatInboxPage
			key={actorKey}
			orderKey={roomOrderKey(actorKey)}
			inbox={{ ...data, rooms }}
			refresh={async () => void refetch()}
		/>
	)
}
