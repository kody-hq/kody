/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useRouteContext } from '@tanstack/react-router'
import { toast } from '#client/toast.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import { enableMobilePush } from '../mobile-push.ts'
import { mobileShell } from '../mobile-shell.ts'
import { Button } from './button.tsx'
import { Inline } from './layout.tsx'

const dismissedKey = 'kody-app-push-later'

/**
 * iOS and Android ask only once, so Kody explains itself first and lets the
 * system prompt follow a tap. "Not now" sticks; Notifications can undo it.
 */
export function MobilePushPrompt() {
	const { actorKey } = useRouteContext({ from: '__root__' })
	const [asking, setAsking] = useState(false)
	const [pending, setPending] = useState(false)
	useResourceLifetime(() => {
		let active = true
		if (!localStorage.getItem(dismissedKey))
			mobileShell()
				?.push?.permission()
				.then(
					(permission) => {
						if (active) setAsking(permission === 'prompt')
					},
					(error: unknown) =>
						console.warn('phone notification check failed', error),
				)
		return () => {
			active = false
		}
	}, [])
	if (!asking || !actorKey) return null
	async function allow(person: string) {
		setPending(true)
		try {
			await enableMobilePush(person)
			toast.success('Notifications are on')
		} catch (error) {
			// "No" in the system prompt is an answer, not a failure.
			if ((await mobileShell()?.push?.permission()) === 'granted')
				toast.error(
					error instanceof Error
						? error.message
						: 'Couldn’t turn on notifications.',
				)
		} finally {
			setPending(false)
			setAsking(false)
		}
	}
	return (
		<section
			aria-label="Turn on notifications"
			css={{
				display: 'grid',
				gap: spacing.sm,
				marginTop: spacing.md,
				padding: spacing.md,
				borderRadius: radius.lg,
				background: colors.primarySoftest,
			}}
		>
			<strong>Know when someone needs you</strong>
			<span css={{ color: colors.textMuted }}>
				Get a notification for mentions, direct messages and approvals. What was
				said stays out of the notification.
			</span>
			<Inline gap="sm">
				<Button
					size="sm"
					pending={pending}
					onClick={() => void allow(actorKey)}
				>
					Turn on notifications
				</Button>
				<Button
					size="sm"
					variant="ghost"
					onClick={() => {
						localStorage.setItem(dismissedKey, '1')
						setAsking(false)
					}}
				>
					Not now
				</Button>
			</Inline>
		</section>
	)
}
