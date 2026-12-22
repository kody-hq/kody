/**
 * Every notification kind Kody sends a person, grouped the way the account
 * Notifications page shows them, with the default for each delivery channel.
 * `locked` cells always deliver and cannot be turned off; `na` cells are not
 * offered for that kind. Preferences are stored per person, kind, and channel
 * in `notification_preferences`; a missing row means the default below.
 */

export const notificationChannels = [
	'email',
	'app',
	'browser',
	'agent',
] as const
export type NotificationChannel = (typeof notificationChannels)[number]

export type NotificationCellDefault = 'on' | 'off' | 'locked' | 'na'

export type NotificationKindDefinition = {
	id: string
	label: string
	hint: string
	tip?: string
	lockedReason?: string
	defaults: Record<NotificationChannel, NotificationCellDefault>
}

export type NotificationCategoryDefinition = {
	id: string
	title: string
	description: string
	masterTip?: string
	kinds: ReadonlyArray<NotificationKindDefinition>
}

export const notificationChannelDetails: Record<
	NotificationChannel,
	{ label: string; tip: string }
> = {
	email: {
		label: 'Email',
		tip: 'Sent to your account email. Tips emails also include an unsubscribe link.',
	},
	app: {
		label: 'App',
		tip: 'Push to the Kody app on your phone. Allow notifications in the app, then manage each phone below.',
	},
	browser: {
		label: 'Browser',
		tip: 'Web push is granted per browser. Turn this channel on, then enable or disable each browser below.',
	},
	agent: {
		label: 'Agent',
		tip: "Shown in your agent's search and execute results. Most appear once when something changes; a few stay until you dismiss them.",
	},
}

const emailOnly = {
	email: 'locked',
	app: 'na',
	browser: 'na',
	agent: 'na',
} as const satisfies Record<NotificationChannel, NotificationCellDefault>

const tipsDefaults = {
	email: 'on',
	app: 'off',
	browser: 'off',
	agent: 'off',
} as const satisfies Record<NotificationChannel, NotificationCellDefault>

/** On for a phone once its owner allows notifications in the app. */
const pushOnly = {
	email: 'na',
	app: 'on',
	browser: 'off',
	agent: 'na',
} as const satisfies Record<NotificationChannel, NotificationCellDefault>

export const notificationCategories = [
	{
		id: 'security',
		title: 'Account & security',
		description:
			'Sign-in, recovery, and email-address messages. These stay on so you can always reach your account.',
		masterTip:
			'Account and security messages cannot be turned off. They are sent by email only, and never through your agent, so codes and reset links do not show up in search results.',
		kinds: [
			{
				id: 'email_verification',
				label: 'Email verification',
				hint: 'Finish signup, or confirm a new address.',
				lockedReason:
					'You need this email to prove the address belongs to you.',
				defaults: emailOnly,
			},
			{
				id: 'password_reset',
				label: 'Password reset',
				hint: 'Reset links and a confirmation after the change.',
				lockedReason:
					'This is how you recover the account if you lose your password.',
				defaults: emailOnly,
			},
			{
				id: 'email_changes',
				label: 'Email address changes',
				hint: 'Confirm a change, and notices if an address is released.',
				lockedReason: 'You need to know when the email on the account changes.',
				defaults: emailOnly,
			},
			{
				id: 'device_sign_in',
				label: 'New browser sign-in',
				hint: 'A browser signed in to your account.',
				lockedReason:
					'This is the alert if someone signs in as you from a new browser.',
				defaults: {
					email: 'locked',
					app: 'locked',
					browser: 'locked',
					agent: 'na',
				},
			},
			{
				id: 'guest_claim_code',
				label: 'Agent claim codes',
				hint: 'The code that lets an agent attach to your account.',
				tip: 'Sent when you start connecting an agent from a guest session. The code is a sign-in secret, so it is email only.',
				lockedReason:
					'This email carries a sign-in code, so it cannot be turned off or sent to your agent.',
				defaults: emailOnly,
			},
			{
				id: 'guest_claim_merged',
				label: 'Account merge',
				hint: 'A guest account was merged into yours.',
				lockedReason:
					'This tells you when another session is joined to your account.',
				defaults: emailOnly,
			},
			{
				id: 'email_destination',
				label: 'Send-from address verification',
				hint: 'Confirm an address Kody may send mail from.',
				tip: 'A destination is an extra address you have verified so packages can send email as you. This is not your login email.',
				lockedReason:
					'You need this email to prove you control a send-from address.',
				defaults: emailOnly,
			},
		],
	},
	{
		id: 'billing',
		title: 'Billing & usage',
		description:
			'Payment problems and organization budget notices stay on for owners and billing members. Organization admins can also turn plan-limit warnings off for a whole workspace.',
		kinds: [
			{
				id: 'payment_problems',
				label: 'Payment problems',
				hint: 'A charge failed, or a subscription is past due.',
				lockedReason:
					'Billing contacts always get payment failures and past-due notices.',
				defaults: {
					email: 'locked',
					app: 'locked',
					browser: 'off',
					agent: 'na',
				},
			},
			{
				id: 'payment_receipts',
				label: 'Payment receipts',
				hint: 'A plan started or renewed successfully.',
				defaults: { email: 'off', app: 'off', browser: 'off', agent: 'na' },
			},
			{
				id: 'credit_activity',
				label: 'Credit activity',
				hint: 'Auto-refills, the monthly cap, and a low balance.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'off' },
			},
			{
				id: 'org_billing',
				label: 'Organization billing',
				hint: 'Seat count changes and a reached monthly budget.',
				tip: 'Sent to organization owners and members with the billing role, not everyone in the workspace.',
				lockedReason:
					'Owners and billing members always get seat and budget notices.',
				defaults: {
					email: 'locked',
					app: 'locked',
					browser: 'off',
					agent: 'na',
				},
			},
			{
				id: 'plan_limits',
				label: 'Plan limit warnings',
				hint: 'Approaching or reaching a monthly plan limit.',
				tip: 'Email when usage reaches 80% or 100% of a monthly limit. If the organization setting is on, your agent also gets a once-a-month heads-up on execute.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'on' },
			},
		],
	},
	{
		id: 'packages',
		title: 'Packages & jobs',
		description:
			'Things that happened to packages and jobs you own. Required package changes stay on because they can include a deadline.',
		kinds: [
			{
				id: 'package_owner_notice',
				label: 'Required package changes',
				hint: 'A platform change that affects a package you own.',
				lockedReason:
					'These can include a required migration and a deadline, so they stay on.',
				defaults: {
					email: 'locked',
					app: 'locked',
					browser: 'off',
					agent: 'on',
				},
			},
			{
				id: 'job_auto_disabled',
				label: 'Job turned off',
				hint: 'Kody disabled a job of yours, for example after repeated failures.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'on' },
			},
			{
				id: 'publish_held',
				label: 'Publish waiting for approval',
				hint: 'An internet-visible app is held until you approve its capabilities.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'on' },
			},
			{
				id: 'custom_domain',
				label: 'Custom domain status',
				hint: 'A custom domain went live, or needs attention.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'off' },
			},
			{
				id: 'package_error_spike',
				label: 'Package error spike',
				hint: 'Packages you own are erroring heavily right now.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'on' },
			},
			{
				id: 'error_rate',
				label: 'Your runs are erroring',
				hint: 'Your own runs are failing more than usual.',
				defaults: { email: 'on', app: 'off', browser: 'off', agent: 'on' },
			},
		],
	},
	{
		id: 'chat',
		title: 'Chat',
		description:
			'Choose which Chat alerts reach your phone and browsers. You can mute a conversation or follow all messages in its settings.',
		kinds: [
			{
				id: 'chat_mention',
				label: 'Mentions and direct messages',
				hint: 'Someone mentions you or your team, asks you a question, or sends you a direct message.',
				defaults: pushOnly,
			},
			{
				id: 'chat_message',
				label: 'Other messages',
				hint: 'New messages in rooms where you follow all messages.',
				defaults: pushOnly,
			},
			{
				id: 'chat_invite',
				label: 'Invitations',
				hint: 'Someone invites you to a room or starts a direct conversation with you.',
				defaults: pushOnly,
			},
		],
	},
	{
		id: 'feedback',
		title: 'Feedback',
		description: 'Mail about platform feedback you submitted.',
		kinds: [
			{
				id: 'feedback_ack',
				label: 'Feedback received',
				hint: 'We confirm we got your report.',
				lockedReason: 'We always confirm that we received your feedback.',
				defaults: { email: 'locked', app: 'off', browser: 'off', agent: 'na' },
			},
			{
				id: 'feedback_outcome',
				label: 'Feedback updates',
				hint: 'A follow-up, or when we resolve your report.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'off' },
			},
		],
	},
	{
		id: 'tips',
		title: 'Tips & news',
		description:
			'Occasional product emails as you get started, plus the Kody newsletter. You can also unsubscribe from a link in any tips email. The welcome note from Kent is sent once.',
		kinds: [
			{
				id: 'founder_welcome',
				label: 'Welcome from Kent',
				hint: 'A one-time note after you verify your account.',
				lockedReason:
					'Sent once when you verify your account. Replies go to Kent.',
				defaults: emailOnly,
			},
			{
				id: 'connect_agent',
				label: 'Connect your agent',
				hint: 'A nudge if you have not connected an agent yet.',
				defaults: tipsDefaults,
			},
			{
				id: 'keep_package',
				label: 'Keep a package',
				hint: 'A nudge to save work your agent just figured out.',
				defaults: tipsDefaults,
			},
			{
				id: 'second_agent',
				label: 'Try a second agent',
				hint: 'Your home works in more than one agent.',
				defaults: tipsDefaults,
			},
			{
				id: 'cooling_home',
				label: 'Come-back reminders',
				hint: 'A note if your home has been quiet for a while.',
				defaults: { email: 'off', app: 'off', browser: 'off', agent: 'off' },
			},
			{
				id: 'advocate_referral',
				label: 'Share Kody',
				hint: 'An occasional invitation to share Kody.',
				defaults: tipsDefaults,
			},
			{
				id: 'onboarding_agent',
				label: 'Setup reminders',
				hint: 'A short onboarding nudge in search results.',
				tip: 'This appears in search at most once per conversation, until you dismiss the checklist on the onboarding page. Search itself cannot dismiss it.',
				defaults: { email: 'off', app: 'off', browser: 'off', agent: 'on' },
			},
			{
				id: 'newsletter',
				label: 'Kody newsletter',
				hint: 'Product news from news@kody.codes.',
				tip: 'This is a separate signup from account tips. Confirmation mail still goes out if you subscribe, so we can prove the address.',
				defaults: { email: 'off', app: 'na', browser: 'na', agent: 'na' },
			},
		],
	},
	{
		id: 'machines',
		title: 'Machines',
		description:
			'These are the notices your agent already gets in search and execute results. They are not a general inbox: only machine access and setup issues use this path. Some you can dismiss; a misconfigured machine stays until it is fixed.',
		masterTip:
			'Machine access and misconfiguration notices stay on in your agent so a surprising login cannot be silenced. You can still add email or push.',
		kinds: [
			{
				id: 'context_elevation',
				label: 'Machine access warnings',
				hint: 'A machine is logged in with more access than you have.',
				tip: "Your agent sees this in search and execute results when a machine's login can do things you cannot. It is delivered once per change on each surface, then you can dismiss it. The agent channel cannot be turned off.",
				lockedReason:
					'Your agent is told when a machine has more access than you do.',
				defaults: { email: 'off', app: 'on', browser: 'off', agent: 'locked' },
			},
			{
				id: 'context_misconfigured',
				label: 'Machine misconfiguration',
				hint: 'A machine you operate cannot take runs until it is fixed.',
				tip: 'This cannot be dismissed. It leaves when the machine is fixed, for example after you log it in again.',
				lockedReason:
					'Your agent is told when a machine you operate is misconfigured. This one cannot be dismissed.',
				defaults: { email: 'on', app: 'on', browser: 'off', agent: 'locked' },
			},
			{
				id: 'context_open_shell',
				label: 'Open unrestricted shell',
				hint: 'A machine gives your runs a shell with no package list.',
				tip: 'Your agent is told once. Dismiss it to keep the open shell, or limit the shell to listed packages.',
				lockedReason:
					'Your agent is told when a machine you operate has an unrestricted shell.',
				defaults: { email: 'off', app: 'off', browser: 'off', agent: 'locked' },
			},
		],
	},
] as const satisfies ReadonlyArray<NotificationCategoryDefinition>

export type NotificationCategoryId =
	(typeof notificationCategories)[number]['id']
export type NotificationKind =
	(typeof notificationCategories)[number]['kinds'][number]['id']

const kindIndex = new Map<string, NotificationKindDefinition>(
	notificationCategories.flatMap((category) =>
		category.kinds.map(
			(kind) => [kind.id, kind] as [string, NotificationKindDefinition],
		),
	),
)

export function isNotificationKind(value: unknown): value is NotificationKind {
	return typeof value === 'string' && kindIndex.has(value)
}

function notificationKindDefinition(
	kind: NotificationKind,
): NotificationKindDefinition {
	const definition = kindIndex.get(kind)
	if (!definition) throw new Error(`Unknown notification kind "${kind}".`)
	return definition
}

export function notificationCellDefault(
	kind: NotificationKind,
	channel: NotificationChannel,
): NotificationCellDefault {
	return notificationKindDefinition(kind).defaults[channel]
}

/** True when a person may change this cell (available and not locked). */
export function isOptionalNotificationCell(
	kind: NotificationKind,
	channel: NotificationChannel,
): boolean {
	const cell = notificationCellDefault(kind, channel)
	return cell === 'on' || cell === 'off'
}

/** Optional cells in a category, the cells its bulk switch sets. */
export function optionalCategoryCells(categoryId: NotificationCategoryId) {
	const category = notificationCategories.find(
		(entry) => entry.id === categoryId,
	)
	if (!category) return []
	return category.kinds.flatMap((kind) =>
		notificationChannels
			.filter((channel) => isOptionalNotificationCell(kind.id, channel))
			.map((channel) => ({ kind: kind.id as NotificationKind, channel })),
	)
}

/**
 * Preference kind for each transactional or newsletter email kind. `required`
 * kinds are not a preference at all (newsletter confirmation proves the
 * address someone just typed, so it always sends).
 */
export const emailKindNotificationKinds = {
	email_verification: 'email_verification',
	founder_welcome: 'founder_welcome',
	email_change: 'email_changes',
	email_changed: 'email_changes',
	email_claim_release: 'email_changes',
	account_device_sign_in: 'device_sign_in',
	email_destination_verification: 'email_destination',
	password_reset: 'password_reset',
	password_reset_confirmed: 'password_reset',
	guest_claim_code: 'guest_claim_code',
	guest_claim_merged: 'guest_claim_merged',
	billing_success: 'payment_receipts',
	payment_failed: 'payment_problems',
	past_due: 'payment_problems',
	credits_auto_refilled: 'credit_activity',
	credits_monthly_cap: 'credit_activity',
	credits_low_balance: 'credit_activity',
	org_billing: 'org_billing',
	org_budget_hit: 'org_billing',
	entitlement_warning: 'plan_limits',
	platform_feedback_acknowledgement: 'feedback_ack',
	platform_feedback_outcome: 'feedback_outcome',
	package_owner_notice: 'package_owner_notice',
	job_auto_disabled: 'job_auto_disabled',
	publish_held_for_approval: 'publish_held',
	custom_domain_status: 'custom_domain',
	package_owner_error_spike: 'package_error_spike',
	error_rate: 'error_rate',
	connect_agent: 'connect_agent',
	keep_package: 'keep_package',
	second_agent: 'second_agent',
	cooling_home: 'cooling_home',
	advocate_referral: 'advocate_referral',
	machine_access_warning: 'context_elevation',
	machine_misconfigured: 'context_misconfigured',
	machine_open_shell: 'context_open_shell',
	marketing: 'newsletter',
	marketing_confirm: 'required',
	ci_oidc_trust_notice: 'required',
} as const satisfies Record<string, NotificationKind | 'required'>

/** Email kinds that make up the "tips" unsubscribe link and header. */
export const tipsNotificationKinds = [
	'connect_agent',
	'keep_package',
	'second_agent',
	'cooling_home',
	'advocate_referral',
] as const satisfies ReadonlyArray<NotificationKind>
