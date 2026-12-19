import { expect, test } from 'vitest'
import { renderEmailMarkdown } from './markdown.ts'

test('email Markdown produces styled HTML and a clean text alternative', () => {
	const markdown = [
		'---',
		'',
		'# Service update',
		'## Timeline',
		'### Recovery',
		'',
		'The app is **back** and *stable*. See [Status](https://status.example.com/?x=1&y=2) or run `check`.',
		'',
		'- First',
		'- Second',
		'',
		'3. Third',
		'4. Fourth',
		'',
		'> Thank you.',
		'',
		'---',
		'',
		'```html',
		'<sample> & value',
		'```',
	].join('\n')
	const { html, text } = renderEmailMarkdown(markdown)

	expect(html).toMatch(/<h1[^>]*>Service update<\/h1>/)
	expect(html).toMatch(/<h2[^>]*>Timeline<\/h2>/)
	expect(html).toMatch(/<h3[^>]*>Recovery<\/h3>/)
	expect(html).toContain('<p class="kody-text" style=')
	expect(html).toContain('<strong>back</strong> and <em>stable</em>')
	expect(html).toContain('href="https://status.example.com/?x=1&amp;y=2"')
	expect(html).toContain(
		'>Status</a> (<bdi dir="ltr">https://status.example.com/?x=1&amp;y=2</bdi>)',
	)
	expect(html).toMatch(/<code[^>]+>check<\/code>/)
	expect(html).toMatch(/<ul[^>]*><li>First<\/li>\s*<li>Second<\/li><\/ul>/)
	expect(html).toMatch(
		/<ol start="3"[^>]*><li>Third<\/li>\s*<li>Fourth<\/li><\/ol>/,
	)
	expect(html).toContain('<blockquote class="kody-text"')
	expect(html).toContain('<hr class="kody-rule"')
	expect(html).toMatch(
		/<pre[^>]*><code>&lt;sample&gt; &amp; value<\/code><\/pre>/,
	)
	expect(text).toBe(
		'--------\n\nService update\n\nTimeline\n\nRecovery\n\nThe app is back and stable. See Status (https://status.example.com/?x=1&y=2) or run check.\n\n- First\n- Second\n\n3. Third\n4. Fourth\n\n> Thank you.\n\n--------\n\n<sample> & value',
	)
})

test('email Markdown escapes raw HTML and discards unsafe link destinations', () => {
	const { html, text } = renderEmailMarkdown(
		[
			'<script>alert(1)</script>',
			'',
			'Raw <img src=x onerror=alert(1)>.',
			'',
			'![alt <tag>](https://images.example.com/tracker)',
			'',
			'[Script](javascript:alert(1)) [Data](data:text/html,test) [HTTP](http://example.com/) [Credentials](https://user:pass@example.com/) [Empty credentials](https://@example.com/) [Relative](/health) [Valid](https://example.com/)',
		].join('\n'),
	)

	expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
	expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
	expect(html).toContain('alt &lt;tag&gt;')
	expect(html).not.toContain('images.example.com')
	expect(html).not.toMatch(/<(script|img)\b/)
	expect(html.match(/href="[^"]+"/g)).toEqual(['href="https://example.com/"'])
	expect(text).toContain(
		'Script Data HTTP Credentials Empty credentials Relative Valid (https://example.com/)',
	)
})

test('email Markdown does not repeat a URL that is already the link label', () => {
	const url = 'https://example.com/'
	const { html, text } = renderEmailMarkdown(`[${url}](${url})`)

	expect(html).toContain(`>${url}</a></p>`)
	expect(text).toBe(url)
})

test('email Markdown preserves completed, incomplete, and ordinary list items', () => {
	const { html, text } = renderEmailMarkdown(
		'- [x] Fixed\n- [ ] **Investigate**\n- Report',
	)

	expect(html).toContain('<li>[x] Fixed</li>')
	expect(html).toContain('<li>[ ] <strong>Investigate</strong></li>')
	expect(html).toContain('<li>Report</li>')
	expect(text).toBe('- [x] Fixed\n- [ ] Investigate\n- Report')
})

test('email Markdown renders semantic, styled tables and preserves plaintext rows', () => {
	const { html, text } = renderEmailMarkdown(
		'| Check | Result |\n| --- | ---: |\n| **Health** | <ok> |\n| Queue | 2 |',
	)

	expect(html).toMatch(
		/<table[^>]+border-collapse: collapse;[^>]*><thead><tr><th scope="col"[^>]*>Check<\/th>/,
	)
	expect(html).toMatch(
		/<th scope="col"[^>]+text-align: right;[^>]*>Result<\/th><\/tr><\/thead><tbody><tr>/,
	)
	expect(html).toMatch(
		/<td[^>]+border: 1px solid [^;]+; padding: 8px 12px;[^>]*><strong>Health<\/strong><\/td>/,
	)
	expect(html).toMatch(
		/<td[^>]*>&lt;ok&gt;<\/td><\/tr>\s*<tr><td[^>]*>Queue<\/td><td[^>]*>2<\/td><\/tr><\/tbody><\/table>/,
	)
	expect(text).toBe('Check | Result\nHealth | <ok>\nQueue | 2')
})

test('email Markdown labels footnotes by their reference numbers', () => {
	const { html, text } = renderEmailMarkdown(
		'Report[^late] and status[^early].\n\n[^early]: Status detail.\n[^late]: **Report** detail.',
	)

	expect(html).toContain('Report[1] and status[2].')
	expect(html).toContain('[1] <strong>Report</strong> detail.</p>')
	expect(html).toContain('[2] Status detail.</p>')
	expect(text).toBe(
		'Report[1] and status[2].\n\n[1] Report detail.\n\n[2] Status detail.',
	)
})

test('email Markdown previews omit a link whose visible destination would run past the limit', () => {
	const markdown = '[Guide](https://example.com/guide)'
	expect(renderEmailMarkdown(markdown, 8)).toMatchObject({
		text: 'Guide…',
		truncated: true,
	})
	expect(renderEmailMarkdown(markdown, 8).html).not.toContain('href=')
	expect(renderEmailMarkdown(markdown, 33)).toMatchObject({
		text: 'Guide (https://example.com/guide)',
		truncated: false,
	})
})

test('email Markdown previews stop rendering padded table cells at the limit', () => {
	const smallTable = '| A | B |\n| --- | --- |\n| 1 | 2 |'
	expect(renderEmailMarkdown(smallTable, 600)).toEqual({
		...renderEmailMarkdown(smallTable),
		truncated: false,
	})

	const markdown = [
		`|${' X |'.repeat(100)}`,
		`|${' --- |'.repeat(100)}`,
		...Array<string>(100).fill('|'),
	].join('\n')
	expect(renderEmailMarkdown(markdown).html.match(/<td\b/g)).toHaveLength(
		10_000,
	)

	const preview = renderEmailMarkdown(markdown, 600)
	expect(preview.truncated).toBe(true)
	expect(Array.from(preview.text).length).toBeLessThanOrEqual(601)
	expect(preview.text).toMatch(/…$/)
	expect(preview.html.match(/<td\b/g)?.length).toBeLessThan(100)
	expect(preview.html).toContain('</tbody></table>')
})

test('email Markdown previews count paragraph breaks and quote prefixes at the limit', () => {
	const lead = 'x'.repeat(584)
	const markdown = lead + '\n\n> first\n>\n> second'
	const preview = renderEmailMarkdown(markdown, 600)
	expect(preview).toMatchObject({
		text: lead + '\n\n> first\n> \n> s…',
		truncated: true,
	})
	expect(preview.html).toMatch(/>s…<\/p><\/blockquote>/)
})
