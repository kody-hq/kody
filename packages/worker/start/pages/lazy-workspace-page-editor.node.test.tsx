import { createElement } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { expect, onTestFinished, test, vi } from 'vitest'
import { FileRoomClient } from './file-room-client.ts'

vi.mock('#start/server/file-collaboration', () => ({
	sendFileComment: vi.fn(),
	readFileCollaboration: vi.fn(),
	readFileThreadComments: vi.fn(),
}))

const mocks = vi.hoisted(() => ({
	loaded: 0,
	receivedProps: undefined as Record<string, unknown> | undefined,
}))

vi.mock('./workspace-page-editor.tsx', () => {
	mocks.loaded += 1
	return {
		WorkspacePageEditor: (props: Record<string, unknown>) => {
			mocks.receivedProps = props
			return createElement('div', {
				'data-testid': 'mock-page-editor',
				'data-page-id': props.pageId,
				'data-has-collaboration': String(Boolean(props.collaboration)),
			})
		},
	}
})

async function renderStream(element: React.ReactElement) {
	const stream = await renderToReadableStream(element)
	await stream.allReady
	return new Response(stream).text()
}

test('lazy-workspace-page-editor defers loading until rendered and forwards collaboration props', async () => {
	const { WorkspacePageEditor } =
		await import('./lazy-workspace-page-editor.tsx')
	expect(mocks.loaded).toBe(0)

	const collaboration = new FileRoomClient('team', 'page-1', 'author')
	onTestFinished(() => collaboration.dispose())
	const onChange = vi.fn()
	const onSelectThread = vi.fn()
	const onComment = vi.fn()
	const renderFile = () => null

	const html = await renderStream(
		createElement(WorkspacePageEditor, {
			pageId: 'page-1',
			orgSlug: 'team',
			content: '{"blocks":[]}',
			collaboration,
			onChange,
			onSelectThread,
			onComment,
			files: [],
			renderFile,
		}),
	)

	expect(mocks.loaded).toBe(1)
	expect(html).toContain('data-testid="mock-page-editor"')
	expect(html).toContain('data-page-id="page-1"')
	expect(html).toContain('data-has-collaboration="true"')
	expect(mocks.receivedProps).toMatchObject({
		pageId: 'page-1',
		orgSlug: 'team',
		content: '{"blocks":[]}',
		collaboration,
		onChange,
		onSelectThread,
		onComment,
		files: [],
		renderFile,
	})
})
