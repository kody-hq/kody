import { createElement } from 'react'
import { expect, test } from 'vitest'
import { fileStorageQuotaError } from '#universal/file-storage.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { WorkspaceFileMessage } from './workspace-file-message.tsx'

test('a full workspace tells an owner where to fix it', async () => {
	const html = await renderStartPage(
		createElement(WorkspaceFileMessage, {
			message: fileStorageQuotaError,
			onOpenStorage: () => {},
		}),
	)
	expect(html).toContain('role="alert"')
	expect(html).toContain(
		`There isn’t enough space to save this file. Free up space, then try again.`,
	)
	expect(html).toContain('Manage storage')
})

test('a full workspace tells a member who can fix it', async () => {
	const html = await renderStartPage(
		createElement(WorkspaceFileMessage, { message: fileStorageQuotaError }),
	)
	expect(html).toContain(
		`There isn’t enough space to save this file. Ask a workspace owner for more space.`,
	)
	expect(html).not.toContain('Manage storage')
})

test('other failures keep their own message and get no storage step', async () => {
	const html = await renderStartPage(
		createElement(WorkspaceFileMessage, {
			message: 'Could not save. Your draft is still here, try again.',
			onOpenStorage: () => {},
		}),
	)
	expect(html).toContain('role="alert"')
	expect(html).toContain('Could not save. Your draft is still here, try again.')
	expect(html).not.toContain('File storage')
})
