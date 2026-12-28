import { createFileRoute } from '@tanstack/react-router'
import { chatInboxQuery } from '../chat-inbox-query.ts'
import { staticDocumentHead } from '../components/document-head.ts'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { ChatExperiment } from '../pages/chat.tsx'
import { roomOrderKey } from '../pages/chat/room-order.tsx'
import { ChatInboxPage } from '../pages/chat-inbox.tsx'

export const Route = createFileRoute('/_app/account_/chat')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'account', item: 'chat' },
	},
	context: () => ({ pageQueryInput: {} }),
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			chatInboxQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: staticDocumentHead('accountChat'),
	component: Page,
})

function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const { data, refetch } = usePageQuery({
		...chatInboxQuery(actorKey, pageQueryInput),
		refetchInterval: 20_000,
	})
	if (!data.enabled) return <ChatExperiment />
	return (
		<ChatInboxPage
			key={actorKey}
			orderKey={roomOrderKey(actorKey)}
			inbox={data}
			refresh={async () => void refetch()}
		/>
	)
}
