import type * as ReactQueryModule from '@tanstack/react-query'
import {
	createElement,
	isValidElement,
	type ReactElement,
	type ReactNode,
} from 'react'
import { expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PermissionDeniedError } from '#universal/permission-denied.ts'

const mocks = vi.hoisted(() => ({
	refetch: vi.fn(),
	useQuery: vi.fn(),
}))

vi.mock('@tanstack/react-query', async (importOriginal) => {
	const actual = await importOriginal<typeof ReactQueryModule>()
	return { ...actual, isServer: false, useQuery: mocks.useQuery }
})

import { PageSection } from './page-section.tsx'

function elementsWithClickHandlers(node: ReactNode) {
	const elements: Array<ReactElement<Record<string, unknown>>> = []
	const visit = (current: ReactNode): void => {
		if (Array.isArray(current)) {
			current.forEach(visit)
			return
		}
		if (!isValidElement(current)) return
		const props = current.props as Record<string, unknown>
		if (typeof props.onClick === 'function') {
			elements.push(current as ReactElement<Record<string, unknown>>)
		}
		visit(props.children as ReactNode)
	}
	visit(node)
	return elements
}

test('the error state keeps its reserved size and Try again refetches', async () => {
	mocks.refetch.mockClear()
	mocks.useQuery.mockReturnValue({
		data: undefined,
		error: new Error('Unavailable'),
		isPending: false,
		isFetching: false,
		refetch: mocks.refetch,
	})
	let element: ReactElement | null | undefined
	function CaptureSection() {
		element = PageSection({
			query: { queryKey: ['billing'] } as never,
			label: 'Billing',
			minBlockSize: '12rem',
			placeholder: createElement('section', null, 'Loading billing'),
			children: () => null,
		})
		return element
	}
	renderToStaticMarkup(createElement(CaptureSection))
	if (!element) throw new Error('Section did not render.')
	const props = element.props as {
		style: { '--min-block-size': string }
		children: ReactNode
	}
	expect(props.style['--min-block-size']).toBe('12rem')
	const retryButton = elementsWithClickHandlers(props.children)[0]
	if (!retryButton) throw new Error('Try again button is missing.')
	await (retryButton.props.onClick as () => void)()
	expect(mocks.refetch).toHaveBeenCalledOnce()
})

test('a rejected refresh hides cached section data while a network failure keeps it visible', () => {
	for (const [error, visible] of [
		[new PermissionDeniedError('Billing access was revoked'), false],
		[new Error('Network unavailable'), true],
	] as const) {
		mocks.useQuery.mockReturnValue({
			data: 'Cached billing detail',
			error,
			isPending: false,
			isFetching: false,
			refetch: mocks.refetch,
		})
		function BillingSection() {
			return PageSection({
				query: { queryKey: ['billing'] } as never,
				label: 'Billing',
				minBlockSize: '12rem',
				placeholder: null,
				children: () => 'Cached billing detail',
			})
		}
		const html = renderToStaticMarkup(createElement(BillingSection))
		expect(html.includes('Cached billing detail')).toBe(visible)
	}
})
