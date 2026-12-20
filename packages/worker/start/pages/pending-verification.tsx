import { css } from '@tokenami/css'
import { uiState, uiContext, sendUiEvent } from '#client/ui-actor.ts'
import { useCallback, useState } from 'react'
import { useActor } from '@xstate/react'
import {
	emailVerificationState,
	type EmailVerificationState,
} from '#client/routes/email-verification-state.ts'
import { publicAsset } from '../public-assets.ts'
import { useSessionInfo } from '../session-info.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { createVerificationDeliveryPoll } from '../verification-delivery-poll.ts'
import { useRouter } from '@tanstack/react-router'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { resolveContinueVerificationFeedback } from '#client/routes/pending-verification-continue.ts'
import { resolvePostVerificationRedirect } from '#client/routes/pending-verification-path.ts'
import { buildAuthLink } from '#client/auth-links.ts'
import { acceptedEmailVerificationDelivery } from '#universal/email-verification-delivery.ts'
import type { PendingVerificationLoaderData } from '#universal/loader-data.ts'
import { layoutMaxWidths, spacing } from '#universal/styles/tokens.ts'

import {
	AccountManagementHeader,
	AccountManagementShell,
} from './account-management-components.tsx'
import {
	buildPendingVerificationPath,
	renderEmailVerificationPrompt,
	useResendVerification,
} from './email-verification-prompt.tsx'
export function PendingVerificationPage({
	data,
}: {
	data: PendingVerificationLoaderData
}) {
	const requestResendVerification = useResendVerification()
	const fetchSessionInfo = useSessionInfo({ throwOnError: true })
	const invalidatePages = usePageInvalidation(mutationResources, {
		refreshShell: true,
	})
	const search = useMatchedPageScope().pageLocation.searchStr
	const redirectTo = normalizeRedirectTo(
		new URLSearchParams(search).get('redirectTo'),
	)
	const router = useRouter()
	const [deliveryPoll] = useState(createVerificationDeliveryPoll)
	const [delivery, setDelivery] = useState(
		data.emailVerificationDelivery ?? null,
	)
	const [verificationSnapshot, , verificationActor] = useActor(
		emailVerificationState,
	)
	const verification = uiState<EmailVerificationState>(verificationSnapshot)
	const transition = useCallback(
		(event: Parameters<typeof verificationActor.send>[0]) =>
			sendUiEvent(verificationActor, event),
		[verificationActor],
	)

	const resendStatus =
		verification.status === 'sending' ? ('sending' as const) : ('idle' as const)
	const resendMessage = 'message' in verification ? verification.message : null
	const resendTone =
		verification.status === 'error' ? ('error' as const) : ('info' as const)
	const pollDelivery = useCallback(
		(node: HTMLElement | null) => {
			if (!node) return
			return deliveryPoll.start(
				async (signal) =>
					document.visibilityState === 'visible'
						? fetchSessionInfo(signal)
						: undefined,
				async (session) => {
					if (session === undefined) return
					if (!session) {
						await router.navigate({
							href: buildAuthLink(
								'/login',
								buildPendingVerificationPath(redirectTo),
							),
						})
						return 'finished'
					}
					if (session.emailVerified) {
						await router.navigate({
							href: resolvePostVerificationRedirect(redirectTo),
						})
						return 'finished'
					}
					setDelivery(session.emailVerificationDelivery ?? null)
				},
			)
		},
		[redirectTo, router, fetchSessionInfo, deliveryPoll],
	)
	async function resend() {
		if (
			!transition({
				type: 'RESEND',
				data: uiContext({ status: 'sending' }).data,
			} as Parameters<typeof verificationActor.send>[0])
		)
			return
		try {
			const result = await requestResendVerification(redirectTo)
			if (!result) {
				transition({
					type: 'CANCEL',
					data: uiContext({ status: 'idle' }).data,
				} as Parameters<typeof verificationActor.send>[0])
				return
			}
			if (result.ok) void invalidatePages()
			transition({
				type:
					(result.ok ? 'success' : 'error') === 'success'
						? 'RESPONSE_OK'
						: 'RESPONSE_ERROR',
				data: { message: result.message },
			} as Parameters<typeof verificationActor.send>[0])
			if (result.ok) {
				deliveryPoll.invalidate()
				setDelivery(acceptedEmailVerificationDelivery())
			}
		} catch {
			transition({
				type: 'RESPONSE_ERROR',
				data: uiContext({
					status: 'error',
					message: 'Unable to resend the verification email.',
				}).data,
			} as Parameters<typeof verificationActor.send>[0])
		}
	}
	async function continueAfterVerification() {
		if (
			!transition({
				type: 'CHECK',
				data: uiContext({ status: 'checking' }).data,
			} as Parameters<typeof verificationActor.send>[0])
		)
			return
		try {
			const session = await fetchSessionInfo()
			if (session === undefined) {
				transition({
					type: 'CANCEL',
					data: uiContext({ status: 'idle' }).data,
				} as Parameters<typeof verificationActor.send>[0])
				return
			}
			const feedback = resolveContinueVerificationFeedback(session)
			if (feedback.status === 'verified') {
				await router.navigate({
					href: resolvePostVerificationRedirect(redirectTo),
				})
				return
			}
			transition({
				type:
					(feedback.tone === 'error' ? 'error' : 'success') === 'success'
						? 'RESPONSE_OK'
						: 'RESPONSE_ERROR',
				data: { message: feedback.message },
			} as Parameters<typeof verificationActor.send>[0])
		} catch {
			transition({
				type: 'RESPONSE_ERROR',
				data: uiContext({
					status: 'error',
					message: 'Unable to check verification status. Try again.',
				}).data,
			} as Parameters<typeof verificationActor.send>[0])
		}
	}
	return (
		<AccountManagementShell
			ref={pollDelivery}
			layout="form"
			maxWidth={layoutMaxWidths.content}
		>
			<div
				data-testid="pending-verification-page"
				{...css(pendingVerificationLayoutCss)}
			>
				<img
					src={publicAsset('/images/kody-envelope.png')}
					alt="Kody holding a sealed envelope with a green wax K stamp"
					width={686}
					height={1305}
					{...css(pendingVerificationImageCss)}
				/>
				<div {...css(pendingVerificationCopyCss)}>
					<AccountManagementHeader
						title="Check your email"
						description="Your Kody account is ready. Verify your email before connecting an AI agent or using MCP."
					/>
					{renderEmailVerificationPrompt({
						email: data.email,
						description:
							'We sent a verification link to your inbox. MCP access stays locked until you verify. Keep this browser signed in so you can resend the email or continue once the link works.',
						delivery,
						resendStatus,
						checking: verification.status === 'checking',
						resendMessage,
						resendTone,
						onResend: () => {
							void resend()
						},
						continueLabel: "I've verified, continue",
						onContinue: () => {
							void continueAfterVerification()
						},
						secondaryHref: '/account',
						secondaryLabel: 'Account settings',
					})}
				</div>
			</div>
		</AccountManagementShell>
	)
}

const pendingVerificationLayoutCss = {
	'--display': 'grid',
	'--grid-template-columns': 'auto minmax(0, 1fr)',
	'--gap': spacing.xl,
	'--align-items': 'center',
	'--mobile_grid-template-columns': 'minmax(0, 1fr)',
	'--mobile_justify-items': 'center',
	'--mobile_gap': spacing.lg,
}

const pendingVerificationImageCss = {
	'--width': 'min(16rem, 36vw)',
	'--max-height': 'min(28rem, 70vh)',
	'--height': 'auto',
	'--object-fit': 'contain',
	'--display': 'block',
	'--mobile_width': 'min(12rem, 58vw)',
	'--mobile_max-height': 'min(18rem, 38vh)',
}

const pendingVerificationCopyCss = {
	'--display': 'grid',
	'--gap': spacing.lg,
	'--min-width': '0',
	'--width': '100%',
}

const mutationResources = ['loadAccountPage'] as const
