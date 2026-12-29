import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import {
	canResumeInbox,
	chatInboxQuery,
	inboxPollMs,
} from './chat-inbox-query.ts'

test('only the same live, successful inbox can resume between badge polls', async () => {
	const client = new QueryClient()
	const options = chatInboxQuery('alex', {})
	const key = options.queryKey
	const data = { enabled: true, rooms: [], workspaces: [] }
	expect(canResumeInbox(client, 'alex')).toBe(false)
	client.setQueryData(key, data, { updatedAt: Date.now() - 7000 })
	expect(canResumeInbox(client, 'alex')).toBe(false)
	const observer = new QueryObserver(client, {
		...options,
		refetchOnMount: false,
	})
	const stop = observer.subscribe(() => {})
	try {
		expect(canResumeInbox(client, 'alex')).toBe(true)
		expect(canResumeInbox(client, 'sam')).toBe(false)
		expect(canResumeInbox(client, null)).toBe(false)
		await client.invalidateQueries({ queryKey: key, refetchType: 'none' })
		expect(canResumeInbox(client, 'alex')).toBe(false)
		client.setQueryData(key, data, { updatedAt: Date.now() - inboxPollMs })
		expect(canResumeInbox(client, 'alex')).toBe(false)
		client.setQueryData(key, data)
		await client
			.fetchQuery({
				queryKey: key,
				queryFn: async () => {
					throw new Error('denied')
				},
				retry: false,
				staleTime: 0,
			})
			.catch(() => {})
		expect(canResumeInbox(client, 'alex')).toBe(false)
	} finally {
		stop()
		client.clear()
	}
})
