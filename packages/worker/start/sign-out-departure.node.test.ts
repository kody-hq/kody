import { CancelledError, QueryClient } from '@tanstack/react-query'
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	redirect,
} from '@tanstack/react-router'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import { expect, onTestFinished, test, vi } from 'vitest'
import { leaveAfterSignOut, yieldToSignOut } from './sign-out-departure.ts'

test('sign-out owns the next navigation when older reads answer afterwards', async () => {
	vi.stubGlobal('window', new EventTarget())
	onTestFinished(() => void vi.unstubAllGlobals())
	const queryClient = new QueryClient()
	const router = createRouter({
		origin: 'https://kody.test',
		isServer: false,
		history: createMemoryHistory({ initialEntries: ['/'] }),
		routeTree: createRootRoute(),
	})
	setupRouterSsrQueryIntegration({ router, queryClient })
	await router.load()
	// Loading a document is the browser boundary, absent in this Node test.
	const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(undefined)
	let answer!: (error: unknown) => void
	const pending = new Promise<never>((_resolve, reject) => {
		answer = reject
	})
	const signedOut = () =>
		redirect({ href: '/account', reloadDocument: true, replace: true })
	const send = vi.fn(() => pending)
	const read = (key: string) =>
		queryClient.fetchQuery({
			queryKey: [key],
			queryFn: () => yieldToSignOut(send),
			retry: false,
		})

	queryClient.setQueryData(['private'], 'signed-in data')
	const cancelled = read('query in flight').catch((error: unknown) => error)
	const settled = vi.fn()
	void yieldToSignOut(send).then(settled, settled)
	expect(send).toHaveBeenCalledTimes(2)

	const leave = vi.fn(() =>
		expect(queryClient.getQueryCache().getAll()).toEqual([]),
	)
	await leaveAfterSignOut(queryClient, leave)
	expect(leave).toHaveBeenCalledOnce()
	expect(await cancelled).toBeInstanceOf(CancelledError)

	// The old page is still mounted: one read answers and another starts.
	void read('started late').catch(settled)
	answer(signedOut())
	await new Promise((resolve) => setTimeout(resolve))
	expect(send).toHaveBeenCalledTimes(2)
	expect(settled).not.toHaveBeenCalled()
	expect(navigate).not.toHaveBeenCalled()

	// The page has two sign-out controls. A second one keeps the held calls.
	await leaveAfterSignOut(queryClient, () => {})

	// An upload that starts now asks before the page unloads. The person may
	// choose to stay at that prompt, so held calls must settle.
	window.addEventListener('beforeunload', (event) => event.preventDefault())
	window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
	await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(2))
	expect(send).toHaveBeenCalledTimes(3)
})
