import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { unlimitedLimit } from '#universal/plans.ts'
import { emailFooterMark, emailHeaderLogo } from './brand-images.ts'
import {
	buildAdvocateReferralEmail,
	buildBillingSuccessEmail,
	buildPastDueEmail,
	buildPaymentFailedEmail,
	buildConnectAgentEmail,
	buildCoolingHomeEmail,
	buildEmailChangedSecurityEmail,
	buildKeepPackageEmail,
	buildPlatformFeedbackAcknowledgementEmail,
	buildPlatformFeedbackOutcomeEmail,
	buildSecondAgentEmail,
	buildUserEntitlementWarningEmail,
	type UserEntitlementWarningInclude,
	buildUserErrorRateEmail,
	buildVerificationEmail,
	buildEmailDestinationVerificationEmail,
	maskEmailAddressForNotice,
} from './messages.ts'
import { renderTransactionalEmail } from './template.ts'
test.each([
	['approaching', 1_600, '1,600', 0.8],
	['reached', 2_150, '2,150', 1.075],
] as const)(
	'monthly usage email at the %s threshold',
	(kind, current, formattedCurrent, percentOfLimit) => {
		const input = {
			appBaseUrl: 'https://kody.codes',
			creditsUrl: 'https://kody.codes/account/usage#credits',
			usageUrl: 'https://kody.codes/account/usage',
			settingsUrl: 'https://kody.codes/org/settings',
			kind,
		}
		const compute = {
			label: 'Unique worker-days',
			current,
			limit: 2_000,
			percentOfLimit,
			whatCounts: 'Detailed definition',
			howToReduce: 'Detailed advice',
		}
		const meter = {
			resource: 'unique_worker_days',
			unitLabel: 'unique worker-days',
		} as const
		const funded = {
			...compute,
			include: {
				...meter,
				creditWallet: 'funded',
				balanceMicroUsd: kind === 'approaching' ? 9_999 : 903_940_000,
			} satisfies UserEntitlementWarningInclude,
		}
		const fundedEmail = buildUserEntitlementWarningEmail({
			...input,
			warnings: [funded],
		})
		const approachingSubject = '80% of monthly included unique worker-days used'
		const tipsUrl = 'https://kody.codes/docs/platform-efficiency#usage-warnings'
		expect(fundedEmail.subject).toBe(
			kind === 'reached'
				? 'Now using prepaid credits for unique worker-days'
				: approachingSubject,
		)
		for (const body of [fundedEmail.html, fundedEmail.text]) {
			expect(body).toContain(
				`${formattedCurrent} / 2,000 unique worker-days ($0.004 each from credits past the include)`,
			)
			expect(body).toContain('runs can continue on prepaid credits')
			expect(body).toContain(
				kind === 'reached' ? 'Balance: $903.94' : 'Balance: less than $0.01',
			)
			expect(body).not.toMatch(
				/stops|Detailed definition|Detailed advice|covers an estimated/,
			)
		}
		expect(fundedEmail.html).toContain('>How this works &amp; tips</a>')
		expect(fundedEmail.html).toContain(`href="${tipsUrl}"`)
		expect(fundedEmail.html).toContain(`href="${input.settingsUrl}"`)
		expect(fundedEmail.text).toContain(`How this works & tips: ${tipsUrl}`)
		expect(fundedEmail.text).toContain(
			`Turn off usage warnings in Organization settings: ${input.settingsUrl}`,
		)

		const emptyEmail = buildUserEntitlementWarningEmail({
			...input,
			warnings: [{ ...compute, include: { ...meter, creditWallet: 'empty' } }],
		})
		expect(emptyEmail.subject).toBe(
			kind === 'reached'
				? "You've used your monthly included unique worker-days"
				: approachingSubject,
		)
		for (const body of [emptyEmail.text, emptyEmail.html]) {
			expect(body).toContain(
				'runs stop at the applicable limit without credits',
			)
			expect(body).toContain('View credits')
			expect(body).not.toContain('Balance:')
		}

		const adjustedEmail = buildUserEntitlementWarningEmail({
			...input,
			warnings: [
				{
					...compute,
					include: {
						...meter,
						creditWallet: 'empty',
						adjustedStopLimit: 3_000,
					},
				},
			],
		})
		expect(adjustedEmail.text).toContain(
			'stops at 3,000 unique worker-days without credits',
		)

		const unlimitedEmail = buildUserEntitlementWarningEmail({
			...input,
			warnings: [
				{
					...compute,
					include: {
						...meter,
						creditWallet: 'empty',
						adjustedStopLimit: unlimitedLimit,
					},
				},
			],
		})
		expect(unlimitedEmail.subject).toBe(emptyEmail.subject)
		for (const body of [unlimitedEmail.text, unlimitedEmail.html]) {
			expect(body).toContain('/ 2,000 unique worker-days')
			expect(body).toContain('View usage')
			expect(body).not.toMatch(
				/9,007,199,254,740,991|runs stop|view credits|prepaid credits/i,
			)
		}

		const mixedEmail = buildUserEntitlementWarningEmail({
			...input,
			warnings: [
				{
					label: 'Execute quota',
					current: Math.min(percentOfLimit, 1) * 100,
					limit: 100,
					percentOfLimit: Math.min(percentOfLimit, 1),
				},
				funded,
			],
		})
		expect(mixedEmail.subject).toBe(
			`Kody usage and plan limits: ${kind === 'reached' ? '100%' : '80%'} used`,
		)
		expect(mixedEmail.text).toContain('monthly includes and plan limits')
		expect(mixedEmail.text).toContain('Execute quota')
		expect(mixedEmail.text).toContain('prepaid credits cover monthly overages')
	},
)

test.each([
	['durable_object_rows_read', 'Rows read', 'rows read', 'rows read'],
	['customer_code_cpu_ms', 'CPU time (ms)', 'CPU-ms', 'CPU time'],
] as const)(
	'monthly usage subjects name the single tripped meter: %s',
	(resource, label, unitLabel, subjectMeter) => {
		const email = buildUserEntitlementWarningEmail({
			appBaseUrl: 'https://kody.codes',
			creditsUrl: 'https://kody.codes/account/usage#credits',
			usageUrl: 'https://kody.codes/account/usage',
			settingsUrl: 'https://kody.codes/org/settings',
			kind: 'reached',
			warnings: [
				{
					label,
					current: 1_000_000,
					limit: 1_000_000,
					percentOfLimit: 1,
					include: {
						resource,
						unitLabel,
						creditWallet: 'funded',
						balanceMicroUsd: 10_000_000,
					},
				},
			],
		})
		expect(email.subject).toBe(`Now using prepaid credits for ${subjectMeter}`)
	},
)

test('transactional Markdown renders headings and links in HTML and plain text', () => {
	const email = renderTransactionalEmail({
		appBaseUrl: 'https://kody.codes',
		subject: 'Incident update',
		preheader: 'The service recovered',
		heading: 'Incident update',
		markdownBody: '## Recovery\n\n[Read more](https://status.example.com/).',
	})

	expect(email.html).toMatch(/<h2[^>]*>Recovery<\/h2>/)
	expect(email.html).toContain('href="https://status.example.com/"')
	expect(email.html).not.toContain('## Recovery')
	expect(email.text).toBe(
		'Incident update\n\nRecovery\n\nRead more (https://status.example.com/).',
	)
})

test('transactional emails escape untrusted content and put action URLs in both parts', () => {
	const email = renderTransactionalEmail({
		appBaseUrl: 'https://kody.codes',
		subject: 'Subject <script>',
		preheader: 'Preheader "quoted"',
		heading: 'Heading & more',
		body: ['Body <b>text</b>'],
		action: {
			label: 'Do the thing',
			url: 'https://kody.codes/verify-email?token=a&redirectTo=/x',
		},
		afterAction: ['Expires soon.'],
		footnote: 'Ignore if unexpected.',
		unsubscribe: {
			label: 'Unsubscribe from tips',
			url: 'https://kody.codes/unsubscribe/tips?token=abc',
		},
	})

	expect(email.html).not.toContain('<script>')
	expect(email.html).toContain('Heading &amp; more')
	expect(email.html).toContain('Body &lt;b&gt;text&lt;/b&gt;')
	expect(email.html).toContain(
		'https://kody.codes/verify-email?token=a&amp;redirectTo=/x',
	)
	expect(email.text).toContain(
		'Do the thing: https://kody.codes/verify-email?token=a&redirectTo=/x',
	)
	expect(email.html).toContain('Unsubscribe from tips')
	expect(email.html).toContain('https://kody.codes/unsubscribe/tips?token=abc')
	expect(email.text).toContain(
		'Unsubscribe from tips: https://kody.codes/unsubscribe/tips?token=abc',
	)

	const verificationUrl = 'https://kody.codes/verify-email?token=abc123'
	const verification = buildVerificationEmail({
		appBaseUrl: 'https://kody.codes',
		verificationUrl,
	})
	expect(verification.html).toContain(verificationUrl)
	expect(verification.text).toContain(verificationUrl)

	const destinationUrl =
		'https://kody.codes/verify-email-destination?token=abc123'
	const destination = buildEmailDestinationVerificationEmail({
		appBaseUrl: 'https://kody.codes',
		destinationEmail: 'phone@example.com',
		verificationUrl: destinationUrl,
	})
	expect(destination.html).toContain(destinationUrl)
	expect(destination.text).toContain(destinationUrl)
	expect(destination.html).toContain('phone@example.com')

	const warning = buildUserEntitlementWarningEmail({
		appBaseUrl: 'https://kody.codes',
		creditsUrl: 'https://kody.codes/account/usage#credits',
		usageUrl: 'https://kody.codes/account/usage',
		settingsUrl: 'https://kody.codes/org/settings',
		kind: 'approaching',
		warnings: [
			{
				label: 'unique execute workers per day',
				resource: 'execute_unique_workers_per_day',
				current: 200,
				limit: 250,
				percentOfLimit: 0.8,
			},
		],
	})
	expect(warning.subject).toContain('approaching')
	expect(warning.html).toContain('https://kody.codes/account/usage#credits')
	expect(warning.text).toContain('https://kody.codes/account/usage')
	expect(warning.html).toContain('200 of 250 (80%)')
	expect(warning.html).toContain('https://kody.codes/docs/local-execute')
	expect(warning.text).toContain('https://kody.codes/docs/local-execute')

	const reached = buildUserEntitlementWarningEmail({
		appBaseUrl: 'https://kody.codes',
		creditsUrl: 'https://kody.codes/account/usage#credits',
		usageUrl: 'https://kody.codes/account/usage',
		settingsUrl: 'https://kody.codes/org/settings',
		kind: 'reached',
		warnings: [
			{
				label: 'unique execute workers per day',
				resource: 'execute_unique_workers_per_day',
				current: 250,
				limit: 250,
				percentOfLimit: 1,
			},
		],
	})
	expect(reached.subject).toContain('reached')
	expect(reached.html).toContain('250 of 250 (100%)')
	expect(reached.text).toContain('https://kody.codes/docs/local-execute')

	const storageOnly = buildUserEntitlementWarningEmail({
		appBaseUrl: 'https://kody.codes',
		creditsUrl: 'https://kody.codes/account/usage#credits',
		usageUrl: 'https://kody.codes/account/usage',
		settingsUrl: 'https://kody.codes/org/settings',
		kind: 'reached',
		warnings: [
			{
				label: 'storage bytes',
				resource: 'storage_bytes',
				current: 1_000_000,
				limit: 1_000_000,
				percentOfLimit: 1,
			},
		],
	})
	expect(storageOnly.text).not.toContain('/docs/local-execute')

	const connect = buildConnectAgentEmail({
		appBaseUrl: 'https://kody.codes',
		onboardingUrl: 'https://kody.codes/onboarding',
	})
	expect(connect.html).toContain('https://kody.codes/onboarding')
	expect(connect.text).toContain('https://kody.codes/onboarding')

	const keep = buildKeepPackageEmail({
		appBaseUrl: 'https://kody.codes',
		onboardingUrl: 'https://kody.codes/onboarding',
		clientLabel: 'Cursor',
	})
	expect(keep.subject).toContain('Cursor')
	expect(keep.html).toContain('https://kody.codes/onboarding')
	const keepFallback = buildKeepPackageEmail({
		appBaseUrl: 'https://kody.codes',
		onboardingUrl: 'https://kody.codes/onboarding',
		clientLabel: 'your agent',
	})
	expect(keepFallback.text).toMatch(/your agent/i)
	expect(keep.html).toContain('<blockquote')
	expect(keep.html).toContain('Let&#39;s talk about how we can use Kody')

	const second = buildSecondAgentEmail({
		appBaseUrl: 'https://kody.codes',
		portabilityUrl: 'https://kody.codes/guides/portability',
	})
	expect(second.html).toContain('https://kody.codes/guides/portability')
	expect(second.text).not.toContain('/account/billing')

	const secondWithTrial = buildSecondAgentEmail({
		appBaseUrl: 'https://kody.codes',
		portabilityUrl: 'https://kody.codes/guides/portability',
		trialUrl: 'https://kody.codes/account/billing',
	})
	expect(secondWithTrial.text).toContain('https://kody.codes/account/billing')

	const cooling = buildCoolingHomeEmail({
		appBaseUrl: 'https://kody.codes',
		onboardingUrl: 'https://kody.codes/onboarding',
	})
	expect(cooling.html).toContain('https://kody.codes/onboarding')

	const advocate = buildAdvocateReferralEmail({
		appBaseUrl: 'https://kody.codes',
		shareUrl: 'https://kody.codes/?ref=kentcdodds',
	})
	expect(advocate.subject).toBe('Share Kody (and get a month free)')
	expect(advocate.html).toContain('https://kody.codes/?ref=kentcdodds')
	expect(advocate.text).toContain(
		'mailto:me@kentcdodds.com?subject=Kody%20testimonial',
	)

	const paymentFailed = buildPaymentFailedEmail({
		appBaseUrl: 'https://kody.codes',
		billingUrl: 'https://kody.codes/account/billing',
	})
	expect(paymentFailed.html).toContain('data-error-agent-prompt')
	expect(paymentFailed.html).toContain('Paste this prompt')
	expect(paymentFailed.text).toContain('billing_payment_failed')
	expect(paymentFailed.text).toContain('/account/billing')

	const pastDue = buildPastDueEmail({
		appBaseUrl: 'https://kody.codes',
		billingUrl: 'https://kody.codes/account/billing',
	})
	expect(pastDue.html).toContain('data-error-agent-prompt')
	expect(pastDue.text).toContain('billing_past_due')

	const billing = buildBillingSuccessEmail({
		appBaseUrl: 'https://kody.codes',
		billingUrl: 'https://kody.codes/account/billing',
		discordUrl: 'https://kcd.im/kody-discord',
		planLabel: 'Pro',
	})
	expect(billing.subject).toContain('Pro')
	expect(billing.html).toContain('https://kcd.im/kody-discord')
	expect(billing.text).toContain('https://kody.codes/account/billing')

	const errorRate = buildUserErrorRateEmail({
		appBaseUrl: 'https://kody.codes',
		activityUrl: 'https://kody.codes/account/activity',
		supportUrl: 'https://kody.codes/support',
		errorCount: 10,
		eventCount: 40,
	})
	expect(errorRate.html).toContain('https://kody.codes/account/activity')
	expect(errorRate.text).toContain('/support')
	expect(errorRate.html).toContain('25%')
	expect(errorRate.text).not.toContain('most recent open failure')

	const namedErrorRate = buildUserErrorRateEmail({
		appBaseUrl: 'https://kody.codes',
		activityUrl: 'https://kody.codes/account/activity',
		supportUrl: 'https://kody.codes/support',
		errorCount: 10,
		eventCount: 40,
		failingRuns: [
			{
				label: 'Package <b>review-ticket</b>',
				error: 'Request refused (credential_placement_refused, slot "token")',
				runUrl: 'https://kody.codes/account/activity/run-1',
			},
		],
	})
	expect(namedErrorRate.text).toContain(
		'Package <b>review-ticket</b> failed: Request refused (credential_placement_refused, slot "token") Open the run: https://kody.codes/account/activity/run-1',
	)
	expect(namedErrorRate.html).toContain('Package &lt;b&gt;review-ticket')
	expect(namedErrorRate.html).not.toContain('<b>review-ticket</b>')
	expect(namedErrorRate.html).toMatch(
		/<a href="https:\/\/kody\.codes\/account\/activity\/run-1"[^>]*>Open the run<\/a>/,
	)
	expect(namedErrorRate.text).toContain('most recent open failure')

	const acknowledgement = buildPlatformFeedbackAcknowledgementEmail({
		appBaseUrl: 'https://kody.codes',
		feedbackId: 'feedback-<script>1</script>',
		content: {
			summary: 'Clearer setup',
			details: 'The first step was confusing.',
		},
	})
	expect(acknowledgement.html).toContain('metaPlatformFeedbackGet')
	expect(acknowledgement.html).toContain(
		'feedback-&lt;script&gt;1&lt;/script&gt;',
	)
	expect(acknowledgement.html).not.toContain('<script>1</script>')
	expect(acknowledgement.text).toContain('metaPlatformFeedbackGet')

	const hostileSummary = '</p><script>alert(1)</script>Setup is confusing'
	const genericResolved = buildPlatformFeedbackOutcomeEmail({
		appBaseUrl: 'https://kody.codes',
		feedbackId: 'feedback-1',
		status: 'resolved',
		summary: hostileSummary,
		includeTitleInSubject: true,
	})
	expect(genericResolved.subject).toBe(`Re: Kody feedback: ${hostileSummary}`)
	expect(genericResolved.html).not.toContain('<script>')
	expect(genericResolved.html).toContain(
		'&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;Setup is confusing',
	)
	expect(genericResolved.text).toContain(`"${hostileSummary}"`)

	const dismissedWithNote = buildPlatformFeedbackOutcomeEmail({
		appBaseUrl: 'https://kody.codes',
		feedbackId: 'feedback-1',
		status: 'dismissed',
		summary: hostileSummary,
		includeTitleInSubject: true,
		userMessage: 'We shipped a clearer setup path. <em>Thanks</em>.',
		prUrls: ['https://github.com/example/repo/pull/42'],
	})
	expect(dismissedWithNote.subject).toBe(genericResolved.subject)
	expect(dismissedWithNote.html).toContain(
		'closed it without a product change this time',
	)
	expect(dismissedWithNote.html).toContain(
		'We shipped a clearer setup path. &lt;em&gt;Thanks&lt;/em&gt;.',
	)
	expect(dismissedWithNote.html).not.toContain('<em>Thanks</em>')
	expect(dismissedWithNote.html).toContain(
		'href="https://github.com/example/repo/pull/42"',
	)
	expect(dismissedWithNote.text).toContain(
		'https://github.com/example/repo/pull/42',
	)
})

test('email-changed security notice masks the new address and keeps the this-wasnt-me path', () => {
	expect(maskEmailAddressForNotice('new-login@example.com')).toBe(
		'n***@example.com',
	)
	expect(maskEmailAddressForNotice('Ab@Example.COM')).toBe('a***@example.com')
	expect(maskEmailAddressForNotice('a@example.com')).toBe('***@example.com')
	expect(maskEmailAddressForNotice('not-an-email')).toBe('***')

	const email = buildEmailChangedSecurityEmail({
		appBaseUrl: 'https://kody.codes',
		oldEmail: 'old@example.com',
		newEmail: 'new-login@example.com',
		changedAt: new Date('2026-10-27T12:34:56.789Z'),
		accountUrl: 'https://kody.codes/account',
		resetPasswordUrl: 'https://kody.codes/reset-password',
		supportEmail: 'support@kody.codes',
		ip: '203.0.113.10',
		userAgent: 'Mozilla/5.0',
		country: 'US',
	})
	expect(email.subject).toBe('Your Kody account email was changed')
	expect(email.text).toContain('old@example.com')
	expect(email.text).toContain('n***@example.com')
	expect(email.text).not.toContain('new-login@example.com')
	expect(email.text).toContain('2026-10-27T12:34:56Z (UTC)')
	expect(email.text).toContain('IP 203.0.113.10')
	expect(email.text).toContain('country US')
	expect(email.text).toContain('browser Mozilla/5.0')
	expect(email.text).toContain('https://kody.codes/account')
	expect(email.text).toContain('https://kody.codes/reset-password')
	expect(email.text).toContain('support@kody.codes')
})

test('hosted email images exist as PNGs at twice their display size', () => {
	const email = buildVerificationEmail({
		appBaseUrl: 'https://kody.codes',
		verificationUrl: 'https://kody.codes/verify-email?token=abc123',
	})

	for (const image of [emailHeaderLogo, emailFooterMark]) {
		expect(email.html).toContain(
			`<img src="https://kody.codes${image.src}" alt="Kody" width="${image.width}" height="${image.height}"`,
		)
		const png = readFileSync(
			fileURLToPath(new URL(`../../../public${image.src}`, import.meta.url)),
		)
		expect(png.readUInt32BE(16)).toBe(image.width * 2)
		expect(png.readUInt32BE(20)).toBe(image.height * 2)
	}
	expect(email.html).not.toContain('.svg')
})

test('transactional email template adds inline narrow-screen wrapping while preserving exact text and links', () => {
	const longOrg =
		'superlongorganizationnamewithoutspacesfornarrowviewporttesting'
	const longHost =
		'very-long-custom-application-subdomain.engineering-platform.synthetic-organization.example.com'
	const longUrl = `https://${longHost}/account/billing/invoices/2026-12-17/very-long-unbroken-reference-token`

	const email = renderTransactionalEmail({
		appBaseUrl: 'https://kody.codes',
		subject: `Billing and domain update for ${longOrg}`,
		preheader: 'Constrained viewport test',
		heading: `Welcome to ${longOrg}`,
		body: [
			`${longHost} now serves ${longOrg}.`,
			{ text: 'Inspect', link: { label: longHost, url: longUrl } },
		],
		action: { label: `Open_${longOrg}_billing`, url: longUrl },
		secondaryAction: { label: `Manage_${longHost}`, url: `${longUrl}#manage` },
		afterAction: [
			`Direct link: ${longUrl}`,
			{ kind: 'quote', text: `Quoted_${longHost}` },
			{ kind: 'code', text: `Code_${longHost}` },
		],
		footnote: `Notice for ${longOrg} (${longHost}).`,
		unsubscribe: {
			label: `Unsubscribe_${longOrg}`,
			url: `${longUrl}#unsubscribe`,
		},
	})

	expect(email.html.match(/table-layout: fixed; width: 100%;/g)).toHaveLength(2)
	expect(email.html).toMatch(
		/<td class="kody-card" style="[^"]*overflow-wrap: anywhere; word-wrap: break-word; word-break: break-word;/,
	)
	expect(email.html).toMatch(
		/<h1 class="kody-text" style="[^"]*overflow-wrap: anywhere; word-wrap: break-word; word-break: break-word;[^"]*">Welcome to superlongorganizationnamewithoutspacesfornarrowviewporttesting<\/h1>/,
	)
	expect(email.html).toMatch(
		/<a href="https:\/\/very-long-custom-application-subdomain\.engineering-platform\.synthetic-organization\.example\.com\/account\/billing\/invoices\/2026-12-17\/very-long-unbroken-reference-token" class="kody-button" style="[^"]*max-width: 100%;[^"]*overflow-wrap: anywhere; word-wrap: break-word; word-break: break-word;[^"]*">Open_superlongorganizationnamewithoutspacesfornarrowviewporttesting_billing<\/a>/,
	)
	expect(email.html).toMatch(
		/<a href="https:\/\/very-long-custom-application-subdomain\.engineering-platform\.synthetic-organization\.example\.com\/account\/billing\/invoices\/2026-12-17\/very-long-unbroken-reference-token" class="kody-link" style="[^"]*overflow-wrap: anywhere; word-wrap: break-word; word-break: break-all;[^"]*">https:\/\/very-long-custom-application-subdomain\.engineering-platform\.synthetic-organization\.example\.com\/account\/billing\/invoices\/2026-12-17\/very-long-unbroken-reference-token<\/a>/,
	)
	expect(email.html).toContain(`href="${longUrl}"`)
	expect(email.html).toContain(`href="${longUrl}#manage"`)
	expect(email.html).toContain(`href="${longUrl}#unsubscribe"`)
	expect(email.html).toContain(`${longHost} now serves ${longOrg}.`)
	expect(email.text).toContain(`${longHost} now serves ${longOrg}.`)
	expect(email.text).toContain(`Open_${longOrg}_billing: ${longUrl}`)
	expect(email.text).toContain(`Manage_${longHost}: ${longUrl}#manage`)
	expect(email.text).toContain(`Unsubscribe_${longOrg}: ${longUrl}#unsubscribe`)
})
