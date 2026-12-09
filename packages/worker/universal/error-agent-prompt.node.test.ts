import { expect, test } from 'vitest'
import {
	buildErrorAgentPrompt,
	escapeErrorAgentPromptHtml,
	redactErrorAgentPromptText,
	renderErrorAgentPromptStaticHtml,
} from './error-agent-prompt.ts'

test('redactErrorAgentPromptText strips bearer, jwt, keys, and query secrets', () => {
	expect(
		redactErrorAgentPromptText('Authorization: Bearer abcdefghijklmnop.secret'),
	).toContain(`Bearer [REDACTED]`)
	expect(
		redactErrorAgentPromptText(
			'token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepartishere',
		),
	).toContain('[REDACTED]')
	expect(
		redactErrorAgentPromptText('key sk_live_abcdefghijklmnopqrstuv'),
	).toContain('[REDACTED]')
	expect(
		redactErrorAgentPromptText(
			'https://kody.codes/connect/oauth?code=splendid-secret-code&provider=github',
		),
	).toContain('code=[REDACTED]')
	expect(
		redactErrorAgentPromptText(
			'https://kody.codes/callback?access_token%3Dsuper-secret-token-value-here',
		),
	).toContain('access_token=[REDACTED]')
	expect(
		redactErrorAgentPromptText(
			'Authorization: Bearer abc+def/ghi=padded-token-value',
		),
	).toContain('Bearer [REDACTED]')
	expect(
		redactErrorAgentPromptText(
			'Authorization: Bearer abc+def/ghi=padded-token-value',
		),
	).not.toContain('abc def')
	// Encoded JWT dots (`%2E`): plain matchers stop at `%` and would leave the
	// payload/signature visible if we kept the raw redaction.
	const encodedJwt =
		'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9%2EeyJzdWIiOiIxMjM0NTY3ODkwIn0%2Esignaturepartishere'
	const redactedEncodedJwt = redactErrorAgentPromptText(encodedJwt)
	expect(redactedEncodedJwt).toContain('Bearer [REDACTED]')
	expect(redactedEncodedJwt).not.toContain('signaturepartishere')
	expect(redactedEncodedJwt).not.toContain('%2E')
	expect(
		redactErrorAgentPromptText('password: hunter2-extra-long-value'),
	).toContain('password: [REDACTED]')
	expect(
		redactErrorAgentPromptText(
			'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
		),
	).toBe('[REDACTED]')
})

test('redactErrorAgentPromptText strips Slack, AWS, and base64-alphabet credentials', () => {
	const awsSecret = 'Ab3dEf6Gh9Ik2Lm5No8Pq1Rs4Tu7Vw0Xy/123456'
	const lowercaseOpaque = 'k9/zq2+wm4nx7tb1yv3ce8ra5fs0gh6dj2lp9oux'
	const unpaddedBase64 = 'aB3dE/fG7hI/jK9lM/nO1pQ/rS3tU/vW5xY/zA7bC/dE9fG'
	const upperHeavyAwsSecret = 'wJALRXUTNFEMI/K7MDENG/BPXRFICYEXAMPLEKEY'
	const slackTokens = [
		'xoxb-123456789012-123456789012-rtauditcanary12345678901',
		'xoxp-1234567890-1234567890-abcdefabcdef',
		'xapp-1-A0123456789-1234567890123-abcdef0123456789',
		'xoxe.xoxp-1-Mi0yLTEyMzQ1Njc4OTAtMTIz',
		'github_pat_11ABCDEFG0123456789_abcdefghij',
		'sk-proj-abcdefghijklmnop1234',
		'AIzaSyA-abcdefghijklmnopqrstuvwxyz01',
	]
	for (const token of [
		...slackTokens,
		awsSecret,
		lowercaseOpaque,
		unpaddedBase64,
		upperHeavyAwsSecret,
	]) {
		const redacted = redactErrorAgentPromptText(`found ${token} here`)
		expect(redacted).toBe('found [REDACTED] here')
	}
	expect(redactErrorAgentPromptText(`id AKIAIOSFODNN7EXAMPLE`)).toBe(
		'id [REDACTED]',
	)
	expect(
		redactErrorAgentPromptText(
			'aws_secret_access_key = "wJalrXUtnFEMIbKxEXAMPLEKEYcannotleak"',
		),
	).toBe('aws_secret_access_key = "[REDACTED]"')
	expect(
		redactErrorAgentPromptText(
			'https://bucket.s3.amazonaws.com/a.txt?X-Amz-Signature=abc123&X-Amz-Credential=AKID%2F2026',
		),
	).not.toMatch(/abc123|AKID/)
	expect(
		redactErrorAgentPromptText(
			'https://api.example.com/cb?oauth_token=tok-value&oauth_verifier=ver-value',
		),
	).toBe(
		'https://api.example.com/cb?oauth_token=[REDACTED]&oauth_verifier=[REDACTED]',
	)
	expect(
		redactErrorAgentPromptText(`base64 ${awsSecret.slice(0, 39)}+Q== padded`),
	).toBe('base64 [REDACTED] padded')
	expect(redactErrorAgentPromptText('key sk_live_abcdefghijklmnop1234')).toBe(
		'key [REDACTED]',
	)
	expect(redactErrorAgentPromptText('password=abc"def\'ghi rest')).toBe(
		'password=[REDACTED] rest',
	)
	expect(redactErrorAgentPromptText("client_secret: 'q1\"w2' rest")).toBe(
		"client_secret: '[REDACTED]' rest",
	)
	// Readable text, paths, and digitless identifiers stay legible.
	for (const text of [
		'/@kody/packages/bdc2f958-c419-49b5-a7c7-e4fcd0feeeed/app/index',
		'packages/worker/src/v2/handlers/route1/handler3/index',
		'src/components/v2/UserCard2/settings/page1/index',
		'src/UI/API/V2/Routes/Page1/Settings/Index/Card',
		'packages/worker/src/mcp/capabilities/packages/security-audit-record.ts:3',
		'PackageSecurityAuditRecordInputSchemaValidatorFactory',
		'https://kody.codes/@kody/mau-chart/approve-capabilities',
		'bdc2f958-c419-49b5-a7c7-e4fcd0feeeed',
	]) {
		expect(redactErrorAgentPromptText(text)).toBe(text)
	}
})

test('buildErrorAgentPrompt redacts secrets inside free-form fields', () => {
	const prompt = buildErrorAgentPrompt({
		activity: 'Opened callback with access_token=super-secret-token-value-here',
		errorMessage:
			'Exchange failed for Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature-extra-chars',
	})
	expect(prompt).toContain('access_token=[REDACTED]')
	expect(prompt).not.toContain('super-secret-token-value-here')
	expect(prompt).toContain('Bearer [REDACTED]')
})

test('static HTML block escapes prompt text', () => {
	const html = renderErrorAgentPromptStaticHtml(
		'Exact error: use <script>alert(1)</script> & fail',
	)
	expect(html).toContain('&lt;script&gt;')
	expect(html).toContain('&amp; fail')
	expect(html).not.toContain('<script>alert')
	expect(escapeErrorAgentPromptHtml('<&>')).toBe('&lt;&amp;&gt;')
})

test('static HTML block renders a hidden, non-submitting Copy prompt button', () => {
	const html = renderErrorAgentPromptStaticHtml('Exact error: boom')
	expect(html).toContain(
		'<button type="button" data-error-agent-prompt-copy="" hidden>',
	)
	expect(html).toContain('Copy prompt</span>')
	expect(html).toContain('role="status" aria-live="polite"')
	expect(html).toContain(
		'<pre data-error-agent-prompt-text="" style="margin:0;padding:0.75rem;overflow:auto;white-space:pre-wrap;word-break:break-word;border:1px solid currentColor;border-radius:0.5rem;font-size:0.85rem">Exact error: boom</pre>',
	)
})
