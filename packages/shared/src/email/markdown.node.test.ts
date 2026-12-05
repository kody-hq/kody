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
			'[Script](javascript:alert(1)) [Data](data:text/html,test) [HTTP](http://example.com/) [Credentials](https://user:pass@example.com/) [Empty credentials](https://@example.com/) [Relative](/health) [Valid](https://example.com/)',
		].join('\n'),
	)

	expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
	expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
	expect(html).not.toMatch(/<(script|img)\b/)
	expect(html.match(/href="[^"]+"/g)).toEqual(['href="https://example.com/"'])
	expect(text).toContain(
		'Script Data HTTP Credentials Empty credentials Relative Valid (https://example.com/)',
	)
})
