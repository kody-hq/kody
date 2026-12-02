import {
	createElement,
	isValidElement,
	type ReactElement,
	type ReactNode,
} from 'react'
import { expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	refetch: vi.fn(),
	useQuery: vi.fn(),
}))

vi.mock('@tanstack/react-query', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@tanstack/react-query')>()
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
	const element = PageSection({
		query: { queryKey: ['billing'] } as never,
		label: 'Billing',
		minBlockSize: '12rem',
		placeholder: createElement('section', null, 'Loading billing'),
		children: () => null,
	})
	const props = element.props as {
		css: { minBlockSize: string }
		children: ReactNode
	}
	expect(props.css.minBlockSize).toBe('12rem')
	const retryButton = elementsWithClickHandlers(props.children)[0]
	if (!retryButton) throw new Error('Try again button is missing.')
	await (retryButton.props.onClick as () => void)()
	expect(mocks.refetch).toHaveBeenCalledOnce()
})
