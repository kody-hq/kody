/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import { useState, type ReactNode } from 'react'
import {
	MacNotifications,
	useMacAlerts,
} from '../components/mac-notifications.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import { Switch } from '../components/choice-controls.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Inline, Stack, inlineCss, stackCss } from '../components/layout.tsx'
import { Tooltip } from '../components/tooltip.tsx'
import { showAlerts } from '../mobile-alerts.ts'
import { desktopAlerts } from '../desktop-shell.ts'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useShellData } from '../routes/__root.tsx'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import {
	AccountManagementStatusToast,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import { PhonesPanel } from './account-notifications-phones.tsx'
import {
	browserPushSupport,
	currentBrowserPushEndpoint,
	finishBrowserPushRenewal,
	refreshBrowserPushSubscription,
	subscribeThisBrowser,
	type BrowserPushSupport,
} from '#client/browser-push.ts'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import {
	setBrowserPushDevice,
	setNotificationCategory,
	setNotificationPreference,
	subscribeBrowserPush,
} from '#start/server/notification-settings'
import {
	notificationCategories,
	notificationChannelDetails,
	notificationChannels,
	type NotificationCategoryId,
	type NotificationChannel,
	type NotificationKind,
	type NotificationKindDefinition,
} from '#universal/notification-catalog.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { colors, mq, spacing, typography } from '#universal/styles/tokens.ts'
import type { AccountNotificationsData } from '#app/account-notifications.ts'

type Settings = AccountNotificationsData['settings']
type Device = AccountNotificationsData['devices'][number]
type CategoryState = 'on' | 'off' | 'mixed' | 'locked'
type Category = (typeof notificationCategories)[number]

const muted: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.45,
}

const desktopGrid: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(12rem, 1fr) repeat(4, 5.75rem)',
	columnGap: spacing.xs,
	alignItems: 'center',
	[mq.tablet]: { display: 'none' },
}

const mobileStack: CSSObject = {
	display: 'none',
	[mq.tablet]: stackCss('sm'),
}

// Channels sit side by side on narrow screens, label over switch, so each
// kind takes one short row instead of four stacked ones.
const mobileChannelsCss: CSSObject = {
	display: 'grid',
	// Wraps when large text leaves no room for four switches. auto-fill keeps
	// rows with fewer channels on the same columns as the rest.
	gridTemplateColumns: 'repeat(auto-fill, minmax(max(2.75rem, 20%), 1fr))',
	gap: spacing.sm,
	listStyle: 'none',
	margin: 0,
	padding: 0,
}

const mobileChannelCss: CSSObject = {
	display: 'grid',
	justifyItems: 'start',
	gap: spacing.xs,
	minHeight: '2.75rem',
}

const rowCss: CSSObject = {
	padding: `${spacing.sm} 0`,
	borderTop: `1px solid ${colors.borderSubtle}`,
}

const dateFormat = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	timeZone: 'UTC',
})

function categoryState(category: Category, settings: Settings): CategoryState {
	const cells = category.kinds.flatMap((kind) =>
		notificationChannels
			.map((channel) => settings[kind.id]?.[channel])
			.filter((cell) => cell === 'on' || cell === 'off'),
	)
	if (cells.length === 0) return 'locked'
	if (cells.every((cell) => cell === 'on')) return 'on'
	if (cells.every((cell) => cell === 'off')) return 'off'
	return 'mixed'
}

const categoryStateLabel: Record<CategoryState, string> = {
	locked: 'Required',
	mixed: 'Some on',
	on: 'All on',
	off: 'All off',
}

// The arrow would point at the row's start, not the button, so drop it.
const rowAnchoredTipCss: CSSObject = {
	[mq.tablet]: { '&::after': { display: 'none' } },
}

function InfoTip(props: {
	id: string
	label: string
	children: ReactNode
	align?: 'start' | 'end' | 'center'
	/**
	 * On narrow screens, hang the tip from the nearest positioned row
	 * instead of the button, so a button near the right edge cannot push
	 * the tip off-screen.
	 */
	rowAnchoredWhenNarrow?: boolean
}) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="xs"
			iconOnly
			aria-label={props.label}
			aria-describedby={props.id}
			css={
				props.rowAnchoredWhenNarrow
					? { [mq.tablet]: { position: 'static' } }
					: undefined
			}
		>
			{renderIcon('information', { size: '1rem' })}
			<Tooltip
				id={props.id}
				side="bottom"
				align={props.align ?? 'start'}
				css={props.rowAnchoredWhenNarrow ? rowAnchoredTipCss : undefined}
			>
				{props.children}
			</Tooltip>
		</Button>
	)
}

function ChannelCell(props: {
	kind: NotificationKindDefinition
	channel: NotificationChannel
	value: Settings[string][NotificationChannel]
	onChange: (enabled: boolean) => void
}) {
	const name = `${props.kind.label}, ${notificationChannelDetails[props.channel].label}`
	if (props.value === 'na') {
		return (
			<span
				css={{
					display: 'flex',
					justifyContent: 'center',
					alignItems: 'center',
					minHeight: '1.55rem',
					color: colors.textMuted,
				}}
			>
				<span aria-hidden="true">–</span>
				<span css={visuallyHiddenCss}>{name}: not available</span>
			</span>
		)
	}
	return (
		<span css={{ display: 'flex', justifyContent: 'center' }}>
			<Switch
				checked={props.value === 'on' || props.value === 'locked'}
				onCheckedChange={props.onChange}
				disabled={props.value === 'locked'}
				aria-label={props.value === 'locked' ? `${name} (required)` : name}
			/>
		</span>
	)
}

function KindLabel(props: {
	kind: NotificationKindDefinition
	idSuffix: string
}) {
	const tip = props.kind.tip ?? props.kind.lockedReason
	return (
		<div css={{ minWidth: 0, ...stackCss('xs') }}>
			<Inline
				gap="xs"
				align="center"
				wrap={false}
				css={{ [mq.tablet]: { position: 'relative' } }}
			>
				<span css={{ fontWeight: typography.fontWeight.medium }}>
					{props.kind.label}
				</span>
				{tip ? (
					<InfoTip
						id={`tip-${props.kind.id}-${props.idSuffix}`}
						label={`About ${props.kind.label}`}
						rowAnchoredWhenNarrow
					>
						{props.kind.tip && props.kind.lockedReason
							? `${props.kind.tip} ${props.kind.lockedReason}`
							: tip}
					</InfoTip>
				) : null}
			</Inline>
			<p css={muted}>{props.kind.hint}</p>
		</div>
	)
}

function ChannelHeaders(props: { categoryId: string }) {
	return (
		<div
			css={{
				...desktopGrid,
				padding: `${spacing.xs} 0`,
				borderBottom: `1px solid ${colors.borderSubtle}`,
				color: colors.textMuted,
				fontSize: typography.fontSize.xs,
				fontWeight: typography.fontWeight.semibold,
				letterSpacing: '0.02em',
				textTransform: 'uppercase',
			}}
		>
			<span aria-hidden="true" />
			{notificationChannels.map((channel) => (
				<span
					key={channel}
					css={{
						display: 'flex',
						justifyContent: 'center',
						alignItems: 'center',
						gap: 2,
					}}
				>
					<span>{notificationChannelDetails[channel].label}</span>
					<InfoTip
						id={`tip-channel-${props.categoryId}-${channel}`}
						label={`About ${notificationChannelDetails[channel].label} delivery`}
						align="end"
					>
						{notificationChannelDetails[channel].tip}
					</InfoTip>
				</span>
			))}
		</div>
	)
}

function KindRow(props: {
	kind: NotificationKindDefinition
	cells: Settings[string]
	onChange: (channel: NotificationChannel, enabled: boolean) => void
}) {
	return (
		<div css={rowCss} data-notification-kind={props.kind.id}>
			<div css={desktopGrid}>
				<KindLabel kind={props.kind} idSuffix="desktop" />
				{notificationChannels.map((channel) => (
					<ChannelCell
						key={channel}
						kind={props.kind}
						channel={channel}
						value={props.cells[channel]}
						onChange={(enabled) => props.onChange(channel, enabled)}
					/>
				))}
			</div>
			<div css={mobileStack}>
				<KindLabel kind={props.kind} idSuffix="mobile" />
				<ul css={mobileChannelsCss}>
					{notificationChannels
						.filter((channel) => props.cells[channel] !== 'na')
						.map((channel) => (
							<li key={channel} css={mobileChannelCss}>
								<span
									css={{
										color: colors.textMuted,
										fontSize: typography.fontSize.xs,
									}}
								>
									{notificationChannelDetails[channel].label}
								</span>
								<ChannelCell
									kind={props.kind}
									channel={channel}
									value={props.cells[channel]}
									onChange={(enabled) => props.onChange(channel, enabled)}
								/>
							</li>
						))}
				</ul>
			</div>
		</div>
	)
}

type CellChange = {
	readonly kind: NotificationKind
	readonly channel: NotificationChannel
	readonly value: 'on' | 'off'
	readonly previous: 'on' | 'off'
}

function applyCells(
	settings: AccountNotificationsData['settings'],
	changes: ReadonlyArray<CellChange>,
) {
	const next = { ...settings }
	for (const { kind, channel, value } of changes) {
		next[kind] = { ...next[kind]!, [channel]: value }
	}
	return next
}

/** Undoes a failed save, leaving any cell a newer change already moved. */
function revertCells(
	settings: AccountNotificationsData['settings'],
	changes: ReadonlyArray<CellChange>,
) {
	return applyCells(
		settings,
		changes
			.filter(({ kind, channel, value }) => settings[kind]?.[channel] === value)
			.map((change) => ({ ...change, value: change.previous })),
	)
}

function describeDevice(device: Device) {
	const added = `Added ${dateFormat.format(new Date(device.createdAt))}`
	return device.lastUsedAt
		? `${added}, last notified ${dateFormat.format(new Date(device.lastUsedAt))}`
		: added
}

export function AccountNotificationsPage({
	payload,
	currentHref,
}: {
	payload: AccountNotificationsData
	currentHref: string
}) {
	const [settings, setSettings] = useState(payload.settings)
	const showChat = isFeatureFlagEnabled(useShellData().session, 'kody-chat')
	const [devices, setDevices] = useState(payload.devices)
	const [syncedPayload, setSyncedPayload] = useState(payload)
	if (syncedPayload !== payload) {
		// A refreshed loader is the saved truth; take it over local state.
		setSyncedPayload(payload)
		setSettings(payload.settings)
		setDevices(payload.devices)
	}
	const inApp = useInMobileApp()
	const mac = useMacAlerts()
	const { actorKey } = useMatchedPageScope()
	const [feedback, setFeedback] = useState<UiFeedback | null>(null)
	const [support, setSupport] = useState<BrowserPushSupport | null>(null)
	const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null)
	const [enablingBrowser, setEnablingBrowser] = useState(false)
	const invalidate = usePageInvalidation(['loadNotificationsPage'])

	// Push permission and this browser's subscription live in the browser,
	// not the loader, so read them once after hydration.
	useResourceLifetime(() => {
		if (desktopAlerts() || inApp) return () => {}
		let active = true
		setSupport(browserPushSupport())
		currentBrowserPushEndpoint()
			.then(async (endpoint) => {
				if (!active) return
				setCurrentEndpoint(endpoint)
				const refreshed = payload.vapidPublicKey
					? await refreshBrowserPushSubscription(
							payload.vapidPublicKey,
							payload.devices.map((device) => device.endpoint),
						)
					: null
				if (!refreshed || !active) return
				const result = await subscribeBrowserPush({ data: refreshed })
				finishBrowserPushRenewal()
				if (!active) return
				setCurrentEndpoint(refreshed.endpoint)
				setDevices((current) => [
					...current.filter(
						(device) =>
							device.id !== result.device.id &&
							device.endpoint !== refreshed.replacesEndpoint,
					),
					result.device,
				])
			})
			.catch((error: unknown) => {
				if (!active) return
				setCurrentEndpoint(null)
				reportError(error, 'Unable to renew notifications for this browser.')
			})
		return () => {
			active = false
		}
	}, [payload.vapidPublicKey, payload.devices, inApp])

	function reportError(error: unknown, fallback: string) {
		setFeedback(
			createUiFeedback(
				error instanceof Error ? error.message : fallback,
				'error',
			),
		)
	}

	async function enableThisBrowser() {
		if (!payload.vapidPublicKey) {
			throw new Error('Web push is not set up on this server yet.')
		}
		setEnablingBrowser(true)
		try {
			const keys = await subscribeThisBrowser(payload.vapidPublicKey)
			const result = await subscribeBrowserPush({ data: keys })
			setCurrentEndpoint(keys.endpoint)
			setDevices((current) => [
				...current.filter((device) => device.id !== result.device.id),
				result.device,
			])
			setSupport(browserPushSupport())
		} finally {
			setEnablingBrowser(false)
		}
	}

	async function changeCell(
		kind: NotificationKind,
		channel: NotificationChannel,
		enabled: boolean,
	) {
		setFeedback(null)
		const wantsThisBrowser =
			!mac &&
			!inApp &&
			channel === 'browser' &&
			enabled &&
			support === 'supported' &&
			!currentEndpoint
		// Ask inside the click so browsers that need a user gesture show the prompt.
		const permission = wantsThisBrowser
			? Notification.requestPermission()
			: null
		const change = [
			{
				kind,
				channel,
				value: enabled ? 'on' : 'off',
				previous: enabled ? 'off' : 'on',
			},
		] as const
		setSettings((current) => applyCells(current, change))
		try {
			await setNotificationPreference({ data: { kind, channel, enabled } })
			void invalidate()
		} catch (error) {
			setSettings((current) => revertCells(current, change))
			reportError(error, 'Unable to save that notification setting.')
			return
		}
		if (permission) {
			await permission
			await enableThisBrowser().catch((error: unknown) =>
				reportError(error, 'Unable to turn on this browser.'),
			)
		}
	}

	async function changeCategory(category: Category, enabled: boolean) {
		setFeedback(null)
		const value = enabled ? 'on' : 'off'
		const change = category.kinds.flatMap((kind) =>
			notificationChannels.flatMap((channel) => {
				const previous = settings[kind.id]?.[channel]
				return previous === 'on' || previous === 'off'
					? [{ kind: kind.id, channel, value, previous } as const]
					: []
			}),
		)
		setSettings((current) => applyCells(current, change))
		try {
			await setNotificationCategory({
				data: { categoryId: category.id as NotificationCategoryId, enabled },
			})
			void invalidate()
		} catch (error) {
			setSettings((current) => revertCells(current, change))
			reportError(error, 'Unable to save those notification settings.')
		}
	}

	async function changeDevice(device: Device, enabled: boolean) {
		setFeedback(null)
		try {
			if (enabled && device.endpoint === currentEndpoint) {
				await enableThisBrowser()
			} else {
				await setBrowserPushDevice({ data: { id: device.id, enabled } })
				setDevices((current) =>
					current.map((entry) =>
						entry.id === device.id ? { ...entry, enabled } : entry,
					),
				)
			}
			void invalidate()
		} catch (error) {
			reportError(error, 'Unable to update that browser.')
		}
	}

	const thisBrowserListed = devices.some(
		(device) => device.endpoint === currentEndpoint,
	)

	return (
		<AccountManagementShell layout="detail" currentHref={currentHref}>
			<AccountPageHeader
				title="Notifications"
				actions={
					inApp || mac ? (
						<Button size="sm" variant="ghost" onClick={() => showAlerts()}>
							Recent alerts
						</Button>
					) : null
				}
				description="Choose what Kody tells you, and how. Some account, security, and billing messages cannot be turned off."
				currentHref={currentHref}
			/>
			<Stack gap="lg">
				<AccountManagementStatusToast
					tone={feedback?.tone}
					onDismiss={() => setFeedback(null)}
				>
					{feedback?.message}
				</AccountManagementStatusToast>
				{mac ? <MacNotifications person={actorKey} /> : null}
				{notificationCategories.map((category) => {
					if (category.id === 'chat' && !showChat) return null
					const state = categoryState(category, settings)
					const masterLabel = `All optional notifications in ${category.title}`
					return (
						<AccountManagementPanel
							key={category.id}
							title={category.title}
							description={category.description}
							headingId={`notifications-${category.id}`}
							testId={`notifications-category-${category.id}`}
							actions={
								<Inline gap="xs" align="center" wrap={false}>
									<span css={{ ...muted, fontSize: typography.fontSize.xs }}>
										{categoryStateLabel[state]}
									</span>
									{'masterTip' in category && category.masterTip ? (
										<InfoTip
											id={`tip-cat-${category.id}`}
											label={`About ${category.title}`}
											align="end"
										>
											{category.masterTip}
										</InfoTip>
									) : null}
									<Switch
										checked={state === 'mixed' ? 'mixed' : state !== 'off'}
										disabled={state === 'locked'}
										onCheckedChange={(enabled) =>
											void changeCategory(category, enabled)
										}
										aria-label={
											state === 'locked'
												? `${category.title} (required)`
												: state === 'mixed'
													? `${masterLabel} (some on)`
													: masterLabel
										}
									/>
								</Inline>
							}
						>
							<ChannelHeaders categoryId={category.id} />
							{category.kinds.map((kind) => (
								<KindRow
									key={kind.id}
									kind={kind}
									cells={settings[kind.id]!}
									onChange={(channel, enabled) =>
										void changeCell(kind.id, channel, enabled)
									}
								/>
							))}
						</AccountManagementPanel>
					)
				})}

				<PhonesPanel phones={payload.phones} onError={reportError} />
				{inApp || mac ? null : (
					<AccountManagementPanel
						title="Browsers"
						description="Web push is granted per browser, on each device. The Browser column above is the account-level switch; these controls are for the browsers this account has already allowed."
						headingId="notifications-browsers"
						testId="notifications-browsers"
					>
						<Stack gap="xs">
							{devices.map((device) => (
								<div
									key={device.id}
									data-browser-device={device.id}
									css={{
										...inlineCss('md', 'center', 'between', true),
										...rowCss,
									}}
								>
									<div css={stackCss('xs')}>
										<Inline gap="sm" align="center">
											<span css={{ fontWeight: typography.fontWeight.medium }}>
												{device.label}
											</span>
											{device.endpoint === currentEndpoint ? (
												<Badge>This device</Badge>
											) : null}
										</Inline>
										<p css={muted}>{describeDevice(device)}</p>
									</div>
									<Switch
										checked={device.enabled}
										disabled={enablingBrowser}
										onCheckedChange={(enabled) =>
											void changeDevice(device, enabled)
										}
										aria-label={`Browser push on ${device.label}`}
									/>
								</div>
							))}
							{devices.length === 0 ? (
								<p css={{ ...muted, ...rowCss }}>
									No browsers are allowed to get notifications yet.
								</p>
							) : null}
							{!thisBrowserListed && support === 'supported' ? (
								<div
									css={{
										...inlineCss('md', 'center', 'between', true),
										...rowCss,
									}}
								>
									<div css={stackCss('xs')}>
										<span css={{ fontWeight: typography.fontWeight.medium }}>
											This browser
										</span>
										<p css={muted}>
											Your browser asks for permission before Kody can send
											notifications here.
										</p>
									</div>
									<Button
										type="button"
										variant="secondary"
										size="sm"
										disabled={enablingBrowser || !payload.vapidPublicKey}
										onClick={() =>
											void enableThisBrowser().catch((error: unknown) =>
												reportError(error, 'Unable to turn on this browser.'),
											)
										}
									>
										Turn on this browser
									</Button>
								</div>
							) : null}
							{support === 'denied' && !thisBrowserListed ? (
								<p css={{ ...muted, ...rowCss }}>
									Notifications are blocked for this site in this browser. Allow
									them in your browser settings to turn this browser on.
								</p>
							) : null}
						</Stack>
					</AccountManagementPanel>
				)}
			</Stack>
		</AccountManagementShell>
	)
}
