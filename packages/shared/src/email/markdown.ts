import type { BlockNode, InlineNode } from '@tanstack/markdown'
import { parseMarkdown } from '@tanstack/markdown/parser'
import { escapeHtml } from '../escape-html.ts'
import {
	bodyStyle,
	codeStyle,
	colors,
	displayFontStack,
	monoFontStack,
	quoteStyle,
} from './styles.ts'

type RenderedMarkdown = { html: string; text: string }

export function safeEmailHttpsUrl(value: string): string | null {
	if (!/^https:\/\/[^/@\s\\?#]+(?=[/?#]|$)/i.test(value)) return null
	try {
		const url = new URL(value)
		return url.protocol === 'https:' && !url.username && !url.password
			? url.href
			: null
	} catch {
		return null
	}
}

function literal(text: string): RenderedMarkdown {
	return { html: escapeHtml(text), text }
}

function joinContent(
	parts: Array<RenderedMarkdown>,
	separator = '',
): RenderedMarkdown {
	return {
		html: parts.map((part) => part.html).join(separator ? '\n' : ''),
		text: parts.map((part) => part.text).join(separator),
	}
}

function inline(node: InlineNode): RenderedMarkdown {
	switch (node.type) {
		case 'text':
		case 'inlineHtml':
			return literal(node.value)
		case 'inlineCode':
			return {
				html: `<code style="font-family: ${monoFontStack};">${escapeHtml(node.value)}</code>`,
				text: node.value,
			}
		case 'strong':
		case 'emphasis':
		case 'strike': {
			const child = joinContent(node.children.map(inline))
			const tag =
				node.type === 'emphasis'
					? 'em'
					: node.type === 'strike'
						? 's'
						: 'strong'
			return { html: `<${tag}>${child.html}</${tag}>`, text: child.text }
		}
		case 'link': {
			const label = joinContent(node.children.map(inline))
			const href = safeEmailHttpsUrl(node.href)
			if (!href) return label
			return {
				html: `<a href="${escapeHtml(href)}" class="kody-link" style="color: ${colors.accent}; text-decoration: underline;">${label.html}</a>`,
				text: label.text === href ? href : `${label.text} (${href})`,
			}
		}
		case 'image':
			return literal(node.alt)
		case 'break':
			return { html: '<br />', text: '\n' }
		case 'footnoteReference':
			return literal(`[${node.number}]`)
		case 'inlineComponent':
			return joinContent(node.children.map(inline))
	}
}

function indentLines(value: string, prefix: string) {
	return value.replaceAll('\n', `\n${prefix}`)
}

function block(node: BlockNode): RenderedMarkdown {
	switch (node.type) {
		case 'heading': {
			const child = joinContent(node.children.map(inline))
			const tag = `h${node.depth}`
			const size = node.depth === 1 ? 24 : node.depth === 2 ? 20 : 18
			return {
				html: `<${tag} class="kody-text" style="margin: 0 0 12px; font-family: ${displayFontStack}; font-size: ${size}px; line-height: 1.25; color: ${colors.text};">${child.html}</${tag}>`,
				text: child.text,
			}
		}
		case 'paragraph': {
			const child = joinContent(node.children.map(inline))
			return {
				html: `<p class="kody-text" style="${bodyStyle}">${child.html}</p>`,
				text: child.text,
			}
		}
		case 'code':
			return {
				html: `<pre class="kody-text kody-code" style="${codeStyle}"><code>${escapeHtml(node.value)}</code></pre>`,
				text: node.value,
			}
		case 'list': {
			const tag = node.ordered ? 'ol' : 'ul'
			const start = node.start ?? 1
			const items = node.items.map((item, index) => {
				const child = joinContent(
					item.children.map((entry) =>
						entry.type === 'paragraph' && !node.loose
							? joinContent(entry.children.map(inline))
							: block(entry),
					),
					'\n',
				)
				const marker = node.ordered ? `${start + index}. ` : '- '
				return {
					html: `<li>${child.html}</li>`,
					text: marker + indentLines(child.text, ' '.repeat(marker.length)),
				}
			})
			const joined = joinContent(items, '\n')
			return {
				html: `<${tag}${node.ordered && start !== 1 ? ` start="${start}"` : ''} class="kody-text" style="${bodyStyle} padding-left: 24px;">${joined.html}</${tag}>`,
				text: joined.text,
			}
		}
		case 'blockquote': {
			const child = renderBlocks(node.children)
			return {
				html: `<blockquote class="kody-text" style="${quoteStyle}">${child.html}</blockquote>`,
				text: '> ' + indentLines(child.text, '> '),
			}
		}
		case 'thematicBreak':
			return {
				html: `<hr class="kody-rule" style="border: 0; border-top: 1px solid ${colors.border}; margin: 0 0 16px;" />`,
				text: '--------',
			}
		case 'html':
			return {
				html: `<p class="kody-text" style="${bodyStyle} white-space: pre-wrap;">${escapeHtml(node.value)}</p>`,
				text: node.value,
			}
		case 'table':
			return joinContent(
				[node.header, ...node.rows].map((row) =>
					joinContent(
						row.map((cell) =>
							block({ type: 'paragraph', children: cell.children }),
						),
						' | ',
					),
				),
				'\n',
			)
		case 'footnotes':
			return joinContent(
				node.items.map((item) => renderBlocks(item.children)),
				'\n\n',
			)
		case 'callout':
		case 'component':
			return renderBlocks(node.children)
	}
}

function renderBlocks(nodes: Array<BlockNode>) {
	return joinContent(nodes.map(block), '\n\n')
}

export function renderEmailMarkdown(markdown: string): RenderedMarkdown {
	return renderBlocks(
		parseMarkdown(markdown, {
			allowHtml: true,
			frontmatter: false,
			urlTransform: (url) => url,
		}).children,
	)
}
