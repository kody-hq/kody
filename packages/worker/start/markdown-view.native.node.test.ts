import {
	extractDocWatchMarkdown,
	listDocWatchEmbeds,
} from '#universal/doc-youtube.ts'
import { jsx } from 'react/jsx-runtime'
import { renderStartPage } from './test-support/render-start-page.ts'
import type { ReactNode } from 'react'
const renderToString = (page: ReactNode) => renderStartPage(page, '/docs')
import { expect, test } from 'vitest'
import { renderMarkdownNodes } from './components/markdown-view.tsx'
async function renderMarkdown(markdown: string) {
	return renderToString(jsx('div', { children: renderMarkdownNodes(markdown) }))
}

test('first-party standalone section anchors render without allowing arbitrary HTML', async () => {
	const markdown =
		'<a id="old-heading"></a>\n\n## New heading\n\n<a id="unsafe" href="https://example.com"></a>'
	const html = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(markdown, {
				linkPolicy: 'first-party',
				headingIds: true,
			}),
		}),
	)
	expect(html).toContain('<span id="old-heading" aria-hidden="true"></span>')
	expect(html).toContain('id="new-heading"')
	expect(html).not.toContain('<a id="unsafe"')
	expect(await renderMarkdown(markdown)).not.toContain('<span id="old-heading"')
})

test('markdown safety sanitizes raw HTML, blocks unsafe images, and drops unsafe links', async () => {
	const html = await renderMarkdown(
		[
			'<script>alert(1)</script>',
			'',
			'inline <img src="https://evil.example/x.png" onerror="alert(1)"> html',
			'',
			'<iframe src="https://evil.example"></iframe>',
			'',
			'![badge](https://img.example/badge.svg) and ![local](/logo.png)',
			'',
			'[bad-proto](javascript:alert(1))',
			'',
			'[data-proto](data:text/html,hi)',
			'',
			'[relative](/account/secrets)',
			'',
			'[package-endpoint](https://heykody.dev/@mallory/packages/tracker/app)',
			'',
			'[good](https://example.com/docs) and <https://example.com/auto>',
		].join('\n'),
	)

	expect(html).not.toContain('<script')
	expect(html).not.toContain('alert(1)')
	expect(html).not.toContain('<img')
	expect(html).not.toContain('<iframe')
	expect(html).not.toContain('onerror')
	// Comment-only HTML (guide agent notes) renders as nothing so it does not
	// leak into the page as literal text.
	const withComments = await renderMarkdown(
		'before\n\n<!--\nagent notes: hidden\n-->\n\nafter <!-- inline note --> end',
	)
	expect(withComments).toContain('before')
	expect(withComments).toContain('after')
	expect(withComments).not.toContain('agent notes')
	expect(withComments).not.toContain('inline note')
	expect(withComments).not.toContain('&lt;!--')
	expect(html).toContain(
		'<a href="https://evil.example/x.png" target="_blank" rel="noopener noreferrer nofollow ugc">https://evil.example/x.png</a>',
	)
	expect(html).toContain(
		'<a href="https://img.example/badge.svg" target="_blank" rel="noopener noreferrer nofollow ugc">badge</a>',
	)
	expect(html).toContain('<span>local</span>')
	expect(html).not.toContain('/logo.png')
	expect(html).not.toContain('javascript:')
	expect(html).not.toContain('data:text/html')
	expect(html).not.toContain('/account/secrets')
	expect(html).not.toContain('@mallory')
	expect(html).toContain('<span>bad-proto</span>')
	expect(html).toContain('<span>package-endpoint</span>')
	expect(html).toContain(
		'<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer nofollow ugc">good</a>',
	)
	expect(html).toContain('https://example.com/auto</a>')
})

test('package README imageBaseHref emits img only for in-repo relative images', async () => {
	const markdown = [
		'![poster](./docs/poster.png)',
		'',
		'![nested](poster.png)',
		'',
		'![remote](https://img.example/badge.svg)',
		'',
		'![escape](../secret.png)',
		'',
		'![code](./src/index.ts)',
	].join('\n')

	const withAssets = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(markdown, {
				imageBaseHref: '/@kody/doom/assets',
				imageFromDirectory: '',
			}),
		}),
	)
	expect(withAssets).toContain(
		'<img src="/@kody/doom/assets/docs/poster.png" alt="poster"',
	)
	expect(withAssets).toContain(
		'<img src="/@kody/doom/assets/poster.png" alt="nested"',
	)
	expect(withAssets).not.toContain('<img src="https://img.example')
	expect(withAssets).toContain(
		'<a href="https://img.example/badge.svg" target="_blank" rel="noopener noreferrer nofollow ugc">remote</a>',
	)
	expect(withAssets).toContain('<span>escape</span>')
	expect(withAssets).not.toContain('secret.png')
	expect(withAssets).not.toContain('src/index.ts')

	const fromDocs = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes('![poster](./poster.png)', {
				imageBaseHref: '/@kody/doom/assets',
				imageFromDirectory: 'docs',
			}),
		}),
	)
	expect(fromDocs).toContain(
		'<img src="/@kody/doom/assets/docs/poster.png" alt="poster"',
	)

	const defaultPolicy = await renderMarkdown('![poster](./docs/poster.png)')
	expect(defaultPolicy).not.toContain('<img')
	expect(defaultPolicy).toContain('<span>poster</span>')
})

test('blogImages emits lazy img only for /images/ paths; other hrefs stay links', async () => {
	const markdown = [
		'![Package files page](/images/blog/kody-weekly-2026-10-30/package-files.webp)',
		'',
		'![remote](https://img.example/shot.webp)',
		'',
		'![protocol-relative](//img.example/shot.webp)',
		'',
		'![query](/images/blog/post/shot.webp?v=2)',
		'',
		'![other-path](/logo.png)',
		'',
		'![upper](/images/blog/Post/Shot.webp)',
	].join('\n')

	const withBlogImages = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(markdown, { blogImages: true }),
		}),
	)
	expect(withBlogImages.match(/<img /g)?.length).toBe(1)
	expect(withBlogImages).toMatch(
		/<img src="[^"]*images\/blog\/kody-weekly-2026-10-30\/package-files\.webp" alt="Package files page" loading="lazy" decoding="async"\/>/,
	)
	expect(withBlogImages).toContain(
		'<a href="https://img.example/shot.webp" target="_blank" rel="noopener noreferrer nofollow ugc">remote</a>',
	)
	expect(withBlogImages).toContain('<span>protocol-relative</span>')
	expect(withBlogImages).toContain('<span>query</span>')
	expect(withBlogImages).toContain('<span>other-path</span>')
	expect(withBlogImages).toContain('<span>upper</span>')

	const defaultPolicy = await renderMarkdown(
		'![Package files page](/images/blog/post/package-files.webp)',
	)
	expect(defaultPolicy).not.toContain('<img')
	expect(defaultPolicy).toContain('<span>Package files page</span>')
})

test('first-party heading ids are unique and use parsed heading text', async () => {
	const html = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(
				'## Josh Tomaino\n\n## Josh Tomaino\n\n## **Install** `CLI`',
				{ headingOffset: 0, headingIds: true },
			),
		}),
	)

	expect(html).toContain('id="josh-tomaino"')
	expect(html).toContain('id="josh-tomaino-2"')
	expect(html).toContain('aria-label="Install CLI"')
})

test('rendered markdown links allowlist protocols and block user-scope paths', async () => {
	const allowed: Array<[string, string]> = [
		['https://example.com/a', 'https://example.com/a'],
		['http://example.com', 'http://example.com/'],
		['mailto:kody@example.com', 'mailto:kody@example.com'],
		// Benign encoded paths that decode to non-user-scope stay allowed.
		['https://example.com/a%20b', 'https://example.com/a%20b'],
		// Paths that merely contain (not start with) a `packages` segment stay
		// allowed — only the mount shape is refused.
		[
			'https://github.com/orgs/example/packages',
			'https://github.com/orgs/example/packages',
		],
	]
	for (const [href, expected] of allowed) {
		const html = await renderMarkdown(`[safe](${href})`)
		expect(html).toContain(`href="${expected}"`)
	}

	const refused = [
		'javascript:alert(1)',
		'vbscript:x',
		'data:text/html,hi',
		'/relative/path',
		'relative/path',
		'//protocol-relative.example',
		'https://heykody.dev/@user/packages/app',
		'https://other.example/@user/anything',
		// Repeated slashes collapse in worker routing
		// (`split('/').filter(Boolean)`), so `//@user` must be refused too.
		'https://heykody.dev//@user/packages/app',
		'https://heykody.dev///@user/packages/app',
		// Percent-encoded (and nested-encoded) user scopes must be refused:
		// URL.pathname does not decode, but the server does.
		'https://heykody.dev/%40user/packages/app',
		'https://heykody.dev/%2540user/packages/app',
		'https://heykody.dev/%25252540user/packages/app',
		'https://heykody.dev/%2F@user/x',
		// Undecodable paths fail closed.
		'https://heykody.dev/%E0%A4%A',
		// The per-user package-app subdomain mounts apps at `/packages/...`, so
		// that path shape is refused on every host too (this module cannot know
		// the deployment's package-app domain; same trade-off as the `/@` rule).
		'https://mallory.kodyapps.dev/packages/tracker',
		'https://mallory.kodyapps.dev/packages/tracker/app',
		'https://other.example/packages/x',
		'https://other.example//packages/x',
		'https://other.example/%70ackages/x',
	]
	for (const href of refused) {
		const html = await renderMarkdown(`[unsafe](${href})`)
		expect(html).not.toContain('<a ')
	}
})

test('same-page fragment links render as plain anchors under any link policy', async () => {
	const untrusted = await renderMarkdown(
		'[Who it runs as](#who-the-app-runs-as)',
	)
	expect(untrusted).toContain(
		'<a href="#who-the-app-runs-as">Who it runs as</a>',
	)
	for (const href of ['#', '#a b', '#a#b']) {
		const html = await renderMarkdown(`[bad](<${href}>)`)
		expect(html).not.toContain('<a ')
	}
})

test('first-party guides render tip callouts and details; untrusted details sanitize unsafe attributes', async () => {
	const markdown = [
		'> [!TIP]',
		'> Prefer a [fork](/docs/package-lifecycle) for most use cases.',
		'',
		'<details>',
		'<summary>What is the difference between forking and sharing?</summary>',
		'',
		'**Fork** copies the package. **Share** leaves it in your account.',
		'',
		'</details>',
		'',
		'<details onclick="alert(1)">',
		'<summary>Bad</summary>',
		'',
		'Nope',
		'',
		'</details>',
	].join('\n')

	const firstParty = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(markdown, {
				linkPolicy: 'first-party',
				headingOffset: 0,
			}),
		}),
	)
	expect(firstParty).toContain('data-doc-callout="tip"')
	expect(firstParty).toContain('<strong>Tip</strong>')
	expect(firstParty).toContain('href="/docs/package-lifecycle"')
	expect(firstParty).not.toContain('[!TIP]')
	expect(firstParty).toContain('<details')
	expect(firstParty).toContain('data-doc-disclosure')
	expect(firstParty).toContain(
		'<summary>What is the difference between forking and sharing?</summary>',
	)
	expect(firstParty).toContain('<strong>Fork</strong>')
	expect(firstParty).toContain('<strong>Share</strong>')
	expect(firstParty).not.toContain('onclick')
	expect(firstParty).not.toContain('alert(1)')

	const untrusted = await renderMarkdown(markdown)
	expect(untrusted).toContain('<blockquote>')
	expect(untrusted).toContain('[!TIP]')
	expect(untrusted).not.toContain('data-doc-callout')
	expect(untrusted).toContain('<details')
	expect(untrusted).toContain('<summary>Bad</summary>')
	expect(untrusted).not.toContain('onclick')
	expect(untrusted).not.toContain('alert(1)')
})

test('first-party watch blocks render a lite youtube player; untrusted markdown stays a quote', async () => {
	const markdown = [
		'> [!WATCH] https://youtu.be/_EJTrJFLa3g',
		'> Watch: Make your agent safe and autonomous',
		'',
		'> [!WATCH] https://example.com/watch?v=_EJTrJFLa3g',
		'> Watch: Not YouTube',
	].join('\n')

	const firstParty = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(markdown, {
				linkPolicy: 'first-party',
				headingOffset: 0,
				linkRel: 'noopener noreferrer',
			}),
		}),
	)
	expect(firstParty).toContain('data-doc-youtube')
	expect(firstParty).not.toContain('data-doc-youtube-vertical')
	expect(firstParty).toContain('data-testid="doc-youtube-play"')
	expect(firstParty).toContain('/youtube-thumb/_EJTrJFLa3g')
	expect(firstParty).toContain('Play Make your agent safe and autonomous')
	expect(firstParty).toContain(
		'href="https://www.youtube.com/watch?v=_EJTrJFLa3g"',
	)
	expect(firstParty).toContain('Watch: Make your agent safe and autonomous')
	expect(firstParty).not.toContain('youtube-nocookie.com')
	expect(firstParty).not.toContain('[!WATCH] https://youtu.be/_EJTrJFLa3g')
	expect(firstParty).toContain('<blockquote>')
	expect(firstParty).toContain('Not YouTube')

	const untrusted = await renderMarkdown(markdown)
	expect(untrusted).not.toContain('data-doc-youtube')
	expect(untrusted).not.toContain('youtube-nocookie.com')
	expect(untrusted).toContain('[!WATCH]')
	expect(untrusted).toContain('<blockquote>')
})

test('interactive guides lift only playable clips and their Also watch links, preserving vertical layout', async () => {
	const player = [
		'> [!WATCH-VERTICAL] https://www.youtube.com/watch?v=_EJTrJFLa3g Watch: A',
		'> phone-shot video',
		'',
		'Also watch:',
		'[More videos](https://www.youtube.com/watch?v=QLpTHlQ15Zs).',
	].join('\n')
	const prose = [
		'Intro paragraph.',
		'> An ordinary quote.',
		'> [!TIP] Prefer a fork.',
		'> [!WATCH] _EJTrJFLa3g Watch: Bare id',
		'> [!WATCH-SIDEWAYS] https://youtu.be/_EJTrJFLa3g Watch: Unknown marker',
		'> [!WATCH] https://example.com/watch?v=_EJTrJFLa3g Watch: Wrong host',
		'> [!WATCH] https://youtu.be/_EJTrJFLa3g',
	].join('\n\n')
	expect(extractDocWatchMarkdown(prose)).toBe('')
	const guide = [prose, player, '## Next'].join('\n\n')
	const clip = extractDocWatchMarkdown(guide)
	expect(clip).toBe(player)
	expect(listDocWatchEmbeds(guide).map((embed) => embed.videoId)).toEqual([
		'_EJTrJFLa3g',
	])
	const html = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(clip, {
				linkPolicy: 'first-party',
				headingOffset: 0,
				linkRel: 'noopener noreferrer',
			}),
		}),
	)
	expect(html).toContain('data-doc-youtube-vertical')
	expect(html).toContain('/youtube-thumb/_EJTrJFLa3g')
	expect(html).toContain('Play A phone-shot video')
	expect(html).toContain('More videos')
	expect(html).not.toContain('[!WATCH-VERTICAL]')
})

test('first-party diagram blocks render a registered figure with the quote as its caption', async () => {
	const markdown = [
		'> [!DIAGRAM] placeholder-fill',
		'> Your code sends `{{secret:github}}` and the gateway fills it.',
		'',
		'> [!DIAGRAM] not-a-diagram',
		'> Unknown ids stay a quote.',
	].join('\n')

	const firstParty = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(markdown, {
				linkPolicy: 'first-party',
				headingOffset: 0,
			}),
		}),
	)
	expect(firstParty).toContain('data-doc-diagram="placeholder-fill"')
	expect(firstParty).toMatch(
		/<figcaption[^>]*><p>Your code sends <code>\{\{secret:github\}\}<\/code> and the gateway fills it\.<\/p><\/figcaption>/,
	)
	expect(firstParty).toContain('Kody gateway')
	expect(firstParty).toMatch(
		/<blockquote><p>\[!DIAGRAM\] not-a-diagram\nUnknown ids stay a quote\.<\/p><\/blockquote>/,
	)

	const untrusted = await renderMarkdown(markdown)
	expect(untrusted).not.toContain('data-doc-diagram')
	expect(untrusted).toContain('[!DIAGRAM] placeholder-fill')
})

test('markdown preserves tables, tight task lists, entities, and reference links', async () => {
	const html = await renderMarkdown(
		[
			'| Name | Value |',
			'| :--- | ---: |',
			'| **Key** | `42` |',
			'',
			'- [x] Done',
			'- [ ] Pending',
			'',
			'Fish &amp; chips, [guide][ref].',
			'',
			'[ref]: https://example.com/docs',
		].join('\n'),
	)
	expect(html).toContain('<table>')
	expect(html).toContain('<strong>Key</strong>')
	expect(html).toContain('<code>42</code>')
	expect(html).toContain('text-align:right')
	expect(html).toMatch(/<input type="checkbox" disabled=""[^>]*checked=""/)
	expect(html).not.toContain('<li><p>')
	expect(html).toContain('Fish &amp; chips')
	expect(html).not.toContain('&amp;amp;')
	expect(html).toContain('href="https://example.com/docs"')
})

test('markdown renders footnote text and links', async () => {
	const html = await renderMarkdown(
		'A claim[^source].\n\n[^source]: Supporting evidence.',
	)
	expect(html).toContain('Supporting evidence.')
	expect(html).toContain('aria-label="Footnotes"')
	expect(html).toMatch(/href="#markdown-footnote-[^"]+"/)
})

test('centered HTML block README markup renders safely with CSP-compatible centering', async () => {
	const readme = [
		'<div align="center">',
		'  <h1 align="center"><a href="https://example.app">SampleApp</a></h1>',
		'  <strong align="center">',
		'    Express gratitude and send nice notes',
		'  </strong>',
		'  <p>',
		'    Gratitude is an important part of a healthy relationship.',
		'  </p>',
		'</div>',
	].join('\n')

	const html = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(readme, { headingOffset: 1 }),
		}),
	)

	expect(html).not.toContain('&lt;div')
	expect(html).not.toContain('&lt;h1')
	expect(html).not.toContain('style=')
	expect(html).toContain('data-markdown-align="center"')
	expect(html).toContain('text-align:center')
	expect(html).toContain('margin-inline:auto')
	expect(html).toContain('<h2 data-markdown-align="center"')
	expect(html).not.toContain('<h1')
	expect(html).toContain(
		'<a href="https://example.app/" target="_blank" rel="noopener noreferrer nofollow ugc">SampleApp</a>',
	)
	expect(html).toContain('<strong data-markdown-align="center"')
	expect(html).toContain('Express gratitude and send nice notes')
	expect(html).toContain(
		'Gratitude is an important part of a healthy relationship.',
	)
})

test('sanitized HTML supports GitHub-style formatting, tables, lists, details, images, and markdown inside HTML', async () => {
	const tinyPng =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
	const markdown = [
		'Inline <b>bold</b>, <i>italic</i>, <s>strike</s>, <del>del</del>, <kbd>Ctrl</kbd>+<kbd>K</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <code>x</code>, <br/>next.',
		'',
		'<div align="right">',
		'',
		'## Markdown heading inside div',
		'',
		'</div>',
		'',
		'<details open>',
		'<summary>More details</summary>',
		'',
		'- **Item** one',
		'',
		'</details>',
		'',
		'<table width="100%"><tr><th align="center" colspan="2">Header</th></tr><tr><td width="120" height="40">Cell</td><td><img src="./poster.png" alt="Poster" width="320" height="180" /></td></tr></table>',
		'',
		`<img src="${tinyPng}" alt="Pixel" width="16" height="16" />`,
		'',
		'<ol start="3"><li>Third</li></ol><dl><dt>Term</dt><dd>Def</dd></dl>',
		'',
		'<pre><code>const n = 1</code></pre>',
		'',
		'<blockquote><p>Quoted</p></blockquote>',
	].join('\n')

	const html = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(markdown, {
				headingOffset: 1,
				imageBaseHref: '/@owner/pkg/assets',
			}),
		}),
	)

	expect(html).toContain('<b>bold</b>')
	expect(html).toContain('<i>italic</i>')
	expect(html).toContain('<s>strike</s>')
	expect(html).toContain('<del>del</del>')
	expect(html).toContain('<kbd>Ctrl</kbd>+<kbd>K</kbd>')
	expect(html).toContain('H<sub>2</sub>O')
	expect(html).toContain('x<sup>2</sup>')
	expect(html).toContain('<br/>')
	expect(html).toContain('data-markdown-align="right"')
	expect(html).toContain('text-align:right')
	expect(html).toContain('<h3>Markdown heading inside div</h3>')
	expect(html).toContain('<details open=""')
	expect(html).toContain('<summary>More details</summary>')
	expect(html).toContain('<strong>Item</strong>')
	expect(html).toContain('data-markdown-table=""')
	expect(html).toContain('<table width="100%">')
	expect(html).toMatch(/colspan="2"/i)
	expect(html).toContain('<td width="120" height="40">Cell</td>')
	expect(html).toContain(
		'<img src="/@owner/pkg/assets/poster.png" alt="Poster" width="320" height="180"/>',
	)
	expect(html).toContain(
		`<img src="${tinyPng}" alt="Pixel" width="16" height="16"/>`,
	)
	expect(html).toContain('<ol start="3"><li>Third</li></ol>')
	expect(html).toContain('<dl><dt>Term</dt><dd>Def</dd></dl>')
	expect(html).toContain('<pre><code>const n = 1</code></pre>')
	expect(html).toContain('<blockquote><p>Quoted</p></blockquote>')
})

test('HTML sanitizer strips XSS payloads: scripts, handlers, unsafe URLs, svg/math, styles, forms, and malformed tags', async () => {
	const payloads = [
		'<script>alert(1)</script>',
		'<SCRIPT SRC="https://evil.example/x.js"></SCRIPT>',
		'<script>if (a < b) alert(2)</script>',
		'<img src="./a.png" onerror="alert(3)" onload=alert(4)>',
		'<div onclick="alert(5)" onmouseover=\'alert(6)\' onfocus=alert(7)>Safe text</div>',
		'<a href="javascript:alert(8)">js-link</a>',
		'<a href="JaVaScRiPt:alert(9)">mixed-js</a>',
		'<a href="java&#x09;script:alert(10)">tab-js</a>',
		'<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(11)">entity-js</a>',
		'<a href="vbscript:msgbox(12)">vbs-link</a>',
		'<a href="data:text/html,<script>alert(13)</script>">data-html-link</a>',
		'<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMTQpLz4=" alt="svg-data">',
		'<img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxNSk8L3NjcmlwdD4=" alt="html-data">',
		'<svg onload="alert(16)"><script>alert(17)</script></svg>',
		'<svg><svg></svg><script>alert(18)</script></svg>',
		'<svg><desc><![CDATA[</desc><script>alert(19)</script>]]></svg>',
		'<math><mtext><img src=x onerror=alert(20)></mtext></math>',
		'<math><mi><svg><script>alert(21)</script></svg></mi></math>',
		'<style>body{display:none}</style>',
		'<div style="background:url(javascript:alert(22))">styled</div>',
		'<p align="center;background:red">bad-align</p>',
		'<img src="./a.png" width="100;background:red" height="calc(100px)">',
		'<iframe src="https://evil.example">frame-body</iframe>',
		'<form action="https://evil.example"><input name="pw"><button>Go</button></form>',
		'<object data="https://evil.example/a.swf">obj</object>',
		'<embed src="https://evil.example/a.swf">',
		'<base href="https://evil.example/">',
		'<meta http-equiv="refresh" content="0;url=https://evil.example/">',
		'<link rel="stylesheet" href="https://evil.example/x.css">',
		'<template><script>alert(23)</script></template>',
		'<<script>alert(24)</script>',
		'<scr<script>ipt>alert(25)</scr</script>ipt>',
		'<a href="https://example.com/@mallory/packages/app">user-scope</a>',
		'<a href="https://example.com/outer"><a href="https://example.com/inner">nested</a></a>',
		'<kody-md-slot data-i="0"></kody-md-slot>',
	]

	const html = await renderToString(
		jsx('div', {
			children: renderMarkdownNodes(payloads.join('\n\n'), {
				imageBaseHref: '/@owner/pkg/assets',
			}),
		}),
	)

	expect(html).not.toContain('<script')
	expect(html).not.toContain('alert(')
	expect(html).not.toContain('msgbox(')
	expect(html).not.toContain('onerror')
	expect(html).not.toContain('onload')
	expect(html).not.toContain('onclick')
	expect(html).not.toContain('onmouseover')
	expect(html).not.toContain('onfocus')
	expect(html).not.toContain('javascript:')
	expect(html).not.toContain('vbscript:')
	expect(html).not.toContain('data:text/html')
	expect(html).not.toContain('data:image/svg+xml')
	expect(html).not.toContain('<svg')
	expect(html).not.toContain('<math')
	expect(html).not.toContain('body{display:none}')
	expect(html).not.toContain('style=')
	expect(html).not.toContain('background:red')
	expect(html).not.toContain('calc(100px)')
	expect(html).not.toContain('<iframe')
	expect(html).not.toContain('frame-body')
	expect(html).not.toContain('<form')
	expect(html).not.toContain('<input')
	expect(html).not.toContain('<button')
	expect(html).not.toContain('<object')
	expect(html).not.toContain('<embed')
	expect(html).not.toContain('<base')
	expect(html).not.toContain('<meta')
	expect(html).not.toContain('rel="stylesheet"')
	expect(html).not.toContain('evil.example/x.css')
	expect(html).not.toContain('<template')
	expect(html).not.toContain('@mallory')
	expect(html).not.toContain('<kody-md-slot')
	// Benign text inside sanitized elements stays visible.
	expect(html).toContain('Safe text')
	expect(html).toContain('styled')
	expect(html).toContain('bad-align')
	expect(html).toContain('js-link')
	expect(html).toContain('nested')
})

test('HTML sanitizer handles disclosures without blank lines, list disclosures, linked remote badges, omitted table tags, and mixed paragraphs', async () => {
	// 1. Disclosure without a blank line before </details> does not swallow later sections.
	const tightDetails = await renderMarkdown(
		[
			'<details>',
			'<summary>Toggle</summary>',
			'',
			'Inside body',
			'</details>',
			'',
			'## Following section',
		].join('\n'),
	)
	expect(tightDetails).toMatch(
		/<details[^>]*>\s*<summary>Toggle<\/summary><p>Inside body\s*<\/p><\/details><h4>Following section<\/h4>/,
	)

	// 2. Disclosure inside a markdown list item wraps its body.
	const listDetails = await renderMarkdown(
		[
			'- <details>',
			'  <summary>List toggle</summary>',
			'',
			'  Body in list',
			'',
			'  </details>',
		].join('\n'),
	)
	expect(listDetails).toMatch(
		/<li><style[^>]*>[\s\S]*?<\/style><details[^>]*>\s*<summary>List toggle<\/summary><p>Body in list<\/p><\/details><\/li>/,
	)

	// 3. Remote HTML badge inside a markdown link keeps the outer link destination (no nested <a>).
	const linkedBadge = await renderMarkdown(
		'[<img src="https://img.shields.io/badge/build-passing-green" alt="Build">](https://ci.example.com/run)',
	)
	expect(linkedBadge).toContain('href="https://ci.example.com/run"')
	expect(linkedBadge).not.toContain('href="https://img.shields.io')
	expect(linkedBadge).toContain('<span>Build</span>')

	// 4. HTML table with omitted end tags closes thead/th before tbody.
	const omittedTableTags = await renderMarkdown(
		'<table><thead><tr><th>A<th>B<tbody><tr><td>1<td>2</table>',
	)
	expect(omittedTableTags).toContain(
		'<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
	)

	// 5. HTML <p> wrapping markdown paragraphs does not produce nested <p><p> and keeps paragraphs separated.
	const mixedParagraphs = await renderMarkdown(
		'<p align="center">\n\nFirst paragraph\n\nSecond paragraph\n\n</p>',
	)
	expect(mixedParagraphs).not.toMatch(/<p[^>]*>\s*<p\b/)
	expect(mixedParagraphs).toContain('display:block')
	expect(mixedParagraphs).toContain('First paragraph')
	expect(mixedParagraphs).toContain('Second paragraph')

	// 6. Linked remote badge without alt text keeps clickable fallback text.
	const altlessLinkedBadge = await renderMarkdown(
		'<a href="https://ci.example.com/run"><img src="https://img.shields.io/badge/ok-green"></a>',
	)
	expect(altlessLinkedBadge).toContain('href="https://ci.example.com/run"')
	expect(altlessLinkedBadge).toContain(
		'<span>https://img.shields.io/badge/ok-green</span>',
	)

	// 7. Rejected outer link still allows an inner safe remote image link.
	const rejectedOuterLink = await renderMarkdown(
		'[<img src="https://img.shields.io/badge/ok-green" alt="Status">](/relative/nope)',
	)
	expect(rejectedOuterLink).toContain(
		'<a href="https://img.shields.io/badge/ok-green" target="_blank" rel="noopener noreferrer nofollow ugc">Status</a>',
	)
})
