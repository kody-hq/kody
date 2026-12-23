import { expect, test } from 'vitest'
import { chatPaste } from './clipboard.ts'

function clipboard(
	strings: Record<string, string>,
	files: Array<File> = [],
	items = files,
) {
	return {
		files,
		items: items.map((file) => ({ kind: 'file', getAsFile: () => file })),
		getData: (type: string) => strings[type] ?? '',
	} as unknown as DataTransfer
}

test('item-only pastes preserve bytes, order and identical names without duplicating files', () => {
	const files = [new File(['a'], 'image.png'), new File(['b'], 'image.png')]
	for (const list of [[], files.slice(0, 1), files]) {
		const paste = chatPaste(
			clipboard({ 'text/plain': 'caption' }, list, files),
			100,
		)
		expect(paste.files).toHaveLength(2)
		expect(paste.files[0]).toBe(files[0])
		expect(paste.files[1]).toBe(files[1])
		expect(paste.text).toBe('caption')
	}
})

test('ordinary text stays native and rich-only data is preserved as a file', async () => {
	const html = '<table><tr><td>A</td></tr></table>'
	expect(
		chatPaste(clipboard({ 'text/plain': 'A', 'text/html': html }), 1).files,
	).toHaveLength(0)
	const paste = chatPaste(clipboard({ 'text/html': html }), 100)
	expect(paste.files[0]?.type).toBe('text/html')
	expect(await paste.files[0]?.text()).toBe(html)
})

test('oversized text is attached whole and file path metadata stays out of the message', async () => {
	const paste = chatPaste(clipboard({ 'text/plain': 'a😀b' }), 3)
	expect(paste.text).toBe('')
	expect(await paste.files[0]?.text()).toBe('a😀b')
	const files = [new File(['data'], 'notes.csv')]
	for (const text of ['notes.csv', 'file:///private/notes.csv']) {
		expect(chatPaste(clipboard({ 'text/plain': text }, files), 1)).toEqual({
			text: '',
			files,
		})
	}
})
