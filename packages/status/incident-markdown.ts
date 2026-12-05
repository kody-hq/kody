import { escapeHtml } from '@kody-internal/shared/escape-html.ts'

function safeLink(value: string) {
	try {
		const url = new URL(value)
		return url.protocol === 'https:' && !url.username && !url.password
			? url.href
			: null
	} catch {
		return null
	}
}

function inline(text: string) {
	const tokens =
		/\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g
	let html = ''
	let offset = 0
	for (const match of text.matchAll(tokens)) {
		html += escapeHtml(text.slice(offset, match.index))
		const [source, code, strong, emphasis, label, href] = match
		if (code) html += `<code>${escapeHtml(code)}</code>`
		else if (strong) html += `<strong>${escapeHtml(strong)}</strong>`
		else if (emphasis) html += `<em>${escapeHtml(emphasis)}</em>`
		else {
			const url = href ? safeLink(href) : null
			html +=
				url && label
					? `<a href="${escapeHtml(url)}" rel="noopener noreferrer">${escapeHtml(label)}</a>`
					: escapeHtml(source)
		}
		offset = match.index + source.length
	}
	return html + escapeHtml(text.slice(offset))
}

export function renderIncidentMarkdown(markdown: string) {
	return markdown
		.replaceAll('\r\n', '\n')
		.split(/\n[ \t]*\n+/)
		.map((block) => {
			const lines = block.split('\n')
			if (lines.every((line) => /^[-*] /.test(line))) {
				return `<ul>${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join('')}</ul>`
			}
			if (lines.every((line) => /^\d+\. /.test(line))) {
				return `<ol>${lines.map((line) => `<li>${inline(line.replace(/^\d+\. /, ''))}</li>`).join('')}</ol>`
			}
			if (lines.length === 1 && /^#{1,6} /.test(block)) {
				return `<h4>${inline(block.replace(/^#{1,6} /, ''))}</h4>`
			}
			return `<p>${lines.map(inline).join('<br />')}</p>`
		})
		.join('\n')
}
