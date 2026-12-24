/** @jsxImportSource @emotion/react */
import { publicAsset } from '../public-assets.ts'
/**
 * Safe markdown rendering for untrusted, third-party authored content
 * (public package READMEs).
 *
 * Safety model (do not regress):
 * - Markdown is parsed with TanStack Markdown's parser; its HTML renderer is never
 *   used. Output is built exclusively from JSX text and an allowlist of token
 *   types, so every string goes through the framework's escaping.
 * - Raw HTML tokens (block and inline) pass through a strict allowlist HTML
 *   sanitizer (`markdown-html.tsx`) that parses into an AST and emits React
 *   JSX directly (never `innerHTML` or raw HTML strings). Only GitHub-style
 *   safe formatting, headings (demoted via `headingOffset`), links, images,
 *   tables, details/summary, lists, and safe `align`/`width`/`height`
 *   attributes are emitted. Scripts, styles, event handlers, iframes, forms,
 *   objects, embeds, svg/math, and unsafe URLs are stripped. First-party
 *   guides (`linkPolicy: 'first-party'`) may additionally emit standalone
 *   section anchors, allowlisted `<details>` / `<summary>`, GitHub-style
 *   `> [!TIP]` callouts, `> [!WATCH]` YouTube figures (validated video
 *   id, privacy-enhanced embed, click to play), and `> [!DIAGRAM] <id>`
 *   figures drawn from a fixed first-party registry. Untrusted markdown
 *   never takes that path.
 * - Fenced code paints pre-tokenized highlight data as JSX text and
 *   inline styles — never `innerHTML` — so highlighting cannot introduce
 *   markup. Missing tokens fall back to escaped plaintext.
 * - Resource-loading elements are not emitted by default (`<img>`,
 *   `<iframe>`, media, etc.). The one iframe exception is a first-party
 *   `[!WATCH]` block, which mounts the existing lite player. Community
 *   READMEs may opt in to `<img>` only for in-repo relative paths rewritten
 *   to this package's first-party
 *   `/assets/` route. Remote, protocol-relative, and user-scope URLs stay
 *   links (or plain text) so a README cannot hotlink arbitrary hosts or
 *   point the browser at hosted package endpoints (`/@username/packages/*`
 *   and `/packages/*`), which execute author-controlled code.
 * - Links must be absolute `http:`/`https:`/`mailto:` URLs. Relative URLs
 *   (which would resolve against this origin) and URLs whose path points at a
 *   hosted package surface (`/@...` or `/packages/...`) render as plain text.
 *   Allowed links open in a new tab with `rel="noopener noreferrer nofollow
 *   ugc"`.
 *
 * The first-party CSP (`security-headers.ts`) blocks off-site scripts,
 * images, and connections as defense in depth; this module must stay safe
 * without relying on it.
 */
import { SiteLink } from './site-link.tsx'

import {
	nextMarkdownHeadingId,
	parseKodyMarkdown,
} from '#universal/markdown.ts'
import type {
	BlockNode,
	InlineNode,
	TableNode,
	TableCellNode,
} from '@tanstack/markdown'
type MarkdownNode = BlockNode | InlineNode
import type { CSSObject } from '@emotion/react'
import type { ReactNode } from 'react'
import { CopyCodeBlock } from './copy-code-block.tsx'
import { DocYoutubeEmbed } from './doc-youtube-embed.tsx'
import { renderMarkdownHeadingAnchor } from './markdown-heading-anchor.tsx'
import { renderDocDiagram } from './doc-diagrams.tsx'
import {
	markdownInlineText,
	markdownSectionAnchor,
	decodeMarkdownText,
	markdownBlockText,
	firstPartyAlertKind,
	firstPartyAlertLabel,
	firstPartyDiagramId,
	stripFirstPartyAlertMarker,
	stripFirstPartyDiagramMarker,
} from '#universal/markdown-first-party.ts'
import { renderHighlightedCode } from './syntax-highlight.tsx'
import { parseDocWatchBlock } from '#universal/doc-youtube.ts'
import {
	plainHighlightedCode,
	type HighlightedCode,
} from '#universal/highlighted-code.ts'
import { isBlogImagePath } from '#universal/blog-images.ts'
import {
	joinPackageReadmeImageHref,
	resolvePackageReadmeImagePath,
} from '#universal/package-readme-images.ts'
import {
	getAccentCalloutCss,
	nativeDisclosureCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Checkbox } from './choice-controls.tsx'
import {
	isMarkdownHtmlBlockClosingTag,
	pickMarkdownHtmlSlotTag,
	renderSanitizedMarkdownHtml,
} from './markdown-html.tsx'

const allowedLinkProtocols = new Set(['http:', 'https:', 'mailto:'])

export type RenderMarkdownOptions = {
	rawHtml?: 'sanitize' | 'text'
	/**
	 * Added to each heading's authored depth before rendering (clamped to
	 * h2–h6, so page-owned h1 is never emitted). Defaults to 2 — the README
	 * demotion where `#` renders as h3. First-party surfaces that own their h1
	 * (the blog post) pass 0 so `##` keeps its authored h2 rhythm.
	 */
	headingOffset?: number
	/**
	 * `rel` for allowed links. Defaults to the third-party README policy
	 * (`nofollow ugc`); first-party content passes 'noopener noreferrer'.
	 */
	linkRel?: string
	/**
	 * Link resolution policy. The default `untrusted` policy (community
	 * READMEs) only allows absolute http(s)/mailto URLs and refuses anything
	 * that reaches a user scope. `first-party` is ONLY for repo-authored
	 * content (guides, blog): it additionally allows same-origin relative
	 * links (`/connect/oauth?...`), rendered as normal same-tab navigations.
	 * User-scope paths stay refused under every policy.
	 */
	linkPolicy?: 'untrusted' | 'first-party'
	/**
	 * Render fenced code blocks with a copy-to-clipboard button. Only for
	 * first-party surfaces whose snippets are meant to be pasted (guides).
	 */
	copyCodeBlocks?: boolean
	/**
	 * Highlight tokens for fenced code, in the same order TanStack Markdown emits
	 * `code` tokens. Missing or mismatched entries fall back to plaintext.
	 */
	fences?: Array<HighlightedCode>
	/**
	 * When true, headings get kebab-case `id` attributes (unique within one
	 * render) so first-party posts and docs can deep-link to a section. Off
	 * by default so third-party READMEs do not grow extra attributes.
	 */
	headingIds?: boolean
	/**
	 * First-party `/assets/` prefix for this package. When set, relative
	 * markdown images (`./docs/poster.png`) become `<img>` tags pointing at
	 * that prefix. Empty keeps the default "images are links" policy.
	 */
	imageBaseHref?: string
	/**
	 * Directory of the markdown file, used to resolve `./` image hrefs.
	 * Root READMEs leave this empty.
	 */
	imageFromDirectory?: string
	/**
	 * First-party blog posts only: origin-relative `/images/...` screenshots
	 * (the frontmatter `image` rule) render as lazy `<img>` tags. Every other
	 * href keeps the default "images are links" policy.
	 */
	blogImages?: boolean
}

type ResolvedRenderOptions = Required<Omit<RenderMarkdownOptions, 'fences'>> & {
	fences: Array<HighlightedCode>
	fenceCursor: { index: number }
	headingSlugCounts: Map<string, number>
}

const defaultRenderOptions = {
	rawHtml: 'sanitize' as const,
	headingOffset: 2,
	linkRel: 'noopener noreferrer nofollow ugc',
	linkPolicy: 'untrusted' as const,
	copyCodeBlocks: false,
	headingIds: false,
	fences: [] as Array<HighlightedCode>,
	imageBaseHref: '',
	imageFromDirectory: '',
	blogImages: false,
}

/**
 * True when the URL's path could reach a hosted package surface: a user scope
 * (`/@...`) on any host, or a package-app mount (`/packages/...`, the path
 * shape served on per-user package-app subdomains). Deliberately
 * over-matches: it refuses these path shapes on *every* host because this
 * module cannot know the deployment's package-app domain (the same trade-off
 * the `/@` rule already makes for hosts like `medium.com/@author`). Repeated
 * leading slashes collapse (the worker routes with
 * `split('/').filter(Boolean)`, so `//@user` still reaches package apps) and
 * percent-encoding is decoded repeatedly (`/%40user`, `/%2540user`) before
 * checking. Undecodable paths are treated as user-scope so ambiguity always
 * fails closed.
 */
function hasUserScopePath(url: URL): boolean {
	let pathname = url.pathname
	for (let pass = 0; ; pass++) {
		let decoded: string
		try {
			decoded = decodeURIComponent(pathname)
		} catch {
			return true
		}
		if (decoded === pathname) break
		// Still decodable after several passes: pathologically nested
		// encoding, so fail closed rather than guessing.
		if (pass >= 4) return true
		pathname = decoded
	}
	const normalized = pathname.replace(/^\/+/, '')
	return (
		normalized.startsWith('@') ||
		normalized === 'packages' ||
		normalized.startsWith('packages/')
	)
}

/**
 * Returns a normalized href when the link is safe to emit, otherwise null.
 * Only absolute http(s)/mailto URLs pass, and any URL whose path enters a
 * user scope is refused on every host so READMEs cannot funnel viewers into
 * author-controlled endpoints.
 */
function getSafeMarkdownLinkHref(href: string): string | null {
	let url: URL
	try {
		url = new URL(href)
	} catch {
		return null
	}
	if (!allowedLinkProtocols.has(url.protocol)) return null
	if (hasUserScopePath(url)) return null
	return url.href
}

type ResolvedMarkdownLink = {
	href: string
	external: boolean
	fragment?: boolean
}

/**
 * Resolves a link under the render options' policy. Under `first-party`,
 * root-relative links (`/docs/oauth`, `/connect/oauth?...`) resolve as
 * internal same-tab navigations — still refusing user-scope paths, which are
 * never linkable from rendered markdown regardless of trust level.
 */
function resolveMarkdownLink(
	href: string,
	options: ResolvedRenderOptions,
): ResolvedMarkdownLink | null {
	// Same-page heading or footnote anchors stay on the page under any policy.
	if (/^#[^\s#]+$/.test(href)) {
		return { href, external: false, fragment: true }
	}
	if (options.linkPolicy === 'first-party' && href.startsWith('/')) {
		let url: URL
		try {
			url = new URL(href, 'https://kody.local')
		} catch {
			return null
		}
		if (hasUserScopePath(url)) return null
		return { href: `${url.pathname}${url.search}${url.hash}`, external: false }
	}
	const safeHref = getSafeMarkdownLinkHref(href)
	if (!safeHref) return null
	return { href: safeHref, external: true }
}

/**
 * Accessible name for a heading that also hosts a permalink. Built from
 * parsed inline tokens so emphasis, code, images, and links contribute
 * visible text instead of markdown source.
 */
function headingPermalinkLabel(
	tokens: Array<InlineNode> | undefined,
	headingId: string,
): string {
	const visible = inlineTokensAccessibleName(tokens).replace(/\s+/g, ' ').trim()
	return visible || headingId
}

function inlineTokensAccessibleName(
	tokens: Array<InlineNode> | undefined,
): string {
	return tokens ? markdownInlineText(tokens) : ''
}

/** True when raw HTML consists only of comments and whitespace. */
function isHtmlCommentOnly(raw: unknown): boolean {
	if (typeof raw !== 'string') return false
	const stripped = raw.replace(/<!--[\s\S]*?-->/g, '')
	return stripped.trim() === '' && stripped !== raw
}

function resolveMarkdownImageSrc(
	href: string,
	options: ResolvedRenderOptions,
): string | null {
	if (!options.imageBaseHref) return null
	const relativePath = resolvePackageReadmeImagePath(
		href,
		options.imageFromDirectory,
	)
	if (!relativePath) return null
	return joinPackageReadmeImageHref(options.imageBaseHref, relativePath)
}

function renderLink(
	key: number | string,
	href: string,
	children: ReactNode,
	options: ResolvedRenderOptions,
	title?: string,
): ReactNode {
	const resolved = resolveMarkdownLink(href, options)
	if (!resolved) return <span key={key}>{children}</span>
	if (resolved.fragment) {
		return (
			<a key={key} href={resolved.href} title={title}>
				{children}
			</a>
		)
	}
	if (!resolved.external) {
		return (
			<SiteLink key={key} href={resolved.href} title={title}>
				{children}
			</SiteLink>
		)
	}
	return (
		<a
			key={key}
			href={resolved.href}
			target="_blank"
			rel={options.linkRel}
			title={title}
		>
			{children}
		</a>
	)
}

function renderTableCell(
	cell: TableCellNode,
	key: number,
	tag: 'th' | 'td',
	align: TableNode['align'][number],
	options: ResolvedRenderOptions,
): ReactNode {
	const Tag = tag
	return (
		<Tag key={key} css={align ? { textAlign: align } : undefined}>
			{renderTokens(cell.children, options, true)}
		</Tag>
	)
}

const compactLastColumnMaxChars = 40

function tableLastColumnIsCompact(table: TableNode): boolean {
	const lastCells = [
		table.header.at(-1),
		...table.rows.map((row) => row.at(-1)),
	]
	return lastCells.every((cell) => {
		const text = cell ? markdownInlineText(cell.children).trim() : ''
		return text.length > 0 && text.length <= compactLastColumnMaxChars
	})
}

function renderToken(
	token: MarkdownNode,
	key: number,
	options: ResolvedRenderOptions,
): ReactNode {
	if (
		token.type === 'component' &&
		token.name === 'kody-details' &&
		options.linkPolicy === 'first-party'
	) {
		return (
			<details key={key} data-doc-disclosure="" css={firstPartyDetailsCss}>
				<summary>{token.attributes.summary}</summary>
				<div>{renderTokens(token.children, options)}</div>
			</details>
		)
	}
	switch (token.type) {
		case 'heading': {
			// Authored depth + offset, clamped so the page always owns h1 (the
			// README default offset of 2 also keeps listing-owned h2 clear).
			const level = Math.min(
				Math.max(token.depth + options.headingOffset, 2),
				6,
			)
			const Tag = `h${level}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
			const children = renderTokens(token.children, options, true)
			if (!options.headingIds) {
				return <Tag key={key}>{children}</Tag>
			}
			const headingId = nextMarkdownHeadingId(
				options.headingSlugCounts,
				markdownInlineText(token.children),
			)
			return (
				<Tag
					key={key}
					id={headingId}
					aria-label={headingPermalinkLabel(token.children, headingId)}
				>
					{renderMarkdownHeadingAnchor(key, headingId)}
					<span data-heading-text="">{children}</span>
				</Tag>
			)
		}
		case 'paragraph':
			return <p key={key}>{renderTokens(token.children, options, true)}</p>
		case 'blockquote': {
			if (options.linkPolicy === 'first-party') {
				const watch = parseDocWatchBlock(markdownBlockText(token.children))
				if (watch) {
					return (
						<DocYoutubeEmbed
							key={key}
							videoId={watch.videoId}
							title={watch.title}
							label={watch.label}
							vertical={watch.vertical}
						/>
					)
				}
				const diagramId = firstPartyDiagramId(token)
				const diagram = diagramId
					? renderDocDiagram({
							id: diagramId,
							key,
							caption: renderTokens(
								stripFirstPartyDiagramMarker(token.children),
								options,
							),
						})
					: null
				if (diagram) return diagram
				const alertKind = firstPartyAlertKind(token)
				if (alertKind) {
					const accentColor =
						alertKind === 'WARNING' || alertKind === 'IMPORTANT'
							? colors.danger
							: undefined
					return (
						<aside
							key={key}
							data-doc-callout={alertKind.toLowerCase()}
							css={{
								...getAccentCalloutCss({ accentColor }),
								...firstPartyCalloutBoxCss,
							}}
						>
							<strong>{firstPartyAlertLabel(alertKind)}</strong>
							{renderTokens(
								stripFirstPartyAlertMarker(token.children),
								options,
							)}
						</aside>
					)
				}
			}
			return (
				<blockquote key={key}>
					{renderTokens(token.children, options)}
				</blockquote>
			)
		}
		case 'thematicBreak':
			return <hr key={key} />
		case 'code': {
			const codeToken = token
			const highlighted = takeFence(options, codeToken.value, codeToken.lang)
			if (options.copyCodeBlocks) {
				return (
					<CopyCodeBlock
						key={key}
						code={codeToken.value}
						lang={codeToken.lang}
						highlighted={highlighted}
					/>
				)
			}
			return renderHighlightedCode(highlighted, key)
		}
		case 'list': {
			const listToken = token
			const items = listToken.items.map((item, index) => {
				const hasHtmlChild = item.children.some((child) =>
					isRawHtmlToken(child, options),
				)
				return (
					<li key={index}>
						{item.checked !== undefined ? (
							// Read-only task state, not an unavailable control: keep it at full strength.
							<Checkbox
								disabled
								checked={item.checked}
								style={{ opacity: 1 }}
							/>
						) : null}
						{hasHtmlChild
							? renderTokens(item.children, options)
							: item.children.map((child, childIndex) =>
									child.type === 'paragraph' && !listToken.loose ? (
										<span key={childIndex}>
											{renderTokens(child.children, options, true)}
										</span>
									) : (
										renderToken(child, childIndex, options)
									),
								)}
					</li>
				)
			})
			if (!listToken.ordered) return <ul key={key}>{items}</ul>
			const start =
				typeof listToken.start === 'number' && listToken.start !== 1
					? listToken.start
					: undefined
			return (
				<ol key={key} start={start}>
					{items}
				</ol>
			)
		}
		case 'table': {
			const tableToken = token
			const compactLast = tableLastColumnIsCompact(tableToken)
			return (
				<div
					key={key}
					data-markdown-table=""
					data-markdown-table-compact-last={compactLast ? '' : undefined}
				>
					{/* oxlint-disable-next-line kody-custom/no-raw-table -- authored markdown tables use the prose stylesheet. */}
					<table>
						<thead>
							<tr>
								{tableToken.header.map((cell, index) =>
									renderTableCell(
										cell,
										index,
										'th',
										tableToken.align[index],
										options,
									),
								)}
							</tr>
						</thead>
						<tbody>
							{tableToken.rows.map((row, rowIndex) => (
								<tr key={rowIndex}>
									{row.map((cell, cellIndex) =>
										renderTableCell(
											cell,
											cellIndex,
											'td',
											tableToken.align[cellIndex],
											options,
										),
									)}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)
		}
		case 'footnoteReference':
			return (
				<sup key={key}>
					<a href={`#markdown-footnote-${token.id}`}>{token.number}</a>
				</sup>
			)
		case 'footnotes':
			return (
				<section key={key} aria-label="Footnotes">
					<ol>
						{token.items.map((item) => (
							<li key={item.id} id={`markdown-footnote-${item.id}`}>
								{renderTokens(item.children, options)}
							</li>
						))}
					</ol>
				</section>
			)
		case 'strong':
			return (
				<strong key={key}>{renderTokens(token.children, options, true)}</strong>
			)
		case 'emphasis':
			return <em key={key}>{renderTokens(token.children, options, true)}</em>
		case 'strike':
			return <del key={key}>{renderTokens(token.children, options, true)}</del>
		case 'inlineCode':
			return <code key={key}>{token.value}</code>
		case 'break':
			return <br key={key} />
		case 'link': {
			const emitsAnchor = Boolean(resolveMarkdownLink(token.href, options))
			return renderLink(
				key,
				token.href,
				renderTokens(token.children, options, true, emitsAnchor),
				options,
			)
		}
		case 'image': {
			if (options.blogImages && isBlogImagePath(token.src)) {
				return (
					<img
						key={key}
						src={publicAsset(token.src)}
						alt={token.alt}
						loading="lazy"
						decoding="async"
					/>
				)
			}
			const imageSrc = resolveMarkdownImageSrc(token.src, options)
			if (imageSrc) {
				return <img key={key} src={publicAsset(imageSrc)} alt={token.alt} />
			}
			// Remote / unsafe hrefs stay links (or plain text). Auto-loading
			// author-chosen URLs is exactly what this renderer exists to prevent.
			return renderLink(key, token.src, token.alt || token.src, options)
		}
		case 'html':
		case 'inlineHtml': {
			if (options.rawHtml === 'text') {
				return token.type === 'html' ? (
					<pre key={key}>{token.value}</pre>
				) : (
					token.value
				)
			}
			const anchor =
				token.type === 'html' &&
				options.linkPolicy === 'first-party' &&
				markdownSectionAnchor(token.value)
			if (anchor) return <span key={key} id={anchor} aria-hidden="true" />
			if (isHtmlCommentOnly(token.value)) return null
			return renderSanitizedMarkdownHtml(token.value, 'kody-md-slot', {
				headingOffset: options.headingOffset,
				blogImages: options.blogImages,
				resolveImageSrc: (src) => resolveMarkdownImageSrc(src, options),
				renderLink: (linkKey, href, children, title) =>
					renderLink(linkKey, href, children, options, title),
				isAllowedLink: (href) => Boolean(resolveMarkdownLink(href, options)),
				renderSlot: () => null,
				inlineOnly: token.type === 'inlineHtml',
			})
		}
		case 'text':
			return decodeMarkdownText(token.value)
		default:
			return null
	}
}

function isRawHtmlToken(
	token: MarkdownNode,
	options: ResolvedRenderOptions,
): token is Extract<MarkdownNode, { type: 'html' | 'inlineHtml' }> {
	if (token.type !== 'html' && token.type !== 'inlineHtml') return false
	if (
		token.type === 'html' &&
		options.linkPolicy === 'first-party' &&
		markdownSectionAnchor(token.value)
	) {
		return false
	}
	return true
}

function hasMatchingOpenTagInInlineNodes(
	nodes: Array<InlineNode>,
	closingHtml: string,
): boolean {
	const closeMatch = /^\s*<\/([a-z][a-z0-9-]*)\s*>\s*$/i.exec(closingHtml)
	const tagName = closeMatch?.[1]?.toLowerCase()
	if (!tagName) return false
	let depth = 0
	const openRe = new RegExp(`<${tagName}(?=[\\s/>]|$)`, 'gi')
	const closeRe = new RegExp(`<\\/${tagName}\\s*>`, 'gi')
	for (const node of nodes) {
		if (node.type !== 'inlineHtml') continue
		const opens = node.value.match(openRe)?.length ?? 0
		const closes = node.value.match(closeRe)?.length ?? 0
		depth += opens - closes
		if (depth < 0) depth = 0
	}
	return depth > 0
}

function hoistTrailingBlockClosingHtml(
	tokens: Array<MarkdownNode>,
): Array<MarkdownNode> {
	const result: Array<MarkdownNode> = []
	for (const token of tokens) {
		if (token.type !== 'paragraph' || token.children.length === 0) {
			result.push(token)
			continue
		}
		const children = [...token.children]
		const hoisted: Array<MarkdownNode> = []
		while (children.length > 0) {
			const last = children[children.length - 1]!
			if (
				last.type === 'inlineHtml' &&
				isMarkdownHtmlBlockClosingTag(last.value) &&
				!hasMatchingOpenTagInInlineNodes(children.slice(0, -1), last.value)
			) {
				children.pop()
				hoisted.unshift({ type: 'html', value: last.value })
				// Trim trailing whitespace/break left immediately before the hoisted tag.
				while (children.length > 0) {
					const prev = children[children.length - 1]!
					if (prev.type === 'break') {
						children.pop()
					} else if (prev.type === 'text' && prev.value.trim() === '') {
						children.pop()
					} else {
						break
					}
				}
				continue
			}
			break
		}
		if (hoisted.length === 0) {
			result.push(token)
		} else {
			if (children.length > 0) {
				result.push({ ...token, children })
			}
			result.push(...hoisted)
		}
	}
	return result
}

function renderTokens(
	tokens: Array<MarkdownNode> | undefined,
	options: ResolvedRenderOptions,
	inlineOnly = false,
	insideLink = false,
	insideParagraph = false,
): Array<ReactNode> {
	if (!tokens) return []
	if (options.rawHtml === 'text') {
		return tokens.map((token, index) => renderToken(token, index, options))
	}
	const normalizedTokens = inlineOnly
		? tokens
		: hoistTrailingBlockClosingHtml(tokens)
	const htmlParts: Array<string> = []
	for (const token of normalizedTokens) {
		if (isRawHtmlToken(token, options)) {
			htmlParts.push(token.value)
		}
	}
	if (htmlParts.length === 0) {
		return normalizedTokens.map((token, index) =>
			renderToken(token, index, options),
		)
	}

	const slotTag = pickMarkdownHtmlSlotTag(htmlParts)
	let combined = ''
	for (let index = 0; index < normalizedTokens.length; index++) {
		const token = normalizedTokens[index]!
		if (isRawHtmlToken(token, options)) {
			combined += token.value
		} else {
			combined += `<${slotTag} data-i="${index}"></${slotTag}>`
		}
	}

	return renderSanitizedMarkdownHtml(combined, slotTag, {
		headingOffset: options.headingOffset,
		blogImages: options.blogImages,
		resolveImageSrc: (src) => resolveMarkdownImageSrc(src, options),
		renderLink: (linkKey, href, children, title) =>
			renderLink(linkKey, href, children, options, title),
		isAllowedLink: (href) => Boolean(resolveMarkdownLink(href, options)),
		renderSlot: (slotIndex, key, state) => {
			const token = normalizedTokens[slotIndex]
			if (!token) return null
			const resolvedKey = typeof key === 'number' ? key : slotIndex
			if (token.type === 'paragraph' && state.insideParagraph) {
				return (
					<span key={resolvedKey} css={inlineParagraphBlockCss}>
						{renderTokens(
							token.children,
							options,
							true,
							state.insideLink,
							true,
						)}
					</span>
				)
			}
			return renderToken(token, resolvedKey, options)
		},
		inlineOnly,
		insideLink,
		insideParagraph,
	})
}

function takeFence(
	options: ResolvedRenderOptions,
	code: string,
	lang: string | null | undefined,
): HighlightedCode {
	const next = options.fences[options.fenceCursor.index]
	options.fenceCursor.index += 1
	if (next && next.code === code) return next
	return plainHighlightedCode(code, lang)
}

/** Parses untrusted markdown and returns safe JSX (see module docs). */
export function renderMarkdownNodes(
	markdown: string,
	options?: RenderMarkdownOptions,
): Array<ReactNode> {
	return renderTokens(
		parseKodyMarkdown(markdown, options?.linkPolicy === 'first-party').children,
		{
			...defaultRenderOptions,
			...options,
			fences: options?.fences ?? defaultRenderOptions.fences,
			fenceCursor: { index: 0 },
			headingSlugCounts: new Map(),
		},
	)
}

const firstPartyCalloutBoxCss = {
	margin: `0 0 ${spacing.lg}`,
	maxWidth: '62ch',
	'& > strong': {
		fontSize: '0.92rem',
		color: colors.text,
	},
	'& > p': {
		margin: 0,
		color: colors.text,
	},
} satisfies CSSObject

const firstPartyDetailsCss = {
	...nativeDisclosureCss,
	margin: `${spacing.lg} 0 0`,
	maxWidth: '62ch',
} satisfies CSSObject

const inlineParagraphBlockCss = {
	display: 'block',
} satisfies CSSObject
