/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useRouteContext } from '@tanstack/react-router'
import { toast } from '#client/toast.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import { enableMobilePush } from '../mobile-push.ts'
import { mobileShell } from '../mobile-shell.ts'
import { Button } from './button.tsx'
import { renderIcon } from './icon.tsx'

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
				display: 'flex',
				alignItems: 'center',
				gap: spacing.xs,
				paddingBlock: spacing.xs,
				borderBottom: '1px solid ' + colors.borderSubtle,
			}}
		>
			<span
				css={{
					flex: 1,
					color: colors.textMuted,
					fontSize: typography.fontSize.sm,
					lineHeight: 1.4,
				}}
			>
				Get alerts for mentions, DMs and approvals. Message text stays private.
			</span>
			<Button
				size="sm"
				variant="ghost"
				aria-label="Turn on notifications"
				pending={pending}
				onClick={() => void allow(actorKey)}
				css={{ color: colors.primaryText, minHeight: 44 }}
			>
				Turn on
			</Button>
			<Button
				size="sm"
				variant="ghost"
				iconOnly
				aria-label="Not now"
				css={{ width: 44, height: 44 }}
				onClick={() => {
					localStorage.setItem(dismissedKey, '1')
					setAsking(false)
				}}
			>
				{renderIcon('close', { size: '14px' })}
			</Button>
		</section>
	)
}
