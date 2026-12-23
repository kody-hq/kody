/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useRouteContext } from '@tanstack/react-router'
import type { AccountNotificationsData } from '#app/account-notifications.ts'
import { setAppPushDevice } from '#start/server/notification-settings'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { Switch } from '../components/choice-controls.tsx'
import { Inline, Stack, inlineCss, stackCss } from '../components/layout.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { useResourceLifetime } from '../lib/primitives.ts'
import { enableMobilePush } from '../mobile-push.ts'
import { mobileShell } from '../mobile-shell.ts'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { AccountManagementPanel } from './account-management-components.tsx'

type Phone = AccountNotificationsData['phones'][number]
type Permission = 'granted' | 'denied' | 'prompt'

const muted = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.45,
}
const row = {
	...inlineCss('md', 'center', 'between', true),
	padding: `${spacing.sm} 0`,
	borderTop: `1px solid ${colors.borderSubtle}`,
}

/** Phones running the Kody app, and this phone's permission inside the app. */
export function PhonesPanel({
	phones,
	onError,
}: {
	phones: Array<Phone>
	onError: (error: unknown, fallback: string) => void
}) {
	return (
		<AccountManagementPanel
			title="Phones"
			description="Phones running the Kody app. The App column above is the account-level switch; these controls are for each phone."
			headingId="notifications-phones"
			testId="notifications-phones"
		>
			<PhoneDevices phones={phones} onError={onError} />
		</AccountManagementPanel>
	)
}

export function PhoneDevices({
	phones,
	onError,
}: {
	phones: Array<Phone>
	onError: (error: unknown, fallback: string) => void
}) {
	const { actorKey } = useRouteContext({ from: '__root__' })
	const inApp = useInMobileApp()
	const [permission, setPermission] = useState<Permission | null>(null)
	const [pending, setPending] = useState(false)
	const invalidate = usePageInvalidation(['loadNotificationsPage'])
	useResourceLifetime(() => {
		let active = true
		const read = () => {
			if (document.hidden) return
			mobileShell()
				?.push?.permission()
				.then(
					(value) => {
						if (active) setPermission(value)
					},
					(error: unknown) =>
						console.warn('phone notification check failed', error),
				)
		}
		read()
		// Coming back from Settings should show the new answer.
		document.addEventListener('visibilitychange', read)
		return () => {
			active = false
			document.removeEventListener('visibilitychange', read)
		}
	}, [])

	async function run(task: () => Promise<unknown>, fallback: string) {
		setPending(true)
		try {
			await task()
			await invalidate()
		} catch (error) {
			onError(error, fallback)
		} finally {
			setPending(false)
			const next = await mobileShell()?.push?.permission()
			if (next) setPermission(next)
		}
	}

	return (
		<Stack gap="xs">
			{phones.map((phone) => (
				<div key={phone.id} css={row}>
					<div css={stackCss('xs')}>
						<span css={{ fontWeight: typography.fontWeight.medium }}>
							{phone.label}
						</span>
						<p css={muted}>
							{phone.platform === 'ios' ? 'iOS' : 'Android'}, added{' '}
							{formatTimestampDate(phone.createdAt)}
							{phone.lastUsedAt
								? `, last notified ${formatTimestampDate(phone.lastUsedAt)}`
								: ''}
						</p>
					</div>
					<Switch
						checked={phone.enabled}
						disabled={pending}
						onCheckedChange={(enabled) =>
							void run(
								() => setAppPushDevice({ data: { id: phone.id, enabled } }),
								'Unable to update that phone.',
							)
						}
						aria-label={`Notifications on ${phone.label}`}
					/>
				</div>
			))}
			{inApp && !mobileShell()?.push ? (
				<p css={muted}>
					This version of Kody doesn’t support phone notifications.
				</p>
			) : null}
			{permission === 'prompt' && actorKey ? (
				<div css={row}>
					<p css={muted}>This phone doesn’t get notifications yet.</p>
					<Button
						size="sm"
						pending={pending}
						onClick={() =>
							void run(
								() => enableMobilePush(actorKey),
								'Unable to turn on this phone.',
							)
						}
					>
						Turn on this phone
					</Button>
				</div>
			) : null}
			{permission === 'denied' ? (
				<Inline justify="between" css={row}>
					<p css={muted}>
						Notifications for Kody are off in this phone’s settings.
					</p>
					<Button
						size="sm"
						variant="secondary"
						onClick={() => void mobileShell()?.push?.openSettings()}
					>
						Open settings
					</Button>
				</Inline>
			) : null}
			{!phones.length && !inApp ? (
				<p css={{ ...muted, ...row }}>
					Sign in to the Kody app on a phone and turn on notifications there.
				</p>
			) : null}
		</Stack>
	)
}
