/** @jsxImportSource @emotion/react */
import { jsx as emotionJsx, type CSSObject } from '@emotion/react'
import { createElement, Fragment, type ReactNode } from 'react'
import { publicAsset } from '../public-assets.ts'
import { isBlogImagePath } from '#universal/blog-images.ts'
import { nativeDisclosureCss } from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'

type MarkdownAlign = 'left' | 'center' | 'right' | 'justify'

type HtmlAstNode =
	| { type: 'text'; value: string }
	| { type: 'slot'; index: number }
	| {
			type: 'element'
			tag: string
			attrs: Record<string, string>
			children: Array<HtmlAstNode>
	  }

export type MarkdownHtmlRenderContext = {
	headingOffset: number
	blogImages: boolean
	resolveImageSrc: (src: string) => string | null
	renderLink: (
		key: number | string,
		href: string,
		children: ReactNode,
		title?: string,
	) => ReactNode
	isAllowedLink: (href: string) => boolean
	renderSlot: (
		index: number,
		key: number | string,
		state: { insideLink: boolean; insideParagraph: boolean },
	) => ReactNode
	inlineOnly?: boolean
	insideLink?: boolean
	insideParagraph?: boolean
}

const rawtextDropTags = new Set([
	'script',
	'style',
	'xmp',
	'iframe',
	'noembed',
	'noframes',
	'noscript',
	'textarea',
	'title',
	'plaintext',
])

const dropSubtreeTags = new Set([
	...rawtextDropTags,
	'svg',
	'math',
	'form',
	'input',
	'select',
	'option',
	'optgroup',
	'button',
	'fieldset',
	'legend',
	'datalist',
	'output',
	'object',
	'embed',
	'applet',
	'frame',
	'frameset',
	'template',
	'head',
	'meta',
	'link',
	'base',
	'audio',
	'video',
	'source',
	'track',
	'canvas',
	'map',
	'area',
	'portal',
	'dialog',
	'slot',
	'listing',
	'marquee',
	'bgsound',
	'keygen',
	'menuitem',
	'param',
])

const voidTags = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'param',
	'source',
	'track',
	'wbr',
])

const allowedTags = new Set([
	// Formatting and inline
	'b',
	'strong',
	'i',
	'em',
	's',
	'del',
	'ins',
	'u',
	'small',
	'mark',
	'abbr',
	'q',
	'cite',
	'var',
	'samp',
	'code',
	'pre',
	'kbd',
	'sub',
	'sup',
	'br',
	'wbr',
	'span',
	// Block and structure
	'p',
	'div',
	'blockquote',
	'hr',
	'section',
	'article',
	'aside',
	'figure',
	'figcaption',
	// Headings
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	// Links and images
	'a',
	'img',
	// Tables
	'table',
	'thead',
	'tbody',
	'tfoot',
	'tr',
	'th',
	'td',
	'caption',
	'colgroup',
	'col',
	// Disclosure
	'details',
	'summary',
	// Lists
	'ul',
	'ol',
	'li',
	'dl',
	'dt',
	'dd',
])

const blockTags = new Set([
	'p',
	'div',
	'blockquote',
	'hr',
	'section',
	'article',
	'aside',
	'figure',
	'figcaption',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'table',
	'thead',
	'tbody',
	'tfoot',
	'tr',
	'th',
	'td',
	'caption',
	'colgroup',
	'col',
	'details',
	'summary',
	'ul',
	'ol',
	'li',
	'dl',
	'dt',
	'dd',
	'pre',
])

const tableStructuralTags = new Set([
	'table',
	'thead',
	'tbody',
	'tfoot',
	'tr',
	'colgroup',
])

const tableSectionCloseTags = new Set([
	'td',
	'th',
	'tr',
	'thead',
	'tbody',
	'tfoot',
	'colgroup',
	'caption',
])

const tableRowCloseTags = new Set(['td', 'th', 'tr', 'colgroup', 'caption'])

export function isMarkdownHtmlBlockClosingTag(raw: string): boolean {
	const match = /^\s*<\/([a-z][a-z0-9-]*)\s*>\s*$/i.exec(raw)
	if (!match) return false
	return blockTags.has(match[1]!.toLowerCase())
}

const allowedAlignValues = new Set<MarkdownAlign>([
	'left',
	'center',
	'right',
	'justify',
])

const allowedValignValues = new Set(['top', 'middle', 'bottom'])
const allowedDirValues = new Set(['ltr', 'rtl', 'auto'])
const allowedOlTypes = new Set(['1', 'a', 'A', 'i', 'I'])
const allowedThScopes = new Set(['col', 'row', 'colgroup', 'rowgroup'])
const dimensionAllowedTags = new Set([
	'img',
	'table',
	'td',
	'th',
	'col',
	'colgroup',
])

const safeRasterDataImageRe =
	/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i
const maxDataImageLength = 512 * 1024
const maxElementDepth = 64

const namedHtmlEntities: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: '\u00a0',
	copy: '\u00a9',
	reg: '\u00ae',
	trade: '\u2122',
	mdash: '\u2014',
	ndash: '\u2013',
	hellip: '\u2026',
	laquo: '\u00ab',
	raquo: '\u00bb',
	lsquo: '\u2018',
	rsquo: '\u2019',
	ldquo: '\u201c',
	rdquo: '\u201d',
	bull: '\u2022',
	middot: '\u00b7',
	times: '\u00d7',
	divide: '\u00f7',
	plusmn: '\u00b1',
	larr: '\u2190',
	rarr: '\u2192',
	uarr: '\u2191',
	darr: '\u2193',
}

function decodeHtmlEntities(value: string): string {
	if (!value.includes('&')) return value
	return value.replace(
		/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi,
		(match, entity: string) => {
			if (entity.startsWith('#')) {
				const codePoint =
					entity[1]?.toLowerCase() === 'x'
						? Number.parseInt(entity.slice(2), 16)
						: Number.parseInt(entity.slice(1), 10)
				if (
					!Number.isInteger(codePoint) ||
					codePoint <= 0 ||
					codePoint > 0x10ffff ||
					(codePoint >= 0xd800 && codePoint <= 0xdfff)
				) {
					return match
				}
				try {
					return String.fromCodePoint(codePoint)
				} catch {
					return match
				}
			}
			return namedHtmlEntities[entity.toLowerCase()] ?? match
		},
	)
}

function cleanUrlInput(raw: string): string {
	// Strip ASCII control characters (tabs, newlines, NUL) that browsers ignore
	// inside URL schemes such as "java\tscript:alert(1)".
	let out = ''
	for (let index = 0; index < raw.length; index++) {
		const code = raw.charCodeAt(index)
		if (code > 0x1f && code !== 0x7f) {
			out += raw[index]
		}
	}
	return out.trim()
}

function sanitizeSafeRasterDataImageUrl(raw: string): string | null {
	const cleaned = cleanUrlInput(raw)
	if (cleaned.length > maxDataImageLength) return null
	if (!safeRasterDataImageRe.test(cleaned)) return null
	return cleaned.replace(/\s+/g, '')
}

function sanitizeAlign(raw: string | undefined): MarkdownAlign | undefined {
	if (!raw) return undefined
	const value = raw.trim().toLowerCase() as MarkdownAlign
	return allowedAlignValues.has(value) ? value : undefined
}

function sanitizeDimension(raw: string | undefined): string | undefined {
	if (!raw) return undefined
	const trimmed = raw.trim().toLowerCase()
	const pxMatch = /^(\d{1,4})(?:px)?$/.exec(trimmed)
	if (pxMatch) {
		const value = Number.parseInt(pxMatch[1]!, 10)
		return value > 0 && value <= 4096 ? String(value) : undefined
	}
	const pctMatch = /^(\d{1,3})%$/.exec(trimmed)
	if (pctMatch) {
		const value = Number.parseInt(pctMatch[1]!, 10)
		return value > 0 && value <= 100 ? `${value}%` : undefined
	}
	return undefined
}

function sanitizeSpanCount(raw: string | undefined): number | undefined {
	if (!raw) return undefined
	const match = /^(\d{1,3})$/.exec(raw.trim())
	if (!match) return undefined
	const value = Number.parseInt(match[1]!, 10)
	return value >= 1 && value <= 100 ? value : undefined
}

function isAsciiLetter(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isTagNameChar(code: number): boolean {
	return (
		isAsciiLetter(code) ||
		(code >= 48 && code <= 57) ||
		code === 45 || // '-'
		code === 58 // ':'
	)
}

function isWhitespace(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

function findRawtextEnd(html: string, from: number, tag: string): number {
	const needle = `</${tag}`
	const lower = html.toLowerCase()
	let pos = from
	while (pos < html.length) {
		const idx = lower.indexOf(needle, pos)
		if (idx === -1) return html.length
		const after = idx + needle.length
		const nextCode = html.charCodeAt(after)
		if (
			after === html.length ||
			isWhitespace(nextCode) ||
			nextCode === 62 || // '>'
			nextCode === 47 // '/'
		) {
			const closeGt = html.indexOf('>', after)
			return closeGt === -1 ? html.length : closeGt + 1
		}
		pos = after
	}
	return html.length
}

function parseAttributes(
	html: string,
	start: number,
): { attrs: Record<string, string>; end: number; selfClosing: boolean } {
	const attrs: Record<string, string> = {}
	let i = start
	const len = html.length
	let selfClosing = false

	while (i < len) {
		while (i < len && isWhitespace(html.charCodeAt(i))) i++
		if (i >= len) break
		const ch = html.charCodeAt(i)
		if (ch === 62) {
			// '>'
			i++
			break
		}
		if (ch === 47) {
			// '/'
			if (i + 1 < len && html.charCodeAt(i + 1) === 62) {
				selfClosing = true
				i += 2
				break
			}
			i++
			continue
		}
		// Read attribute name
		const nameStart = i
		while (i < len) {
			const c = html.charCodeAt(i)
			if (isWhitespace(c) || c === 61 || c === 62 || c === 47) break
			i++
		}
		const name = html.slice(nameStart, i).toLowerCase()
		while (i < len && isWhitespace(html.charCodeAt(i))) i++
		let value = ''
		if (i < len && html.charCodeAt(i) === 61) {
			// '='
			i++
			while (i < len && isWhitespace(html.charCodeAt(i))) i++
			if (i < len) {
				const quote = html.charCodeAt(i)
				if (quote === 34 || quote === 39) {
					// '"' or "'"
					i++
					const valStart = i
					while (i < len && html.charCodeAt(i) !== quote) i++
					value = decodeHtmlEntities(html.slice(valStart, i))
					if (i < len) i++
				} else {
					const valStart = i
					while (i < len) {
						const c = html.charCodeAt(i)
						if (isWhitespace(c) || c === 62) break
						i++
					}
					value = decodeHtmlEntities(html.slice(valStart, i))
				}
			}
		}
		if (name && !(name in attrs)) {
			attrs[name] = value
		}
	}

	return { attrs, end: i, selfClosing }
}

/**
 * Picks a deterministic slot tag name that cannot collide with any raw HTML
 * token in the current render, preventing untrusted markup from forging slots.
 */
export function pickMarkdownHtmlSlotTag(rawHtmlParts: Array<string>): string {
	const lowered = rawHtmlParts.map((part) => part.toLowerCase())
	let candidate = 'kody-md-slot'
	let suffix = 1
	while (lowered.some((part) => part.includes(candidate))) {
		candidate = `kody-md-slot-${suffix}`
		suffix++
	}
	return candidate
}

/**
 * Parses an HTML fragment containing markdown slot placeholders into a safe,
 * allowlist-only AST. Dangerous elements and their subtrees are stripped.
 */
function parseSanitizedHtmlTree(
	html: string,
	slotTag: string,
): Array<HtmlAstNode> {
	const root: Array<HtmlAstNode> = []
	const stack: Array<{
		tag: string
		children: Array<HtmlAstNode>
	}> = []
	const dropStack: Array<string> = []

	const currentChildren = () =>
		stack.length > 0 ? stack[stack.length - 1]!.children : root

	const pushText = (raw: string) => {
		if (!raw || dropStack.length > 0) return
		const decoded = decodeHtmlEntities(raw)
		if (!decoded) return
		const target = currentChildren()
		const prev = target[target.length - 1]
		if (prev?.type === 'text') {
			prev.value += decoded
		} else {
			target.push({ type: 'text', value: decoded })
		}
	}

	let i = 0
	const len = html.length

	while (i < len) {
		const lt = html.indexOf('<', i)
		if (lt === -1) {
			pushText(html.slice(i))
			break
		}
		if (lt > i) {
			pushText(html.slice(i, lt))
		}

		// HTML comment: <!-- ... -->
		if (html.startsWith('<!--', lt)) {
			if (html.startsWith('<!-->', lt)) {
				i = lt + 5
				continue
			}
			if (html.startsWith('<!--->', lt)) {
				i = lt + 6
				continue
			}
			const endComment = html.indexOf('-->', lt + 4)
			i = endComment === -1 ? len : endComment + 3
			continue
		}

		// CDATA section: <![CDATA[ ... ]]>
		if (html.slice(lt, lt + 9).toUpperCase() === '<![CDATA[') {
			const endCdata = html.indexOf(']]>', lt + 9)
			i = endCdata === -1 ? len : endCdata + 3
			continue
		}

		// DOCTYPE, declaration, or processing instruction: <!...> or <?...>
		const nextChar = html.charCodeAt(lt + 1)
		if (nextChar === 33 || nextChar === 63) {
			const gt = html.indexOf('>', lt + 2)
			i = gt === -1 ? len : gt + 1
			continue
		}

		// Closing tag: </name>
		if (nextChar === 47) {
			let nameEnd = lt + 2
			while (nameEnd < len && isTagNameChar(html.charCodeAt(nameEnd))) {
				nameEnd++
			}
			const closeTag = html.slice(lt + 2, nameEnd).toLowerCase()
			const gt = html.indexOf('>', nameEnd)
			i = gt === -1 ? len : gt + 1

			if (!closeTag || closeTag === slotTag) continue

			if (dropStack.length > 0) {
				for (let d = dropStack.length - 1; d >= 0; d--) {
					if (dropStack[d] === closeTag) {
						dropStack.length = d
						break
					}
				}
				continue
			}

			for (let s = stack.length - 1; s >= 0; s--) {
				if (stack[s]!.tag === closeTag) {
					stack.length = s
					break
				}
			}
			continue
		}

		// Opening tag must start with an ASCII letter.
		if (!isAsciiLetter(nextChar)) {
			pushText('<')
			i = lt + 1
			continue
		}

		let nameEnd = lt + 1
		while (nameEnd < len && isTagNameChar(html.charCodeAt(nameEnd))) {
			nameEnd++
		}
		const tag = html.slice(lt + 1, nameEnd).toLowerCase()

		// A valid opening tag name must be followed by whitespace, '/', '>', or EOF.
		// If another '<' follows immediately (e.g. "<scr<script>ipt>"), abort this
		// fragment as literal text so the inner tag is parsed cleanly.
		if (nameEnd < len) {
			const afterName = html.charCodeAt(nameEnd)
			if (
				!isWhitespace(afterName) &&
				afterName !== 62 && // '>'
				afterName !== 47 // '/'
			) {
				pushText('<')
				i = lt + 1
				continue
			}
		}

		const { attrs, end, selfClosing } = parseAttributes(html, nameEnd)
		i = end

		// Slot placeholder (only recognized outside dropped subtrees).
		if (tag === slotTag) {
			const closingSlot = `</${slotTag}>`
			if (html.slice(i, i + closingSlot.length).toLowerCase() === closingSlot) {
				i += closingSlot.length
			}
			if (dropStack.length === 0) {
				const slotIndex = Number.parseInt(attrs['data-i'] ?? '', 10)
				if (Number.isInteger(slotIndex) && slotIndex >= 0) {
					currentChildren().push({ type: 'slot', index: slotIndex })
				}
			}
			continue
		}

		// Rawtext dangerous elements consume straight to their matching end tag.
		if (rawtextDropTags.has(tag)) {
			if (!selfClosing) {
				i = findRawtextEnd(html, i, tag)
			}
			continue
		}

		// Other dangerous elements drop their entire subtree.
		if (dropSubtreeTags.has(tag)) {
			if (!voidTags.has(tag) && !selfClosing) {
				dropStack.push(tag)
			}
			continue
		}

		if (dropStack.length > 0) {
			continue
		}

		// Unknown non-dangerous tags are unwrapped (tag dropped, children kept).
		if (!allowedTags.has(tag)) {
			continue
		}

		// HTML5 auto-closing rules for common elements to prevent invalid nesting.
		const topTag = stack.length > 0 ? stack[stack.length - 1]!.tag : null
		if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
			while (
				stack.length > 0 &&
				tableSectionCloseTags.has(stack[stack.length - 1]!.tag)
			) {
				stack.pop()
			}
		} else if (tag === 'tr') {
			while (
				stack.length > 0 &&
				tableRowCloseTags.has(stack[stack.length - 1]!.tag)
			) {
				stack.pop()
			}
		} else if (blockTags.has(tag) && topTag === 'p') {
			stack.pop()
		} else if (tag === 'li' && topTag === 'li') {
			stack.pop()
		} else if (
			(tag === 'dt' || tag === 'dd') &&
			(topTag === 'dt' || topTag === 'dd')
		) {
			stack.pop()
		} else if (
			(tag === 'td' || tag === 'th') &&
			(topTag === 'td' || topTag === 'th')
		) {
			stack.pop()
		}

		const node: HtmlAstNode = {
			type: 'element',
			tag,
			attrs,
			children: [],
		}
		currentChildren().push(node)

		if (!voidTags.has(tag) && !selfClosing && stack.length < maxElementDepth) {
			stack.push({ tag, children: node.children })
		}
	}

	return root
}

const alignCss: Record<MarkdownAlign, CSSObject> = {
	left: {
		'&&': { textAlign: 'left' },
	},
	center: {
		'&&': { textAlign: 'center', marginInline: 'auto' },
		'&& p, && img, && table': { marginInline: 'auto' },
	},
	right: {
		'&&': { textAlign: 'right', marginLeft: 'auto', marginRight: 0 },
		'&& p, && img': { marginLeft: 'auto', marginRight: 0 },
	},
	justify: {
		'&&': { textAlign: 'justify' },
	},
}

const htmlDetailsCss: CSSObject = {
	...nativeDisclosureCss,
	margin: `${spacing.md} 0 0`,
}

function mergeCssObjects(
	first: CSSObject | undefined,
	second: CSSObject | undefined,
): CSSObject | undefined {
	if (!first) return second
	if (!second) return first
	return { ...first, ...second }
}

function normalizeTableChildren(
	children: Array<HtmlAstNode>,
): Array<HtmlAstNode> {
	const result: Array<HtmlAstNode> = []
	let pendingRows: Array<HtmlAstNode> = []
	const flushRows = () => {
		if (pendingRows.length === 0) return
		result.push({
			type: 'element',
			tag: 'tbody',
			attrs: {},
			children: pendingRows,
		})
		pendingRows = []
	}
	for (const child of children) {
		if (child.type === 'text' && child.value.trim() === '') continue
		if (child.type === 'element' && child.tag === 'tr') {
			pendingRows.push(child)
		} else {
			flushRows()
			result.push(child)
		}
	}
	flushRows()
	return result
}

function renderHtmlNode(
	node: HtmlAstNode,
	key: number,
	context: MarkdownHtmlRenderContext,
	insideLink: boolean,
	insideParagraph: boolean,
): ReactNode {
	if (node.type === 'text') return node.value
	if (node.type === 'slot') {
		return context.renderSlot(node.index, key, {
			insideLink,
			insideParagraph,
		})
	}

	const { tag, attrs } = node
	const align = sanitizeAlign(attrs.align)

	// In inline-only contexts (inside a markdown paragraph), avoid emitting
	// block-level elements that violate HTML/React <p> nesting.
	if ((context.inlineOnly || insideParagraph) && blockTags.has(tag)) {
		const inlineChildren = renderHtmlNodes(
			node.children,
			context,
			insideLink,
			insideParagraph,
		)
		if (inlineChildren.length === 0) return null
		return (
			<span
				key={key}
				data-markdown-align={align}
				css={align ? alignCss[align] : undefined}
			>
				{inlineChildren}
			</span>
		)
	}

	if (tag === 'a') {
		const href = attrs.href ? cleanUrlInput(attrs.href) : ''
		const emitsAnchor = Boolean(
			href && !insideLink && context.isAllowedLink(href),
		)
		const children = renderHtmlNodes(
			node.children,
			context,
			insideLink || emitsAnchor,
			insideParagraph,
		)
		if (!emitsAnchor) {
			return <span key={key}>{children}</span>
		}
		return context.renderLink(key, href, children, attrs.title || undefined)
	}

	if (tag === 'img') {
		const rawSrc = attrs.src ? cleanUrlInput(attrs.src) : ''
		const alt = attrs.alt ?? ''
		const title = attrs.title || undefined
		const width = sanitizeDimension(attrs.width)
		const height = sanitizeDimension(attrs.height)

		if (rawSrc && context.blogImages && isBlogImagePath(rawSrc)) {
			const imgProps = {
				title,
				width,
				height,
				loading: 'lazy' as const,
				decoding: 'async' as const,
				...(align ? { 'data-markdown-align': align } : {}),
			}
			return align ? (
				<img
					key={key}
					src={publicAsset(rawSrc)}
					alt={alt}
					{...imgProps}
					css={alignCss[align]}
				/>
			) : (
				<img key={key} src={publicAsset(rawSrc)} alt={alt} {...imgProps} />
			)
		}

		const resolvedAssetSrc = rawSrc ? context.resolveImageSrc(rawSrc) : null
		if (resolvedAssetSrc) {
			const imgProps = {
				title,
				width,
				height,
				...(align ? { 'data-markdown-align': align } : {}),
			}
			return align ? (
				<img
					key={key}
					src={publicAsset(resolvedAssetSrc)}
					alt={alt}
					{...imgProps}
					css={alignCss[align]}
				/>
			) : (
				<img
					key={key}
					src={publicAsset(resolvedAssetSrc)}
					alt={alt}
					{...imgProps}
				/>
			)
		}

		const safeDataSrc = rawSrc ? sanitizeSafeRasterDataImageUrl(rawSrc) : null
		if (safeDataSrc) {
			const imgProps = {
				title,
				width,
				height,
				...(align ? { 'data-markdown-align': align } : {}),
			}
			return align ? (
				<img
					key={key}
					src={safeDataSrc}
					alt={alt}
					{...imgProps}
					css={alignCss[align]}
				/>
			) : (
				<img key={key} src={safeDataSrc} alt={alt} {...imgProps} />
			)
		}

		// Remote or disallowed image URLs stay links (if safe and not inside a link)
		// or plain alt text, preserving the renderer's no-third-party-hotlink policy.
		if (rawSrc && context.isAllowedLink(rawSrc)) {
			if (!insideLink) {
				return context.renderLink(key, rawSrc, alt || rawSrc, title)
			}
			const fallbackLabel = alt || title || rawSrc
			return <span key={key}>{fallbackLabel}</span>
		}
		return alt ? <span key={key}>{alt}</span> : null
	}

	if (tag === 'br') return <br key={key} />
	if (tag === 'hr') return <hr key={key} />
	if (tag === 'wbr') return <wbr key={key} />

	const rawChildren =
		tag === 'table'
			? normalizeTableChildren(node.children)
			: tableStructuralTags.has(tag)
				? node.children.filter(
						(child) => !(child.type === 'text' && child.value.trim() === ''),
					)
				: node.children

	const children = renderHtmlNodes(
		rawChildren,
		context,
		insideLink,
		insideParagraph || tag === 'p',
	)

	// Headings are demoted via headingOffset (clamped to h2-h6) so package
	// READMEs never emit a duplicate page h1.
	if (/^h[1-6]$/.test(tag)) {
		const depth = Number.parseInt(tag[1]!, 10)
		const level = Math.min(Math.max(depth + context.headingOffset, 2), 6)
		const HeadingTag = `h${level}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
		return (
			<HeadingTag
				key={key}
				data-markdown-align={align}
				css={align ? alignCss[align] : undefined}
			>
				{children}
			</HeadingTag>
		)
	}

	if (tag === 'details') {
		const open = 'open' in attrs
		return (
			<details
				key={key}
				open={open || undefined}
				data-markdown-align={align}
				css={mergeCssObjects(
					htmlDetailsCss,
					align ? alignCss[align] : undefined,
				)}
			>
				{children}
			</details>
		)
	}

	if (tag === 'table') {
		const width = sanitizeDimension(attrs.width)
		return (
			<div
				key={key}
				data-markdown-table=""
				data-markdown-align={align}
				css={align ? alignCss[align] : undefined}
			>
				{/* oxlint-disable-next-line kody-custom/no-raw-table -- authored markdown tables use the prose stylesheet. */}
				<table width={width}>{children}</table>
			</div>
		)
	}

	const props: Record<string, unknown> = { key }
	if (attrs.title) props.title = attrs.title
	if (attrs.dir) {
		const dir = attrs.dir.trim().toLowerCase()
		if (allowedDirValues.has(dir)) props.dir = dir
	}
	if (dimensionAllowedTags.has(tag)) {
		const width = sanitizeDimension(attrs.width)
		const height = sanitizeDimension(attrs.height)
		if (width) props.width = width
		if (height) props.height = height
	}
	if (tag === 'ol') {
		if (attrs.start && /^\d{1,6}$/.test(attrs.start.trim())) {
			const start = Number.parseInt(attrs.start.trim(), 10)
			if (start !== 1) props.start = start
		}
		if (attrs.type && allowedOlTypes.has(attrs.type.trim())) {
			props.type = attrs.type.trim()
		}
	}
	if (tag === 'td' || tag === 'th') {
		const colSpan = sanitizeSpanCount(attrs.colspan)
		const rowSpan = sanitizeSpanCount(attrs.rowspan)
		if (colSpan) props.colSpan = colSpan
		if (rowSpan) props.rowSpan = rowSpan
		if (tag === 'th' && attrs.scope) {
			const scope = attrs.scope.trim().toLowerCase()
			if (allowedThScopes.has(scope)) props.scope = scope
		}
	}

	const valign =
		(tag === 'td' || tag === 'th' || tag === 'tr') && attrs.valign
			? attrs.valign.trim().toLowerCase()
			: undefined
	const valignCss: CSSObject | undefined =
		valign && allowedValignValues.has(valign)
			? { '&&': { verticalAlign: valign } }
			: undefined

	const elementCss = mergeCssObjects(
		align ? alignCss[align] : undefined,
		valignCss,
	)

	if (align) props['data-markdown-align'] = align

	if (elementCss) {
		if (voidTags.has(tag)) {
			return emotionJsx(tag, { ...props, css: elementCss })
		}
		return emotionJsx(
			tag,
			{ ...props, css: elementCss },
			children.length === 1
				? children[0]
				: children.length > 1
					? children
					: null,
		)
	}

	if (voidTags.has(tag)) {
		return createElement(tag, props)
	}

	return createElement(
		tag,
		props,
		children.length === 1 ? children[0] : children.length > 1 ? children : null,
	)
}

function renderHtmlNodes(
	nodes: Array<HtmlAstNode>,
	context: MarkdownHtmlRenderContext,
	insideLink: boolean,
	insideParagraph: boolean,
): Array<ReactNode> {
	return nodes
		.map((node, index) =>
			renderHtmlNode(node, index, context, insideLink, insideParagraph),
		)
		.filter((node) => node !== null && node !== undefined)
}

export function renderSanitizedMarkdownHtml(
	html: string,
	slotTag: string,
	context: MarkdownHtmlRenderContext,
): Array<ReactNode> {
	const ast = parseSanitizedHtmlTree(html, slotTag)
	const rendered = renderHtmlNodes(
		ast,
		context,
		Boolean(context.insideLink),
		Boolean(context.insideParagraph),
	)
	return rendered.map((node, index) => <Fragment key={index}>{node}</Fragment>)
}
