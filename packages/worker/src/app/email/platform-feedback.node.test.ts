import { expect, test } from 'vitest'
import {
	buildPlatformFeedbackAcknowledgementEmail,
	buildPlatformFeedbackOutcomeEmail,
} from './messages.ts'

const appBaseUrl = 'https://kody.example'
const feedbackId = 'feedback-<one>'
const itemUrl = 'https://kody.example/account/feedback/feedback-%3Cone%3E'

test('feedback receipt links to the item, safely quotes the submission, and puts the reference in the footer', () => {
	const email = buildPlatformFeedbackAcknowledgementEmail({
		appBaseUrl,
		feedbackId,
		content: {
			summary: 'Setup & <b>navigation</b>',
			details: 'The **first step** was confusing.\n\n<script>test</script>',
		},
	})
	expect(email.subject).toBe('Kody feedback: Setup & <b>navigation</b>')
	expect(email.html).toContain(`href="${itemUrl}"`)
	expect(email.text).toContain(`View your feedback: ${itemUrl}`)
	expect(email.html).toContain(
		'Title: Setup &amp; &lt;b&gt;navigation&lt;/b&gt;',
	)
	expect(email.html).toContain('The <strong>first step</strong> was confusing.')
	expect(email.html).toContain('&lt;script&gt;test&lt;/script&gt;')
	expect(email.html).not.toContain('<script>')
	expect(email.text).toContain('Title: Setup & <b>navigation</b>')
	expect(email.text).toContain(
		'The first step was confusing.\n\n<script>test</script>',
	)
	expect(email.text.trimEnd().endsWith(`Reference: ${feedbackId}`)).toBe(true)
	expect(email.html).toMatch(
		/<td class="kody-muted"[^>]*>[^<]*Reference: feedback-&lt;one&gt;<\/td>/,
	)
	expect(email.html.match(/feedback-&lt;one&gt;/g)).toHaveLength(1)
	expect(email.text.match(/feedback-<one>/g)).toHaveLength(1)
})

test('feedback receipts render styled Markdown and keep the text readable', () => {
	const email = buildPlatformFeedbackAcknowledgementEmail({
		appBaseUrl,
		feedbackId,
		content: {
			summary: 'Setup feedback',
			details: [
				'## Reproduction',
				'',
				'- Open **Setup**.',
				'- Run `check` and wait for *Ready*.',
				'',
				'> Observed',
				'',
				'```txt',
				'check',
				'  ready',
				'```',
				'',
				'Read [the guide](https://example.com/guide).',
				'',
				'Raw <img src=x onerror=alert(1)>. [Run](javascript:alert(1)) [Data](data:text/html,test).',
			].join('\n'),
		},
	})
	expect(email.html).toMatch(/<h2[^>]+style="[^"]+">Reproduction<\/h2>/)
	expect(email.html).toMatch(
		/<ul[^>]*><li>Open <strong>Setup<\/strong>\.<\/li>\s*<li>Run <code[^>]+>check<\/code> and wait for <em>Ready<\/em>\.<\/li><\/ul>/,
	)
	expect(email.html).toMatch(/<blockquote[^>]*><p[^>]*>Observed<\/p>/)
	expect(email.html).toMatch(/<pre[^>]*><code>check\n  ready<\/code><\/pre>/)
	expect(email.html).toContain('href="https://example.com/guide"')
	expect(email.html).toContain('&lt;img src=x onerror=alert(1)&gt;')
	expect(email.html).not.toContain('<img src=x')
	expect(email.html).not.toMatch(/href="(?:javascript|data):/i)
	expect(email.text).toContain(
		'Reproduction\n\n- Open Setup.\n- Run check and wait for Ready.\n\n> Observed\n\ncheck\n  ready\n\nRead the guide (https://example.com/guide).',
	)
	expect(email.text).toContain('Raw <img src=x onerror=alert(1)>. Run Data.')
	expect(email.text).not.toContain(
		'Open your feedback to read the full details.',
	)
})

test('long feedback details are capped without breaking Unicode and point to the full item', () => {
	const email = buildPlatformFeedbackAcknowledgementEmail({
		appBaseUrl,
		feedbackId,
		content: {
			summary: 'Long feedback',
			details: 'x'.repeat(599) + '📌' + 'Not shown',
		},
	})
	for (const body of [email.html, email.text]) {
		expect(body).toContain('x'.repeat(599) + '📌…')
		expect(body).not.toContain('Not shown')
		expect(body).toContain('Open your feedback to read the full details.')
		expect(body).toContain(itemUrl)
	}
})

test.each([
	{
		name: 'bold text',
		markdown: (value: string) => `**${value}**`,
		html: /<strong>x{600}…<\/strong>/,
	},
	{
		name: 'inline code',
		markdown: (value: string) => '`' + value + '`',
		html: /<code[^>]*>x{600}…<\/code>/,
	},
	{
		name: 'a code fence',
		markdown: (value: string) => '```txt\n' + value + '\n```',
		html: /<pre[^>]*><code>x{600}…<\/code><\/pre>/,
	},
	{
		name: 'a link label',
		markdown: (value: string) => `[${value}](https://example.com/omitted)`,
		html: />x{600}…<\/p>/,
	},
])('feedback preview ends cleanly inside $name', ({ markdown, html }) => {
	const email = buildPlatformFeedbackAcknowledgementEmail({
		appBaseUrl,
		feedbackId,
		content: {
			summary: 'Long feedback',
			details: markdown('x'.repeat(600) + 'omitted'),
		},
	})
	expect(email.html).toMatch(html)
	expect(email.text).toContain(
		`\n\n${'x'.repeat(600)}…\n\nOpen your feedback to read the full details.\n\n`,
	)
	expect(email.html).toContain('Open your feedback to read the full details.')
	expect(email.html).not.toContain('omitted')
	expect(email.text).not.toContain('omitted')
})

test.each([
	{ status: 'resolved', followUp: false },
	{ status: 'dismissed', followUp: false },
	{ status: 'resolved', followUp: true },
] as const)(
	'feedback outcome $status ($followUp follow-up) links to the item',
	({ status, followUp }) => {
		const summary = 'Clearer setup'
		const receipt = buildPlatformFeedbackAcknowledgementEmail({
			appBaseUrl,
			feedbackId,
			content: { summary, details: 'The first step was confusing.' },
		})
		const email = buildPlatformFeedbackOutcomeEmail({
			appBaseUrl,
			feedbackId,
			status,
			followUp,
			summary,
			includeTitleInSubject: true,
		})
		expect(email.subject).toBe(`Re: ${receipt.subject}`)
		expect(email.html).toMatch(
			/<a href="https:\/\/kody\.example\/account\/feedback\/feedback-%3Cone%3E"[^>]*>View your feedback<\/a>/,
		)
		expect(email.text).toContain(`View your feedback: ${itemUrl}`)
		expect(email.text).not.toContain(feedbackId)
		expect(email.html).not.toContain('Reference:')
	},
)
