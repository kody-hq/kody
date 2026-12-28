import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { createElement } from 'react'
import { invalidatePageResources } from '../page-invalidation-cache.ts'
import { expect, test } from 'vitest'
import type { AdminCodemodRunListItem } from '#universal/loader-data.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { runAndRefreshCodemods } from './admin-codemod-reconciliation.ts'
import {
	RunHistoryPanel,
	CodemodRunDetail,
} from './admin-codemods-sections.tsx'

test('a rejected step waits for the run ledger refresh before releasing the caller', async () => {
	const events: Array<string> = []
	let finishRefresh!: () => void
	const refreshing = new Promise<void>((resolve) => {
		finishRefresh = resolve
	})
	const result = runAndRefreshCodemods(
		async () => {
			throw new Error('Second step failed')
		},
		async () => {
			events.push('refreshing')
			await refreshing
			events.push('refreshed')
		},
	).then((outcome) => {
		events.push('settled')
		return outcome
	})
	await Promise.resolve()
	expect(events).toEqual(['refreshing'])
	finishRefresh()
	await expect(result).resolves.toEqual({
		status: 'error',
		message: 'Second step failed',
	})
	expect(events).toEqual(['refreshing', 'refreshed', 'settled'])
})

test('a failed refresh retains the step error and does not issue another refresh', async () => {
	let attempts = 0
	const result = await runAndRefreshCodemods(
		async () => {
			throw new Error('Lost the page response.')
		},
		async () => {
			attempts++
			throw new Error('Offline')
		},
	)
	expect(attempts).toBe(1)
	expect(result?.status).toBe('error')
	expect(result?.message).toContain('Lost the page response.')
	expect(result?.message).toContain('Reload before retrying.')
})

test('history errors are reported inside the selected run until a successful retry', async () => {
	const run: AdminCodemodRunListItem = {
		id: 'earlier-run',
		codemodId: 'rewrite',
		mode: 'scan',
		status: 'failed',
		scopeUserId: null,
		initiatedByUserId: 'admin',
		filtersJson: '{}',
		revertOfRunId: null,
		createdAt: '2026-02-01T00:00:00Z',
		updatedAt: '2026-02-01T00:00:00Z',
	}
	const history = (refreshFailed = false) =>
		renderStartPage(
			createElement(RunHistoryPanel, {
				runs: [run],
				refreshFailed,
				currentHref: '/admin/codemods',
				canMutate: true,
				isRevertConfirmActive: () => false,
				getDestructiveButtonProps: () => ({}),
				onRevert() {},
			}),
		)
	const list = await history()
	expect(list).toContain('href="/admin/codemods?runId=earlier-run"')
	expect(list).not.toContain('No items for this run.')
	const details = (error: string | null) =>
		renderStartPage(
			createElement(CodemodRunDetail, { runId: run.id }),
			'/admin/codemods?runId=earlier-run',
			null,
			(client) => {
				const queryKey = ['admin-codemod-items', null, run.id]
				if (error) {
					const query = client.getQueryCache().build(client, { queryKey })
					query.setState({ status: 'error', error: new Error(error) })
				} else
					client.setQueryData(queryKey, {
						pages: [{ run, items: [], nextAfterId: null }],
						pageParams: [null],
					})
			},
		)
	const failure = await details('Unable to read the earlier run.')
	expect(failure).toContain('role="alert"')
	expect(failure).toContain('Unable to read the earlier run.')
	expect(failure).not.toContain('No items for this run.')
	const success = await details(null)
	expect(success).toContain('No items for this run.')
	expect(success).not.toContain('Unable to read the earlier run.')

	// A background refetch can fail while invalidateQueries still resolves
	// with the previous data in cache. Check the subscribed query state.
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: Infinity, retry: false } },
	})
	const queryKey = [
		'page',
		'admin',
		'loadAdminCodemods',
		{ returnTo: '/admin/codemods' },
	]
	client.setQueryData(queryKey, [run])
	let offline = true
	const observer = new QueryObserver(client, {
		queryKey,
		queryFn: async () => {
			if (offline) throw new Error('Offline')
			return [run]
		},
	})
	const unsubscribe = observer.subscribe(() => {})
	try {
		const refresh = () =>
			invalidatePageResources(client, 'admin', ['loadAdminCodemods'])
		await runAndRefreshCodemods(
			async () => ({ status: 'complete', message: 'Done' }),
			refresh,
		)
		const stale = observer.getCurrentResult()
		expect(stale.data).toEqual([run])
		const warning = await history(stale.isRefetchError)
		expect(warning).toContain('role="alert"')
		expect(warning).toContain('Run history may be out of date.')
		offline = false
		await refresh()
		expect(
			await history(observer.getCurrentResult().isRefetchError),
		).not.toContain('Run history may be out of date.')
	} finally {
		unsubscribe()
		client.clear()
	}
})
