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

type PreviewBudget = {
	remaining: number
	linePrefixLength: number
	truncated: false | 'content' | 'structure'
}

function clipText(text: string, budget?: PreviewBudget): string {
	if (!budget) return text
	let end = 0
	for (const character of text) {
		const cost = character === '\n' ? 1 + budget.linePrefixLength : 1
		if (cost > budget.remaining) {
			budget.truncated = 'content'
			return text.slice(0, end).trimEnd() + '…'
		}
		budget.remaining -= cost
		end += character.length
	}
	return text
}

function chargeStructure(text: string, budget?: PreviewBudget) {
	if (!budget) return true
	clipText(text, budget)
	if (!budget.truncated) return true
	budget.truncated = 'structure'
	return false
}

function withLinePrefix(
	length: number,
	budget: PreviewBudget | undefined,
	render: () => RenderedMarkdown,
) {
	if (!budget) return render()
	budget.linePrefixLength += length
	const child = render()
	budget.linePrefixLength -= length
	return child
}

function renderNodes<T>(
	nodes: Array<T>,
	budget: PreviewBudget | undefined,
	render: (node: T, index: number) => RenderedMarkdown,
	separator = '',
	hasLeadingContent = false,
): Array<RenderedMarkdown> {
	const rendered: Array<RenderedMarkdown> = []
	for (const [index, node] of nodes.entries()) {
		if (budget?.truncated) break
		if (
			(index > 0 || hasLeadingContent) &&
			!chargeStructure(separator, budget)
		) {
			break
		}
		rendered.push(render(node, index))
	}
	return rendered
}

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

function renderInlines(nodes: Array<InlineNode>, budget?: PreviewBudget) {
	return joinContent(renderNodes(nodes, budget, (node) => inline(node, budget)))
}

function inline(node: InlineNode, budget?: PreviewBudget): RenderedMarkdown {
	switch (node.type) {
		case 'text':
		case 'inlineHtml':
			return literal(clipText(node.value, budget))
		case 'inlineCode': {
			const text = clipText(node.value, budget)
			return {
				html: `<code style="font-family: ${monoFontStack};">${escapeHtml(text)}</code>`,
				text,
			}
		}
		case 'strong':
		case 'emphasis':
		case 'strike': {
			const child = renderInlines(node.children, budget)
			const tag =
				node.type === 'emphasis'
					? 'em'
					: node.type === 'strike'
						? 's'
						: 'strong'
			return { html: `<${tag}>${child.html}</${tag}>`, text: child.text }
		}
		case 'link': {
			const label = renderInlines(node.children, budget)
			const href = safeEmailHttpsUrl(node.href)
			if (!href || budget?.truncated) return label
			const escapedHref = escapeHtml(href)
			const showDestination = label.text !== href
			if (showDestination && budget) {
				const destination = Array.from(href).length + 3
				if (destination > budget.remaining) {
					budget.truncated = 'content'
					return joinContent([label, literal('…')])
				}
				budget.remaining -= destination
			}
			return {
				html: `<a href="${escapedHref}" class="kody-link" style="color: ${colors.accent}; text-decoration: underline;">${label.html}</a>${showDestination ? ` (<bdi dir="ltr">${escapedHref}</bdi>)` : ''}`,
				text: showDestination ? `${label.text} (${href})` : href,
			}
		}
		case 'image':
			return literal(clipText(node.alt, budget))
		case 'break': {
			const text = clipText('\n', budget)
			return text === '\n' ? { html: '<br />', text } : literal(text)
		}
		case 'footnoteReference':
			return literal(clipText(`[${node.number}]`, budget))
		case 'inlineComponent':
			return renderInlines(node.children, budget)
	}
}

function indentLines(value: string, prefix: string) {
	return value.replaceAll('\n', `\n${prefix}`)
}

function paragraph(child: RenderedMarkdown): RenderedMarkdown {
	return {
		html: `<p class="kody-text" style="${bodyStyle}">${child.html}</p>`,
		text: child.text,
	}
}

function block(node: BlockNode, budget?: PreviewBudget): RenderedMarkdown {
	switch (node.type) {
		case 'heading': {
			const child = renderInlines(node.children, budget)
			const tag = `h${node.depth}`
			const size = node.depth === 1 ? 24 : node.depth === 2 ? 20 : 18
			return {
				html: `<${tag} class="kody-text" style="margin: 0 0 12px; font-family: ${displayFontStack}; font-size: ${size}px; line-height: 1.25; color: ${colors.text};">${child.html}</${tag}>`,
				text: child.text,
			}
		}
		case 'paragraph':
			return paragraph(renderInlines(node.children, budget))
		case 'code': {
			const text = clipText(node.value, budget)
			return {
				html: `<pre class="kody-text kody-code" style="${codeStyle}"><code>${escapeHtml(text)}</code></pre>`,
				text,
			}
		}
		case 'list': {
			const tag = node.ordered ? 'ol' : 'ul'
			const start = node.start ?? 1
			const items = renderNodes(
				node.items,
				budget,
				(item, index) => {
					const marker = node.ordered ? `${start + index}. ` : '- '
					const task =
						typeof item.checked === 'boolean'
							? `[${item.checked ? 'x' : ' '}] `
							: ''
					if (!chargeStructure(marker + task, budget)) return literal('')
					const renderEntry = (entry: BlockNode, entryIndex: number) => {
						const taskMarker = entryIndex === 0 ? task : ''
						if (entry.type === 'paragraph') {
							const content = joinContent([
								literal(taskMarker),
								renderInlines(entry.children, budget),
							])
							return node.loose ? paragraph(content) : content
						}
						return joinContent([literal(taskMarker), block(entry, budget)])
					}
					const child = withLinePrefix(marker.length, budget, () =>
						joinContent(
							renderNodes(item.children, budget, renderEntry, '\n'),
							'\n',
						),
					)
					return {
						html: `<li>${child.html}</li>`,
						text: marker + indentLines(child.text, ' '.repeat(marker.length)),
					}
				},
				'\n',
			)
			const joined = joinContent(items, '\n')
			return {
				html: `<${tag}${node.ordered && start !== 1 ? ` start="${start}"` : ''} class="kody-text" style="${bodyStyle} padding-left: 24px;">${joined.html}</${tag}>`,
				text: joined.text,
			}
		}
		case 'blockquote': {
			if (!chargeStructure('> ', budget)) return literal('')
			const child = withLinePrefix(2, budget, () =>
				renderBlocks(node.children, budget),
			)
			return {
				html: `<blockquote class="kody-text" style="${quoteStyle}">${child.html}</blockquote>`,
				text: '> ' + indentLines(child.text, '> '),
			}
		}
		case 'thematicBreak': {
			const text = clipText('--------', budget)
			if (budget?.truncated) return paragraph(literal('…'))
			return {
				html: `<hr class="kody-rule" style="border: 0; border-top: 1px solid ${colors.border}; margin: 0 0 16px;" />`,
				text,
			}
		}
		case 'html': {
			const text = clipText(node.value, budget)
			return {
				html: `<p class="kody-text" style="${bodyStyle} white-space: pre-wrap;">${escapeHtml(text)}</p>`,
				text,
			}
		}
		case 'table': {
			const row = (cells: typeof node.header, tag: 'th' | 'td') => {
				const rendered = renderNodes(
					cells,
					budget,
					(cell, index) => {
						if (!cell.children.length && !chargeStructure(' ', budget)) {
							return literal('')
						}
						const child = renderInlines(cell.children, budget)
						const align = node.align[index] ?? 'left'
						return {
							html: `<${tag}${tag === 'th' ? ' scope="col"' : ''} class="kody-rule" style="border: 1px solid ${colors.border}; padding: 8px 12px; text-align: ${align}; vertical-align: top;">${child.html}</${tag}>`,
							text: child.text,
						}
					},
					' | ',
				)
				return {
					html: `<tr>${rendered.map((cell) => cell.html).join('')}</tr>`,
					text: rendered.map((cell) => cell.text).join(' | '),
				}
			}
			const rows = renderNodes(
				[node.header, ...node.rows],
				budget,
				(cells, index) => row(cells, index === 0 ? 'th' : 'td'),
				'\n',
			)
			const [header, ...body] = rows
			return {
				html: `<table class="kody-text" style="${bodyStyle} width: 100%; border-collapse: collapse;"><thead>${header?.html ?? ''}</thead><tbody>${joinContent(body, '\n').html}</tbody></table>`,
				text: joinContent(rows, '\n').text,
			}
		}
		case 'footnotes':
			return joinContent(
				renderNodes(
					node.items,
					budget,
					(item) => {
						const label = literal(clipText(`[${item.number}] `, budget))
						const [first, ...rest] = item.children
						const lead =
							first?.type === 'paragraph'
								? paragraph(
										joinContent([label, renderInlines(first.children, budget)]),
									)
								: paragraph(label)
						const tail = first?.type === 'paragraph' ? rest : item.children
						return joinContent(
							[
								lead,
								...renderNodes(
									tail,
									budget,
									(entry) => block(entry, budget),
									'\n\n',
									true,
								),
							],
							'\n\n',
						)
					},
					'\n\n',
				),
				'\n\n',
			)
		case 'callout':
		case 'component':
			return renderBlocks(node.children, budget)
	}
}

function renderBlocks(nodes: Array<BlockNode>, budget?: PreviewBudget) {
	return joinContent(
		renderNodes(nodes, budget, (node) => block(node, budget), '\n\n'),
		'\n\n',
	)
}

export function renderEmailMarkdown(markdown: string): RenderedMarkdown
export function renderEmailMarkdown(
	markdown: string,
	maxCodePoints: number,
): RenderedMarkdown & { truncated: boolean }
export function renderEmailMarkdown(markdown: string, maxCodePoints?: number) {
	const budget: PreviewBudget | undefined =
		maxCodePoints === undefined
			? undefined
			: { remaining: maxCodePoints, linePrefixLength: 0, truncated: false }
	const rendered = renderBlocks(
		parseMarkdown(markdown, {
			allowHtml: true,
			frontmatter: false,
			urlTransform: (url) => url,
		}).children,
		budget,
	)
	if (!budget) return rendered
	if (budget.truncated === 'structure') {
		return {
			html: rendered.html + paragraph(literal('…')).html,
			text: rendered.text.trimEnd() + '…',
			truncated: true,
		}
	}
	return { ...rendered, truncated: Boolean(budget.truncated) }
}
