import {
	renderTransactionalEmail,
	type EmailBodyBlock,
} from '#app/email/template.ts'
import { buildPlatformFeedbackEmailSubject } from '#worker/platform-feedback/email-threading.ts'
import type { PlatformFeedbackOutcomeStatus } from '#worker/platform-feedback/types.ts'
import { ERROR_AGENT_PROMPT_ATTR } from '#universal/error-agent-prompt.ts'
import { buildBillingFailureAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import {
	creditDebitRates,
	formatEstimatedCreditMicroUsd,
	formatMicroUsd,
	microUsdPerCent,
	type CreditDebitMeter,
} from '#universal/credits.ts'
import { isUnlimitedLimit } from '#universal/plans.ts'
import { routes } from '#universal/routes.ts'
import { formatCappedPercent } from '#universal/usage-presentation.ts'

function billingFailurePromptBlocks(
	kind: 'payment_failed' | 'past_due',
	errorMessage: string,
) {
	const prompt = buildBillingFailureAgentPrompt({
		kind,
		errorMessage,
		path: '/account/billing',
	})
	return {
		prompt,
		afterAction: [
			'Paste this prompt into Claude, ChatGPT, Grok, or Cursor so your agent can help.',
			{ kind: 'quote' as const, text: prompt },
		],
	}
}

/**
 * Copy for every transactional email, kept free of runtime dependencies so the
 * messages can be rendered and inspected without a running worker.
 * `appBaseUrl` is the origin the Kody mark and other absolute assets are
 * loaded from.
 */

export function buildVerificationEmail(input: {
	appBaseUrl: string
	verificationUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Verify your email to finish setting up Kody',
		preheader: 'One click and Your agents\u2019 cloud is ready.',
		heading: 'Welcome to Kody',
		body: [
			'Kody is Your agents\u2019 cloud: memory, keys, code, and automations, portable across every MCP host.',
			'Verify your email address to activate your account and get started.',
		],
		action: { label: 'Verify email address', url: input.verificationUrl },
		afterAction: ['This link expires in 24 hours.'],
		footnote:
			'If you did not create a Kody account, you can safely ignore this email.',
	})
}

export function buildEmailChangeEmail(input: {
	appBaseUrl: string
	currentEmail: string
	newEmail: string
	verificationUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Verify your new Kody email',
		preheader: `Confirm ${input.newEmail} as your Kody account email.`,
		heading: 'Confirm your new email address',
		body: [
			`We received a request to change your Kody account email from ${input.currentEmail} to ${input.newEmail}.`,
			'Verify the new address to make the change take effect.',
		],
		action: { label: 'Verify new email address', url: input.verificationUrl },
		afterAction: ['This link expires in 24 hours.'],
		footnote:
			'If you did not request this change, you can safely ignore this email — your current address stays in place.',
	})
}

/**
 * Partially mask an address for security notices so the recipient sees that
 * the login email moved without learning the full new local-part from this
 * mail alone (they already know the domain in many cases).
 */
export function maskEmailAddressForNotice(email: string) {
	const trimmed = email.trim().toLowerCase()
	const at = trimmed.indexOf('@')
	if (at <= 0 || at === trimmed.length - 1) return '***'
	const local = trimmed.slice(0, at)
	const domain = trimmed.slice(at + 1)
	if (local.length === 1) return `***@${domain}`
	return `${local.slice(0, 1)}***@${domain}`
}

function formatEmailChangeWhen(changedAt: Date) {
	return `${changedAt.toISOString().replace(/\.\d{3}Z$/, 'Z')} (UTC)`
}

function formatEmailChangeRequestContext(input: {
	ip?: string | null
	userAgent?: string | null
	country?: string | null
}) {
	const parts: Array<string> = []
	const ip = input.ip?.trim()
	if (ip) parts.push(`IP ${ip}`)
	const country = input.country?.trim()
	if (country) parts.push(`country ${country}`)
	const userAgent = input.userAgent?.trim()
	if (userAgent) {
		const shortened =
			userAgent.length > 160 ? `${userAgent.slice(0, 157)}...` : userAgent
		parts.push(`browser ${shortened}`)
	}
	return parts.length > 0 ? parts.join('; ') : null
}

/** Security notice to the previous login address after an email change commits. */
export function buildEmailChangedSecurityEmail(input: {
	appBaseUrl: string
	oldEmail: string
	newEmail: string
	changedAt: Date
	accountUrl: string
	resetPasswordUrl: string
	supportEmail?: string
	ip?: string | null
	userAgent?: string | null
	country?: string | null
}) {
	const maskedNew = maskEmailAddressForNotice(input.newEmail)
	const supportEmail = input.supportEmail?.trim() || 'support@kody.codes'
	const requestContext = formatEmailChangeRequestContext(input)
	const body = [
		`The login email on your Kody account was changed from ${input.oldEmail} to ${maskedNew}.`,
		`When: ${formatEmailChangeWhen(input.changedAt)}.`,
	]
	if (requestContext) {
		body.push(`Request details: ${requestContext}.`)
	}
	body.push(
		'If this was you, no action is needed. If it was not, secure the account immediately.',
	)

	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your Kody account email was changed',
		preheader: `Login email moved to ${maskedNew}.`,
		heading: 'Your account email was changed',
		body,
		action: { label: 'Open account settings', url: input.accountUrl },
		secondaryAction: {
			label: 'Reset your password',
			url: input.resetPasswordUrl,
		},
		afterAction: [
			`This wasn't you? Reset your password, review sign-in methods on your account, and email ${supportEmail}.`,
		],
		footnote: `We sent this to ${input.oldEmail} because it was the previous login address. Contact ${supportEmail} if you need help recovering access.`,
	})
}

export function buildAccountDeviceSignInApprovedEmail(input: {
	appBaseUrl: string
	email: string
	approvedAt: Date
	requester: string
	location: string | null
	accountUrl: string
	resetPasswordUrl: string
	supportEmail?: string
}) {
	const supportEmail = input.supportEmail?.trim() || 'support@kody.codes'
	const body = [
		`You approved a sign-in on another device, so a browser is now signed in to your full Kody account (${input.email}).`,
		`When: ${formatEmailChangeWhen(input.approvedAt)}.`,
		`Browser: ${input.requester}.`,
		`Approximate location: ${input.location ?? 'unknown'}.`,
		'If this was you, no action is needed. If it was not, someone may have tricked you into approving a code: secure the account immediately.',
	]
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'A browser signed in to your Kody account',
		preheader: `New sign-in from ${input.requester}.`,
		heading: 'A browser signed in to your account',
		body,
		action: { label: 'Open account settings', url: input.accountUrl },
		secondaryAction: {
			label: 'Reset your password',
			url: input.resetPasswordUrl,
		},
		afterAction: [
			`This wasn't you? Reset your password (that signs every browser out) and email ${supportEmail}.`,
		],
		footnote:
			'We send this every time a sign-in on another device is approved for your account.',
	})
}

export function buildEmailDestinationVerificationEmail(input: {
	appBaseUrl: string
	destinationEmail: string
	verificationUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Verify this Kody email destination',
		preheader: `Confirm ${input.destinationEmail} so emailSend can use it as a to address.`,
		heading: 'Confirm this email destination',
		body: [
			`We received a request to let emailSend use ${input.destinationEmail} as a destination.`,
			'Verify the address to add it. Kody will still send from your platform inbox address, not from this one.',
		],
		action: {
			label: 'Verify email destination',
			url: input.verificationUrl,
		},
		afterAction: ['This link expires in 24 hours.'],
		footnote:
			'If you did not ask to add this address, you can safely ignore this email.',
	})
}

export function buildEmailClaimReleaseEmail(input: {
	appBaseUrl: string
	email: string
	verificationUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Release this email from your Kody account',
		preheader: `Confirm you want to release ${input.email} so it can open a new Kody account.`,
		heading: 'Release this email address',
		body: [
			`${input.email} is still tied to your Kody account, so it cannot be used to create a second account.`,
			'Confirm this link to drop that claim. Your current login email and account identity stay the same.',
		],
		action: { label: 'Release this email', url: input.verificationUrl },
		afterAction: ['This link expires in 24 hours.'],
		footnote:
			'If you did not ask to release this address, you can safely ignore this email — the claim stays in place.',
	})
}

export function buildDeletedAccountReleaseEmail(input: {
	appBaseUrl: string
	email: string
	verificationUrl: string
	forEmailChange?: boolean
}) {
	if (input.forEmailChange) {
		return renderTransactionalEmail({
			appBaseUrl: input.appBaseUrl,
			subject: 'Release this email address for your Kody account',
			preheader: `Release ${input.email} so it can be used on another Kody account.`,
			heading: 'Release this email address',
			body: [
				`Someone tried to change their Kody account email to ${input.email}, which still belongs to a deleted Kody account.`,
				"Confirm this link to release the address and the deleted account's username. The deleted account can no longer be restored after this.",
			],
			action: { label: 'Release email address', url: input.verificationUrl },
			afterAction: ['This link expires in 24 hours.'],
			footnote:
				'If you did not request this change, you can safely ignore this email. Nothing changes.',
		})
	}
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Start a new Kody account with this email',
		preheader: `Confirm you want to reuse ${input.email} for a new Kody account.`,
		heading: 'Reuse this email for a new account',
		body: [
			`Someone tried to sign up with ${input.email}, which still belongs to a deleted Kody account.`,
			"Confirm this link to release the address and that account's username so you can sign up again. The deleted account can no longer be restored after this.",
		],
		action: { label: 'Release and sign up again', url: input.verificationUrl },
		afterAction: ['This link expires in 24 hours.'],
		footnote:
			'If you did not try to sign up, you can safely ignore this email. Nothing changes.',
	})
}

const userEntitlementWarningKinds = ['approaching', 'reached'] as const

export type UserEntitlementWarningKind =
	(typeof userEntitlementWarningKinds)[number]

export type UserEntitlementWarningInclude = {
	unitLabel: string
	resource: CreditDebitMeter
} & (
	| { creditWallet: 'empty'; adjustedStopLimit?: number }
	| { creditWallet: 'funded'; balanceMicroUsd: number }
)

/** Unique execute workers resource id; drives the local-execute tip in this mail. */
const executeUniqueWorkersPerDayResource = 'execute_unique_workers_per_day'

export function buildUserEntitlementWarningEmail(input: {
	appBaseUrl: string
	creditsUrl: string
	usageUrl: string
	settingsUrl: string
	kind: UserEntitlementWarningKind
	warnings: Array<{
		label: string
		current: number
		limit: number
		percentOfLimit: number
		resource?: string
		whatCounts?: string
		howToReduce?: string
		include?: UserEntitlementWarningInclude
	}>
}) {
	const includes = input.warnings.flatMap((warning) =>
		warning.include ? [{ ...warning, include: warning.include }] : [],
	)
	if (includes.length > 0) {
		const reached = input.kind === 'reached'
		const hasHardLimit = includes.length < input.warnings.length
		const funded = includes.find(
			(warning) => warning.include.creditWallet === 'funded',
		)?.include
		const stops = includes.some(
			({ include }) =>
				include.creditWallet === 'empty' && !hasUnlimitedComputeStop(include),
		)
		const [first, second] = includes
		const meter =
			first && !second
				? first.include.resource === 'customer_code_cpu_ms'
					? 'CPU time'
					: first.include.unitLabel
				: undefined
		const includedUsage = meter ?? 'usage on multiple meters'
		const subject = hasHardLimit
			? `Kody usage and plan limits: ${reached ? '100%' : '80%'} used`
			: reached
				? funded
					? meter
						? `Now using prepaid credits for ${meter}`
						: 'Monthly usage now draws from prepaid credits'
					: `You've used your monthly included ${includedUsage}`
				: meter
					? `80% of monthly included ${meter} used`
					: '80% of monthly includes used on multiple meters'
		const status = reached ? 'used' : 'nearly used'
		const allowance = hasHardLimit
			? 'monthly includes and plan limits'
			: 'monthly allowance'
		const next = funded
			? hasHardLimit
				? 'prepaid credits cover monthly overages'
				: 'runs can continue on prepaid credits'
			: stops
				? 'runs stop at the applicable limit without credits'
				: undefined
		const intro = `You've ${status} the ${allowance} below${next ? `; ${next}` : ''}.`
		return renderTransactionalEmail({
			appBaseUrl: input.appBaseUrl,
			subject,
			preheader: intro,
			heading: subject,
			textOmitsHeading: true,
			body: [
				intro,
				...input.warnings.map((warning) =>
					warning.include
						? formatMonthlyWarning({ ...warning, include: warning.include })
						: formatEntitlementWarningCount(warning),
				),
				...(funded?.creditWallet === 'funded'
					? [
							`Balance: ${funded.balanceMicroUsd < microUsdPerCent ? 'less than $0.01' : formatMicroUsd(funded.balanceMicroUsd)}`,
						]
					: []),
			],
			action:
				funded || stops
					? { label: 'View credits', url: input.creditsUrl }
					: { label: 'View usage', url: input.usageUrl },
			secondaryAction: {
				label: 'How this works & tips',
				url: new URL(
					'/docs/platform-efficiency#usage-warnings',
					input.appBaseUrl,
				).toString(),
			},
			afterAction: [
				{
					kind: 'link',
					label: 'Turn off usage warnings in Organization settings',
					url: input.settingsUrl,
				},
			],
		})
	}

	const copy = entitlementWarningCopy(input.kind)
	const body = input.warnings.map((warning) =>
		[
			formatEntitlementWarningCount(warning),
			warning.whatCounts,
			warning.howToReduce,
		]
			.filter((part): part is string => Boolean(part && part.trim()))
			.join(' '),
	)
	if (
		input.warnings.some(
			(warning) => warning.resource === executeUniqueWorkersPerDayResource,
		)
	) {
		const localExecuteUrl = new URL(
			'/docs/local-execute',
			input.appBaseUrl,
		).toString()
		body.push(
			`You can often avoid this execute quota by running locally with the CLI when the work does not need to stay on Kody: ${localExecuteUrl}`,
		)
	}
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: copy.subject,
		preheader: copy.preheader,
		heading: copy.heading,
		body: [copy.intro, ...body],
		action: { label: 'Add credits', url: input.creditsUrl },
		afterAction: [
			`You can also see every limit on your usage page: ${input.usageUrl}`,
			`To stop these emails, an Owner can turn off Usage warnings in Organization settings: ${new URL('/docs/platform-efficiency#usage-warnings', input.appBaseUrl).toString()}`,
		],
		footnote: copy.footnote,
	})
}

function formatEntitlementWarningCount(warning: {
	label: string
	current: number
	limit: number
	percentOfLimit: number
}) {
	const current = warning.current.toLocaleString('en-US')
	const limit = warning.limit.toLocaleString('en-US')
	const percent = formatCappedPercent(warning.percentOfLimit)
	return `${warning.label}: ${current} of ${limit} (${percent}).`
}

function hasUnlimitedComputeStop(include: UserEntitlementWarningInclude) {
	return (
		include.creditWallet === 'empty' &&
		include.adjustedStopLimit !== undefined &&
		isUnlimitedLimit(include.adjustedStopLimit)
	)
}

function formatMonthlyWarning(warning: {
	current: number
	limit: number
	include: UserEntitlementWarningInclude
}) {
	const { include } = warning
	const current = warning.current.toLocaleString('en-US')
	const limit = warning.limit.toLocaleString('en-US')
	const counts = `${include.resource === 'customer_code_cpu_ms' ? 'CPU time: ' : ''}${current} / ${limit} ${include.unitLabel}`
	if (hasUnlimitedComputeStop(include)) return counts

	const rate = creditDebitRates[include.resource]
	const rateLabel =
		rate.unitsPerPrice === 1
			? `${formatEstimatedCreditMicroUsd(rate.priceMicroUsd)} each`
			: rate.label
	const adjusted =
		include.creditWallet === 'empty' && include.adjustedStopLimit !== undefined
			? `; stops at ${include.adjustedStopLimit.toLocaleString('en-US')} ${include.unitLabel} without credits`
			: ''
	return `${counts} (${rateLabel} from credits past the include${adjusted})`
}

function entitlementWarningCopy(kind: UserEntitlementWarningKind) {
	switch (kind) {
		case 'approaching':
			return {
				subject: "You're approaching a Kody plan limit",
				preheader: 'One or more resources on your plan are over 80%.',
				heading: "You're getting close to a plan limit",
				intro:
					'Just a heads-up: one or more resources on your Kody account are over 80% of your current plan.',
				footnote:
					"You're receiving this because your account is approaching a plan limit.",
			}
		case 'reached':
			return {
				subject: "You've reached a Kody plan limit",
				preheader: 'One or more resources on your plan are at 100%.',
				heading: "You've hit a plan limit",
				intro:
					'Just a heads-up: one or more resources on your Kody account are at their current plan limit.',
				footnote:
					"You're receiving this because your account has reached a plan limit.",
			}
		default: {
			const exhaustive: never = kind
			throw new Error(`Unknown entitlement warning kind: ${String(exhaustive)}`)
		}
	}
}

export const founderWelcomeFromName = 'Kent C. Dodds (Kody)'
const founderWelcomeHeadshotPath = '/images/email/kent-c-dodds.png'

/**
 * One-time personal note from Kent on a new account's first verification.
 * Essential mail: no tips unsubscribe. Replies go to `kent@` (see
 * `sendFounderWelcomeEmail`).
 */
export function buildFounderWelcomeEmail(input: {
	appBaseUrl: string
	onboardingUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Thanks for trying Kody',
		preheader:
			'A quick note from Kent. Hit reply any time, it comes straight to me.',
		heading: 'Thanks for trying Kody',
		body: [
			"Hi, I'm Kent C. Dodds. I built Kody, and I wanted to personally say thank you for signing up. It means a lot.",
			{
				text: 'If you do one thing next, connect the agent you already use (Cursor, Claude, ChatGPT, or any MCP client). It takes about a minute, and then your packages, memory, and secrets follow you everywhere.',
				link: { label: 'Connect your agent', url: input.onboardingUrl },
			},
			'Replying to this email goes straight to me, the founder. Not a support queue and not a bot. I read every reply, so tell me what brought you here, what you hope Kody can do for you, or anything that felt confusing.',
		],
		signature: {
			name: 'Kent C. Dodds',
			title: 'Founder of Kody',
			imagePath: founderWelcomeHeadshotPath,
		},
		footnote:
			"You're receiving this one-time note because you just created a Kody account.",
	})
}

type CampaignUnsubscribe = {
	label: string
	url: string
}

export function buildConnectAgentEmail(input: {
	appBaseUrl: string
	onboardingUrl: string
	unsubscribe?: CampaignUnsubscribe
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Connect the agent you already use',
		preheader: 'Cursor, Claude, ChatGPT, Grok Bot: one connection.',
		heading: 'Connect the agent you already use',
		body: [
			'Your email is verified. Open the agent you already live in and connect Kody as an MCP server.',
			'That one connection is the home: packages of code, memory, secrets, and jobs follow you to every host.',
		],
		action: { label: 'Connect your agent', url: input.onboardingUrl },
		footnote:
			"You're receiving this because you verified a Kody account and have not connected an agent yet.",
		unsubscribe: input.unsubscribe,
	})
}

function capitalizeCampaignLabel(label: string) {
	if (label === '') return label
	return label.charAt(0).toUpperCase() + label.slice(1)
}

export function buildKeepPackageEmail(input: {
	appBaseUrl: string
	onboardingUrl: string
	clientLabel: string
	unsubscribe?: CampaignUnsubscribe
}) {
	const clientLabel = capitalizeCampaignLabel(input.clientLabel)
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: `Keep what ${input.clientLabel} just figured out`,
		preheader: 'Save one working answer as a package.',
		heading: 'Keep what you just figured out',
		body: [
			`You got ${clientLabel} to use Kody to do something. If that was useful, tell ${clientLabel} to save that work as a package so the next session does not start from zero.`,
			'One durable package is enough. You can refine it later.',
		],
		action: { label: 'Save a package', url: input.onboardingUrl },
		afterAction: [
			"And if what it did wasn't useful, then send it this:",
			{ kind: 'quote', text: "Let's talk about how we can use Kody" },
		],
		footnote:
			"You're receiving this because you connected an agent to Kody and have not saved a package yet.",
		unsubscribe: input.unsubscribe,
	})
}

export function buildSecondAgentEmail(input: {
	appBaseUrl: string
	portabilityUrl: string
	trialUrl?: string
	unsubscribe?: CampaignUnsubscribe
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your home works in more than one agent',
		preheader: 'Connect a second host and keep the same memory.',
		heading: 'Bring a second agent home',
		body: [
			'You have a package. Connect a second agent so the same memory, secrets, and packages show up there too.',
		],
		action: { label: 'See how portability works', url: input.portabilityUrl },
		afterAction: input.trialUrl
			? [`A second-agent trial is available on your account: ${input.trialUrl}`]
			: undefined,
		footnote:
			"You're receiving this because you saved a Kody package and have connected one agent.",
		unsubscribe: input.unsubscribe,
	})
}

export function buildCoolingHomeEmail(input: {
	appBaseUrl: string
	onboardingUrl: string
	unsubscribe?: CampaignUnsubscribe
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your home is still here',
		preheader: 'Nothing expired. Pick up when you want.',
		heading: 'Your home is still here',
		body: [
			'Kody still has your packages, memory, and secrets. Nothing expired.',
			'When you want them again, open the agent you already use and connect.',
		],
		action: { label: 'Open Kody', url: input.onboardingUrl },
		footnote:
			"You're receiving this because your Kody account has been quiet. This is the only poke.",
		unsubscribe: input.unsubscribe,
	})
}

const kodyTestimonialMailto =
	'mailto:me@kentcdodds.com?subject=Kody%20testimonial'

export function buildAdvocateReferralEmail(input: {
	appBaseUrl: string
	shareUrl: string
	unsubscribe?: CampaignUnsubscribe
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Share Kody (and get a month free)',
		preheader: 'Invite a friend. Tell us what stuck.',
		heading: 'Share Kody and get a month free',
		body: [
			"You've been using Kody long enough to know if it stuck. Send someone you trust your invite. When they pay their first invoice, you both get a month of Pro.",
			"If you have thirty seconds, reply to this email and tell me what you think about Kody and how you're using it.",
			'– Kent',
		],
		action: { label: 'Open your invite link', url: input.shareUrl },
		secondaryAction: {
			label: 'Email a short testimonial',
			url: kodyTestimonialMailto,
		},
		footnote:
			"You're receiving this because you've been using Kody. This is the only ask.",
		unsubscribe: input.unsubscribe,
	})
}

export function buildBillingSuccessEmail(input: {
	appBaseUrl: string
	billingUrl: string
	discordUrl: string
	planLabel: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: `You're on Kody ${input.planLabel}`,
		preheader: 'Thanks for paying for the volume you actually use.',
		heading: `Welcome to ${input.planLabel}`,
		body: [
			`Your Kody account is now on the ${input.planLabel} plan. Same factory, more room for jobs, workflows, and daily volume.`,
			'Join the Discord if you want help, examples, or to talk to other people building with Kody.',
		],
		action: { label: 'Join the Kody Discord', url: input.discordUrl },
		afterAction: [`You can manage billing anytime: ${input.billingUrl}`],
		footnote: "You're receiving this because you subscribed to a Kody plan.",
	})
}

export function buildCreditsAutoRefilledEmail(input: {
	appBaseUrl: string
	creditsUrl: string
	amountLabel: string
	balanceLabel: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: `Kody added ${input.amountLabel} in credits`,
		preheader: `Auto-refill added ${input.amountLabel}. Balance: ${input.balanceLabel}.`,
		heading: 'Credits auto-refilled',
		body: [
			`Auto-refill added ${input.amountLabel} to your Kody credits. Your balance is now ${input.balanceLabel}.`,
		],
		action: { label: 'Manage credits', url: input.creditsUrl },
		footnote:
			"You're receiving this because auto-refill notices are on. Turn them off on your credits page.",
	})
}

export function buildCreditsMonthlyCapEmail(input: {
	appBaseUrl: string
	creditsUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Kody credits hit your monthly auto-refill cap',
		preheader: 'Auto-refill is paused until next month or a higher cap.',
		heading: 'Monthly auto-refill cap reached',
		body: [
			'Your credits are low, but another auto-refill would pass the monthly cap you set. When credits run out, usage past your monthly include stops. Add credits or raise the cap to keep going.',
		],
		action: { label: 'Manage credits', url: input.creditsUrl },
		footnote:
			"You're receiving this because monthly cap notices are on. Turn them off on your credits page.",
	})
}

export function buildCreditsLowBalanceEmail(input: {
	appBaseUrl: string
	creditsUrl: string
	balanceLabel: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your Kody credits are running low',
		preheader: `Balance: ${input.balanceLabel}.`,
		heading: 'Credits running low',
		body: [
			`Your Kody credit balance is ${input.balanceLabel}. When credits run out, usage past your monthly include stops until you add more.`,
		],
		action: { label: 'Add credits', url: input.creditsUrl },
		footnote:
			"You're receiving this because low-balance notices are on. Turn them off on your credits page.",
	})
}

export function buildPaymentFailedEmail(input: {
	appBaseUrl: string
	billingUrl: string
}) {
	const paymentFailedCopy =
		'Stripe could not charge the card on your Kody subscription. Update your payment method so your paid limits stay in place.'
	const { afterAction } = billingFailurePromptBlocks(
		'payment_failed',
		paymentFailedCopy,
	)
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Kody could not process your payment',
		preheader: 'Update your payment method to keep your paid plan.',
		heading: 'Your payment did not go through',
		body: [paymentFailedCopy],
		action: { label: 'Update billing', url: input.billingUrl },
		afterAction,
		htmlComment: ERROR_AGENT_PROMPT_ATTR,
		footnote:
			"You're receiving this because a Kody subscription payment failed.",
	})
}

export function buildPastDueEmail(input: {
	appBaseUrl: string
	billingUrl: string
}) {
	const pastDueCopy =
		'Your Kody subscription is past due. Your paid limits stay in place while Stripe retries the charge, so nothing stops today — but update your payment method soon. If payment stays failed, the subscription ends and the account returns to the free plan.'
	const { afterAction } = billingFailurePromptBlocks('past_due', pastDueCopy)
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your Kody subscription is past due',
		preheader: 'Your paid plan is waiting on a successful payment.',
		heading: 'Your subscription is past due',
		body: [pastDueCopy],
		action: { label: 'Fix billing', url: input.billingUrl },
		afterAction,
		htmlComment: ERROR_AGENT_PROMPT_ATTR,
		footnote:
			"You're receiving this because your Kody subscription is past due.",
	})
}

export type UserErrorRateEmailRun = {
	/** Package name, or the run's display name when it has no package. */
	label: string
	error: string
	runUrl: string
}

export type PackageOwnerErrorSpikeEmailPackage = {
	kodyId: string
	errors: number
	events: number
	rate: number | null
}

export type PackageOwnerErrorSpikeEmailMetric = {
	metric: string
	errors: number
	events: number
}

export function buildPackageOwnerErrorSpikeEmail(input: {
	appBaseUrl: string
	activityUrl: string
	jobsUrl: string
	supportUrl: string
	ownerLabel: string
	errorCount: number
	eventCount: number
	rate: number | null
	spikeStartedAt: string
	packages: Array<PackageOwnerErrorSpikeEmailPackage>
	byMetric: Array<PackageOwnerErrorSpikeEmailMetric>
}) {
	const percent =
		input.rate != null
			? Math.round(input.rate * 100)
			: input.eventCount > 0
				? Math.round((input.errorCount / input.eventCount) * 100)
				: 0
	const packageLines =
		input.packages.length > 0
			? input.packages.map((pkg) => {
					const pkgPercent =
						pkg.rate != null
							? Math.round(pkg.rate * 100)
							: pkg.events > 0
								? Math.round((pkg.errors / pkg.events) * 100)
								: 0
					return `${pkg.kodyId}: ${pkg.errors.toLocaleString('en-US')} errors / ${pkg.events.toLocaleString('en-US')} runs (${pkgPercent}%)`
				})
			: []
	const metricLines =
		input.byMetric.length > 0
			? input.byMetric.map(
					(row) =>
						`${row.metric}: ${row.errors.toLocaleString('en-US')} errors across ${row.events.toLocaleString('en-US')} events`,
				)
			: []
	const started = formatSpikeStarted(input.spikeStartedAt)
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your Kody packages are erroring heavily right now',
		preheader: `${input.errorCount.toLocaleString('en-US')} errors in the last hour (${percent}%).`,
		heading: 'Package error spike',
		body: [
			`In the last hour, packages owned by ${input.ownerLabel} recorded ${input.errorCount.toLocaleString('en-US')} errors across ${input.eventCount.toLocaleString('en-US')} runs (${percent}%).`,
			`This episode started around ${started}.`,
			...(packageLines.length > 0
				? ['Packages contributing the most errors:', ...packageLines]
				: []),
			...(metricLines.length > 0
				? ['Error volume by kind:', ...metricLines]
				: []),
			'Fix the failing code, disable a broken job or trigger, or pause the package until it is healthy. Review recent runs and job history from the links below.',
		],
		action: { label: 'Review activity', url: input.activityUrl },
		secondaryAction: { label: 'Manage jobs and triggers', url: input.jobsUrl },
		afterAction: [
			'Disable a broken job or trigger from Jobs if the failure is looping.',
			`Support: ${input.supportUrl}`,
		],
		footnote:
			"You're receiving this because a package you publish crossed an hourly error-spike threshold. You will not get another email for this episode until it recovers.",
	})
}

export function buildJobAutoDisabledEmail(input: {
	appBaseUrl: string
	jobsUrl: string
	supportUrl: string
	ownerLabel: string
	jobName: string
	reason: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: `Kody turned off your job "${input.jobName}"`,
		preheader: 'It will not run again until you turn it back on.',
		heading: 'A scheduled job was turned off',
		body: [
			`Kody turned off the scheduled job "${input.jobName}" for ${input.ownerLabel}. Nobody on your account did this; Kody did it because the job could not be scheduled again.`,
			`Reason: ${input.reason}`,
			'The job will not run again until you fix its schedule and turn it back on from Jobs.',
		],
		action: { label: 'Review jobs', url: input.jobsUrl },
		afterAction: [`Support: ${input.supportUrl}`],
		footnote:
			"You're receiving this because Kody turned off a scheduled job on an account you own.",
	})
}

/** CI OIDC trust changed on an org: an issuer, a trust rule, or issuer keys. */
export function buildCiOidcTrustNoticeEmail(input: {
	appBaseUrl: string
	ownerLabel: string
	subject: string
	heading: string
	body: Array<string>
	reviewUrl: string
	supportUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: input.subject,
		preheader: `CI trust for ${input.ownerLabel} changed.`,
		heading: input.heading,
		body: [
			...input.body,
			'If you did not expect this, remove the issuer or trust rule and revoke the profile tokens it issued.',
		],
		action: { label: 'Review profiles', url: input.reviewUrl },
		afterAction: [`Support: ${input.supportUrl}`],
		footnote:
			"You're receiving this because you own an org whose CI token exchange trust changed. These security notices cannot be turned off.",
	})
}

const machineNoticeCopy = {
	elevation: {
		subject: (name: string) => `${name} has more access than you`,
		heading: 'A machine has more access than you',
		body: (name: string) =>
			`${name} is logged in as an account that can do things you cannot. Your runs there use only your own access, but anyone with host access on that machine acts with the machine's access.`,
	},
	misconfigured: {
		subject: (name: string) => `${name} cannot take runs`,
		heading: 'A machine you operate needs a fix',
		body: (name: string) =>
			`${name} cannot take runs until its setup is fixed. Open the machine in Kody to see what is wrong.`,
	},
	open_shell: {
		subject: (name: string) => `${name} gives your runs an unrestricted shell`,
		heading: 'A machine has an unrestricted shell',
		body: (name: string) =>
			`${name} gives ad hoc code and packages owned by the context's org an unrestricted shell. Limit the shell to listed packages, or keep it and dismiss the notice.`,
	},
} as const

export function buildMachineNoticeEmail(input: {
	appBaseUrl: string
	kind: keyof typeof machineNoticeCopy
	machineName: string
	machineUrl: string
	settingsUrl: string
}) {
	const copy = machineNoticeCopy[input.kind]
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: copy.subject(input.machineName),
		preheader: copy.heading,
		heading: copy.heading,
		body: [copy.body(input.machineName)],
		action: { label: 'Open the machine', url: input.machineUrl },
		afterAction: [`Choose which notices you get: ${input.settingsUrl}`],
		footnote:
			"You're receiving this because you can run on, or operate, this machine in Kody.",
	})
}

export function buildPublishHeldForApprovalEmail(input: {
	appBaseUrl: string
	packageName: string
	servingCommit: string
	heldCommit: string
	approvalUrl: string
}) {
	const serving = input.servingCommit.slice(0, 7)
	const held = input.heldCommit.slice(0, 7)
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: `${input.packageName} has a publish waiting for your approval`,
		preheader: `Everyone is still on ${serving} until you approve ${held}.`,
		heading: 'A publish is held for approval',
		body: [
			`A new version of ${input.packageName} was published, but it is not live. It asks for more capabilities than the version you approved, and the app is open to the internet, so Kody is holding it.`,
			`Live now: commit ${serving}. Held: commit ${held}.`,
			'Everyone, including you and the members of your account, keeps using the live commit until you approve the held one. The publish may not have been yours: an agent, a teammate, or an automatic republish can publish this package too.',
		],
		action: { label: 'Review and approve', url: input.approvalUrl },
		footnote:
			"You're receiving this because a publish of a package on an account you own is waiting for your approval.",
	})
}

export function buildCustomDomainActiveEmail(input: {
	appBaseUrl: string
	hostname: string
	/** Where the domain now serves, for example "the app demo". */
	servesLabel: string
	openUrl: string
	openLabel: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: `Your custom domain ${input.hostname} is live`,
		preheader: 'The hostname and its certificate are both active.',
		heading: 'Your custom domain is live',
		body: [
			`${input.hostname} now serves ${input.servesLabel}. The hostname and its HTTPS certificate are both active.`,
			'Kody checked it for you, so there is nothing else to do. Keep the DNS records in place; removing them takes the domain offline.',
		],
		action: { label: input.openLabel, url: input.openUrl },
		footnote:
			"You're receiving this because a custom domain on an account you own just went live.",
	})
}

export function buildCustomDomainNeedsAttentionEmail(input: {
	appBaseUrl: string
	hostname: string
	reason: string
	/** `failed`: Cloudflare reported a terminal error before the 48 hour window ended. */
	cause?: 'timed_out' | 'failed'
	manageUrl: string
	docsUrl: string
}) {
	const failed = input.cause === 'failed'
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: `Your custom domain ${input.hostname} needs attention`,
		preheader: failed
			? 'Cloudflare reported a problem, so Kody stopped checking.'
			: 'It is still not active, so Kody stopped checking.',
		heading: 'A custom domain needs attention',
		body: [
			failed
				? `Cloudflare reported a problem with ${input.hostname} that waiting will not fix, so Kody stopped checking.`
				: `Kody checked ${input.hostname} for 48 hours and it never went active, so Kody stopped checking.`,
			`Reason: ${input.reason}`,
			'Check that every DNS record matches the setup exactly and is DNS only (proxy off). Then sync the domain, and Kody will start checking again.',
		],
		action: { label: 'Review custom domains', url: input.manageUrl },
		afterAction: [`Setup guide: ${input.docsUrl}`],
		footnote:
			"You're receiving this because a custom domain on an account you own needs attention.",
	})
}

function formatSpikeStarted(iso: string) {
	const ms = Date.parse(iso)
	if (!Number.isFinite(ms)) return iso
	return new Date(ms)
		.toISOString()
		.replace('T', ' ')
		.replace(/\.\d{3}Z$/, ' UTC')
}

export function buildUserErrorRateEmail(input: {
	appBaseUrl: string
	activityUrl: string
	supportUrl: string
	errorCount: number
	eventCount: number
	failingRuns?: Array<UserErrorRateEmailRun>
}) {
	const percent =
		input.eventCount > 0
			? Math.round((input.errorCount / input.eventCount) * 100)
			: 0
	const failingRuns = input.failingRuns ?? []
	const firstLabel = failingRuns[0]?.label
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your Kody runs are erroring more than usual',
		preheader: firstLabel
			? `${firstLabel} is among the failures. Here is what went wrong.`
			: 'A look at the failures, and where to get help.',
		heading: 'A few runs need attention',
		body: [
			`This month Kody recorded ${input.errorCount.toLocaleString('en-US')} errors across ${input.eventCount.toLocaleString('en-US')} runs (${percent}%).`,
			...(failingRuns.length > 0
				? [
						failingRuns.length === 1
							? 'The most recent open failure:'
							: 'The most recent open failures:',
						...failingRuns.map((run) => ({
							text: `${run.label} failed: ${run.error}`,
							link: { label: 'Open the run', url: run.runUrl },
						})),
					]
				: []),
			'Review the activity log, or contact support if you need help sorting out the failures.',
		],
		action: { label: 'Review account activity', url: input.activityUrl },
		afterAction: [`Support: ${input.supportUrl}`],
		footnote:
			"You're receiving this because your Kody account crossed an error-rate threshold.",
	})
}

export function buildPlatformFeedbackAcknowledgementEmail(input: {
	appBaseUrl: string
	feedbackId: string
	content?: { summary: string; details: string }
}) {
	const feedbackId = input.feedbackId.trim()
	const body: Array<EmailBodyBlock> = [
		'Thanks for telling us. We received your note and will take a look.',
	]
	if (input.content) {
		body.push(`Title: ${input.content.summary.trim()}`, {
			markdown: input.content.details,
			maxCodePoints: 600,
			truncationNote: 'Open your feedback to read the full details.',
		})
	}
	body.push('Your agent can check status anytime with metaPlatformFeedbackGet.')
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: buildPlatformFeedbackEmailSubject({
			feedbackId,
			summary: input.content?.summary,
		}),
		preheader: 'Thanks. We have your note and will take a look.',
		heading: 'We got your feedback',
		body,
		action: platformFeedbackEmailAction(input.appBaseUrl, feedbackId),
		footnote: `You're receiving this because you sent Kody platform feedback. Reference: ${feedbackId}`,
	})
}

function platformFeedbackEmailAction(appBaseUrl: string, feedbackId: string) {
	return {
		label: 'View your feedback',
		url: new URL(routes.accountFeedbackDetail.href({ feedbackId }), appBaseUrl)
			.href,
	}
}

export function buildPlatformFeedbackOutcomeEmail(input: {
	appBaseUrl: string
	feedbackId: string
	status: PlatformFeedbackOutcomeStatus
	summary: string
	includeTitleInSubject: boolean
	userMessage?: string
	prUrls?: Array<string>
	/** Follow-up note on feedback that was already resolved or dismissed. */
	followUp?: boolean
}) {
	const copy = input.followUp
		? platformFeedbackFollowUpCopy
		: platformFeedbackOutcomeCopy(input.status)
	const userMessage = input.userMessage?.trim()
	const prUrls = (input.prUrls ?? [])
		.map((url) => url.trim())
		.filter((url) => url.length > 0)
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: buildPlatformFeedbackEmailSubject({
			feedbackId: input.feedbackId,
			summary: input.includeTitleInSubject ? input.summary : undefined,
			reply: true,
		}),
		preheader: copy.preheader,
		heading: 'Thanks for your feedback',
		body: [
			copy.decision(input.summary.trim()),
			...(userMessage ? [userMessage] : []),
			...prUrls.map((url) => ({
				text: 'Related change:',
				link: { label: url, url },
			})),
			'Thanks for taking the time to tell us. Notes like yours help us make Kody better.',
			'If you have more to share, tell your agent you want to send more Kody feedback.',
		],
		action: platformFeedbackEmailAction(input.appBaseUrl, input.feedbackId),
		footnote: "You're receiving this because you sent Kody platform feedback.",
	})
}

const platformFeedbackFollowUpCopy = {
	preheader: 'Thanks for telling us. Here is a follow-up.',
	decision: (summary: string) =>
		`Here is a follow-up on your feedback about "${summary}".`,
}

function platformFeedbackOutcomeCopy(status: PlatformFeedbackOutcomeStatus) {
	switch (status) {
		case 'resolved':
			return {
				preheader: 'Thanks for telling us. Here is what happened.',
				decision: (summary: string) =>
					`We resolved your feedback about "${summary}".`,
			}
		case 'dismissed':
			return {
				preheader: 'Thanks for telling us. Here is what happened.',
				decision: (summary: string) =>
					`We reviewed your feedback about "${summary}" and closed it without a product change this time.`,
			}
		default: {
			const exhaustive: never = status
			throw new Error(
				`Unknown platform feedback outcome status: ${String(exhaustive)}`,
			)
		}
	}
}

export function buildPasswordResetEmail(input: {
	appBaseUrl: string
	resetUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Reset your Kody password',
		preheader: 'Use this link to choose a new password.',
		heading: 'Reset your password',
		body: [
			'We received a request to reset the password on your Kody account.',
			'Use the link below to choose a new one.',
		],
		action: { label: 'Reset password', url: input.resetUrl },
		afterAction: ['This link expires in 1 hour and can only be used once.'],
		footnote:
			'If you did not request a reset, you can safely ignore this email — your password stays unchanged.',
	})
}

export function buildPasswordResetConfirmedEmail(input: {
	appBaseUrl: string
	accountUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: 'Your Kody password was reset',
		preheader: 'Your password changed. Extra sign-in methods were removed.',
		heading: 'Your password was reset',
		body: [
			'Your Kody password was changed using a reset link.',
			'Two-factor authentication, passkeys, and linked sign-in providers were removed; set them up again from your account.',
		],
		action: { label: 'Open account settings', url: input.accountUrl },
		footnote:
			'If you did not reset your password, sign in and change it again, then review your account security.',
	})
}
