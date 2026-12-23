// Only use the payload of the user's paste. Never fetch URLs or read the
// system clipboard later, after focus may have moved to another conversation.
const formats = [
	['text/csv', 'csv'],
	['application/json', 'json'],
	['text/markdown', 'md'],
	['image/svg+xml', 'svg'],
	['text/rtf', 'rtf'],
	['application/rtf', 'rtf'],
	['text/html', 'html'],
] as const

export function chatPaste(data: DataTransfer, available: number) {
	// These lists normally describe the same files. Some WebViews expose
	// only the item handles. Keep distinct files even if their names match.
	const files = Array.from(data.files)
	const items = Array.from(data.items ?? []).filter(
		(item) => item.kind === 'file',
	)
	if (items.length > files.length) {
		const extracted = items
			.map((item) => item.getAsFile())
			.filter((file) => file !== null)
		if (extracted.length > files.length)
			files.splice(0, files.length, ...extracted)
	}
	let text = data.getData('text/plain').replace(/\r\n?/g, '\n')
	if (
		files.length &&
		(text === files.map((file) => file.name).join('\n') ||
			/^file:\/\//i.test(text))
	)
		text = ''
	if (text.length > available) {
		files.push(new File([text], 'pasted-text.txt', { type: 'text/plain' }))
		text = ''
	}
	// Rich copies often include several representations of the same content.
	// Keep normal text paste native and only use rich data when it's all we have.
	if (!files.length && !text) {
		for (const [type, extension] of formats) {
			const content = data.getData(type)
			if (!content) continue
			files.push(new File([content], 'pasted-content.' + extension, { type }))
			break
		}
	}
	return { files, text }
}
