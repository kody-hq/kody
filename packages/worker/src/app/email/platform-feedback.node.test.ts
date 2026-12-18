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
	expect(email.subject).toBe(
		'Kody feedback: Setup & <b>navigation</b> (ref feedback-<one>)',
	)
	expect(email.html).toContain(`href="${itemUrl}"`)
	expect(email.text).toContain(`View your feedback: ${itemUrl}`)
	expect(email.html).toContain(
		'Title: Setup &amp; &lt;b&gt;navigation&lt;/b&gt;',
	)
	expect(email.html).toContain('The **first step** was confusing.')
	expect(email.html).toContain('&lt;script&gt;test&lt;/script&gt;')
	expect(email.html).not.toContain('<script>')
	expect(email.text).toContain('Title: Setup & <b>navigation</b>')
	expect(email.text).toContain(
		'The **first step** was confusing.\n\n<script>test</script>',
	)
	expect(email.text.trimEnd().endsWith(`Reference: ${feedbackId}`)).toBe(true)
	expect(email.html).toMatch(
		/<td class="kody-muted"[^>]*>[^<]*Reference: feedback-&lt;one&gt;<\/td>/,
	)
	expect(
		email.html.split('<body')[1]?.match(/feedback-&lt;one&gt;/g),
	).toHaveLength(1)
	expect(email.text.match(/feedback-<one>/g)).toHaveLength(1)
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
