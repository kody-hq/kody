import { css } from '@tokenami/css'
import { Alert } from '../components/alert.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { uiState, uiContext, sendUiEvent } from '#client/ui-actor.ts'
import { useCallback, useRef, useState, type FormEvent } from 'react'
import { useResourceLifetime } from '../lib/primitives.ts'
import { useActor } from '@xstate/react'
import { resolveSignInStatusAfterPageshow } from '#client/routes/oauth-authorize-bfcache.ts'
import {
	oauthConsentState,
	type OAuthConsentState,
	type OAuthAuthorizeDecision,
} from '#client/routes/oauth-consent-state.ts'
import {
	emailVerificationState,
	type EmailVerificationState,
} from '#client/routes/email-verification-state.ts'
import { useServerFn } from '@tanstack/react-start'
import { submitOAuthDecision } from '#start/server/oauth-decision'
import { useSessionInfo } from '../session-info.ts'
import { buildAuthLink } from '#client/auth-links.ts'
import {
	emptyPublicFormProtection,
	honeypotFieldName,
	readPublicFormProtection,
	renderTurnstileWidgets,
	resetTurnstileWidgets,
	turnstileResponseFieldName,
	turnstileWidgetClassName,
} from '#client/public-form-protection.ts'
import { resolveAuthorizeEmailVerified } from '#client/routes/oauth-authorize-email-verified.ts'
import {
	oauthAuthorizeActionsDisabled,
	oauthAuthorizeApproveAriaLabel,
	oauthAuthorizeConsentDecision,
	oauthAuthorizeConsentFormAttrs,
	oauthAuthorizeEmailVerificationDenyDisabled,
	oauthAuthorizeGrantHeading,
	oauthAuthorizeOrgField,
} from '#client/routes/oauth-authorize-form.ts'
import { resolvePasswordAuthRedirect } from '#client/routes/resolve-password-auth-redirect.ts'
import { getSessionDisplayName, type SessionInfo } from '#client/session.ts'
import {
	webauthnAuthenticationOptions as webauthnAuthenticationOptionsFn,
	webauthnAuthenticationVerify as webauthnAuthenticationVerifyFn,
} from '#start/server/auth-mutations'
import {
	buildMcpAuthorizeClientFailureAgentPrompt,
	buildMcpAuthorizeErrorAgentPrompt,
} from '#universal/error-agent-prompt-presets.ts'
import {
	codexDcrLoginCommand,
	oauthAuthorizeClientDisplayName,
	oauthAuthorizeFetchStatusLabel,
	type OAuthAuthorizeClientFailure,
} from '#universal/oauth-authorize-client-failure.ts'
import type { OAuthAuthorizeLoaderData } from '#universal/loader-data.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import {
	cardCss,
	descriptionCss,
	detailItemCss,
	detailLabelCss,
	fieldCss,
	fieldLabelCss,
	insetCardCss,
	listCss,
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	sectionTitleCss,
	stackedPageCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { startAuthentication } from '@simplewebauthn/browser'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { Honeypot } from '../components/honeypot-field.tsx'
import { PasswordRevealInput } from '../components/password-reveal-input.tsx'
import { ProviderIcon } from '../components/provider-icons.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { useHydrated } from '../components/use-hydrated.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useSocialSignIn, type PublicAuthConfig } from '../social-sign-in.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	renderEmailVerificationPrompt as EmailVerificationPrompt,
	useResendVerification,
} from './email-verification-prompt.tsx'
import { AuthorizeOrgField } from './oauth-authorize-org-picker.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import {
	AuthorizeProfileField,
	workspaceConsentProfiles,
} from './oauth-authorize-profile-picker.tsx'
import {
	AllConsentWorkspaces,
	ConsentWorkspaceDisclosure,
	LockedConsentWorkspace,
	consentDisclosureCss,
	consentWorkspaceTabsCss,
} from './oauth-workspace-disclosure.tsx'
import { SpecificWorkspaces } from './oauth-specific-workspaces.tsx'
import {
	OAuthAuthorizeConnectionHeader,
	OAuthAuthorizeDisconnectFooter,
	OAuthAuthorizeGuestConnected,
	OAuthAuthorizeSignedOutChoices,
} from './oauth-authorize-guest.tsx'
import { Input } from '../components/input.tsx'
type OAuthAuthorizeStatus = 'idle' | 'loading' | 'ready' | 'error'

type OAuthAuthorizeClient = Extract<
	OAuthAuthorizeLoaderData,
	{ ok: true }
>['client']

function oauthAuthorizeClientVerificationText(client: OAuthAuthorizeClient) {
	switch (client.verification) {
		case 'kody':
			return { verification: client.verification, text: 'Official Kody app.' }
		case 'domain':
			return {
				verification: client.verification,
				text: `App details published by ${client.host ?? 'its developer'}. Only approve if you trust that site.`,
			}
		case 'unverified':
			return {
				verification: client.verification,
				text: 'Unverified app. Only approve if you started this connection.',
			}
		default: {
			const exhaustive: never = client.verification
			return exhaustive
		}
	}
}

function oauthAuthorizeAccessLead(
	status: OAuthAuthorizeStatus,
	clientLabel: string,
) {
	switch (status) {
		case 'ready':
			return `${clientLabel} wants to access your kody account.`
		case 'idle':
		case 'loading':
			return null
		case 'error':
			return null
		default: {
			const exhaustive: never = status
			return exhaustive
		}
	}
}

/**
 * The OAuth client did not resolve. Two different stories: the app's
 * metadata host failed (on the app's side; retry, or for the Codex CLI use
 * dynamic registration), or Kody has no registration for the client (the app
 * must sign in again so it registers anew). Never shows the raw client id.
 */
function OAuthAuthorizeClientFailureCard(props: {
	failure: OAuthAuthorizeClientFailure
	retryHref: string
}) {
	const { failure } = props
	const prompt = buildMcpAuthorizeClientFailureAgentPrompt({ failure })
	if (failure.kind === 'missing_registration') {
		return (
			<section
				{...css(cardCss)}
				data-testid="oauth-authorize-client-failure"
				data-failure-kind="missing_registration"
			>
				<h2 {...css(sectionTitleCss)}>This connection is not registered</h2>
				<p role="alert" {...css(descriptionCss)}>
					Kody has no registration for the app that sent you here. The app is
					reusing a saved sign-in that Kody no longer has, so trying again from
					this page will not help.
				</p>
				<ol {...css(listCss)}>
					<li>
						In your app, log out of Kody and sign in again so it registers a new
						connection.
					</li>
					<li>
						If the app has no log out option, remove Kody from the app and add
						it again.
					</li>
				</ol>
				<p {...css(descriptionCss)}>
					Using Codex? Run{' '}
					<code className={codeClass}>codex mcp logout {'<server>'}</code> then{' '}
					<code className={codeClass}>codex mcp login {'<server>'}</code>.
				</p>
				<ErrorAgentPromptButton prompt={prompt} />
			</section>
		)
	}
	const appName = oauthAuthorizeClientDisplayName(failure)
	const statusLabel = oauthAuthorizeFetchStatusLabel(failure)
	return (
		<section
			{...css(cardCss)}
			data-testid="oauth-authorize-client-failure"
			data-failure-kind="metadata_fetch"
		>
			<h2 {...css(sectionTitleCss)}>
				{appName === 'this app'
					? "Kody couldn't load this app's details"
					: `Kody couldn't load ${appName}'s details`}
			</h2>
			<p role="alert" {...css(descriptionCss)}>
				Before you can approve, Kody downloads a short description of the app
				from the app's own website. That download failed. This is a problem on
				the app's side, not with your Kody account, and it is often temporary.
			</p>
			<dl {...css(failureDetailsCss)}>
				<div {...css(detailItemCss)}>
					<dt {...css(detailLabelCss)}>Host</dt>
					<dd className={failureValueClass}>{failure.host}</dd>
				</div>
				<div {...css(detailItemCss)}>
					<dt {...css(detailLabelCss)}>Response</dt>
					<dd className={failureValueClass}>{statusLabel}</dd>
				</div>
			</dl>
			<div
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
				})}
			>
				<Button
					href={props.retryHref}
					data-testid="oauth-authorize-retry"
					variant="primary"
					size="md"
					reloadDocument
					{...css(retryLinkCss)}
				>
					Retry
				</Button>
			</div>
			{failure.client === 'codex' ? (
				<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					<p {...css(descriptionCss)}>
						Using the Codex CLI? Sign in with dynamic registration instead.
						Replace <code className={codeClass}>{'<server>'}</code> with the
						name from <code className={codeClass}>codex mcp list</code>:
					</p>
					<pre {...css(commandCss)}>
						<code>{codexDcrLoginCommand}</code>
					</pre>
					<div {...css({ '--justify-self': 'start' })}>
						<CopyTextButton
							value={codexDcrLoginCommand}
							idleLabel="Copy command"
							variant="ghost"
							size="sm"
						/>
					</div>
					<p {...css(descriptionCss)}>
						The Codex app has no such switch. Try again in a few minutes.
					</p>
				</div>
			) : failure.client === 'chatgpt' ? (
				<p {...css(descriptionCss)}>
					ChatGPT has no way to sign in differently. Try again in a few minutes.
				</p>
			) : null}
			<ErrorAgentPromptButton prompt={prompt} />
		</section>
	)
}

function renderOauthAuthorizeGrant(input: {
	clientLabel: string
	scopes: ReadonlyArray<string>
	selectedOrgSlug: string | null
	allWorkspaces: boolean
	selectedCount: number | null
	profileMode: boolean
}) {
	return (
		<div
			data-testid="oauth-authorize-grant"
			{...css({ '--display': 'grid', '--gap': spacing.xs })}
		>
			<p
				{...css(descriptionCss, {
					'--color': colors.text,
					'--font-weight': typography.fontWeight.semibold,
				})}
			>
				{input.allWorkspaces
					? `${input.clientLabel} gets full access, at your role in each workspace.`
					: input.selectedCount !== null
						? `${input.clientLabel} gets full access in the workspaces you choose.`
						: input.profileMode
							? `${input.clientLabel} acts only as the profile you pick, in that profile's workspace.`
							: input.selectedOrgSlug
								? `${input.clientLabel} gets full access in @${input.selectedOrgSlug}.`
								: `${oauthAuthorizeGrantHeading(null)}.`}
			</p>
			{input.scopes.length > 0 ||
			input.allWorkspaces ||
			input.selectedCount !== null ? (
				<details
					data-testid="oauth-authorize-oidc-scopes"
					{...css(consentDisclosureCss)}
				>
					<summary>Details</summary>
					<div>
						{input.allWorkspaces || input.selectedCount !== null ? (
							<p {...css(descriptionCss)}>Expires after 30 days without use.</p>
						) : null}
						{input.scopes.length > 0 ? (
							<p {...css(descriptionCss)}>
								These OAuth scopes are identity claims. They do not limit what
								the assistant can do.
							</p>
						) : null}
						<p
							{...css(descriptionCss, {
								'--display': 'flex',
								'--flex-wrap': 'wrap',
								'--column-gap': spacing.md,
								'--row-gap': spacing.xs,
								'--align-items': 'baseline',
							})}
						>
							{input.scopes.map((scope) => (
								<code key={scope}>{scope}</code>
							))}
						</p>
					</div>
				</details>
			) : null}
		</div>
	)
}

export function OAuthAuthorizeRoute({
	data,
	session,
	authProviders,
}: {
	data: OAuthAuthorizeLoaderData
	session: SessionInfo | null
	authProviders: PublicAuthConfig
}) {
	const requestResendVerification = useResendVerification()
	const fetchSessionInfo = useSessionInfo()
	const startSocialSignIn = useSocialSignIn()
	const submitDecisionRequest = useServerFn(submitOAuthDecision)
	const webauthnAuthenticationOptions = useServerFn(
		webauthnAuthenticationOptionsFn,
	)
	const webauthnAuthenticationVerify = useServerFn(
		webauthnAuthenticationVerifyFn,
	)
	const invalidatePages = usePageInvalidation(mutationResources, {
		refreshShell: true,
		refreshRoute: true,
	})
	const currentHref = useMatchedPageScope().pageLocation.href
	const [interactionSnapshot, , interactionActor] = useActor(oauthConsentState)
	const interaction = uiState<OAuthConsentState>(interactionSnapshot)
	const transition = useCallback(
		(event: Parameters<typeof interactionActor.send>[0]) =>
			sendUiEvent(interactionActor, event),
		[interactionActor],
	)
	const getInteraction = useCallback(
		() => uiState<OAuthConsentState>(interactionActor.getSnapshot()),
		[interactionActor],
	)
	const message =
		interaction.status === 'error'
			? { type: 'error' as const, text: interaction.message }
			: interaction.status === 'reset_complete'
				? { type: 'info' as const, text: interaction.message }
				: interaction.status === 'idle' && !data.ok
					? { type: 'error' as const, text: data.error }
					: null
	const info = data.ok ? data : null
	const status: OAuthAuthorizeStatus = data.ok ? 'ready' : 'error'
	const allowClientReset = !data.ok && data.allowClientReset
	const guestConnection =
		interaction.status === 'guest' ? interaction.connection : null
	const clientFailure =
		(interaction.status === 'error' ? interaction.clientFailure : null) ??
		(!data.ok ? (data.clientFailure ?? null) : null)
	const submittingDecision =
		interaction.status === 'deciding' || interaction.status === 'redirecting'
			? interaction.decision
			: null
	const resetCompleted = interaction.status === 'reset_complete'
	const [verificationSnapshot, , verificationActor] = useActor(
		emailVerificationState,
	)
	const verification = uiState<EmailVerificationState>(verificationSnapshot)
	const transitionVerification = useCallback(
		(event: Parameters<typeof verificationActor.send>[0]) =>
			sendUiEvent(verificationActor, event),
		[verificationActor],
	)

	const resendStatus =
		verification.status === 'sending' ? ('sending' as const) : ('idle' as const)
	const resendMessage = 'message' in verification ? verification.message : null
	const resendTone =
		verification.status === 'error' ? ('error' as const) : ('info' as const)
	const consentInteractive = useHydrated()
	const { turnstileSiteKey } = authProviders
	const formRef = useRef<HTMLFormElement>(null)
	const mounted = useRef(false)
	const [pickedOrgSlug, setPickedOrgSlug] = useState<
		string | null | undefined
	>()
	const [pickedProfileId, setPickedProfileId] = useState('')
	const requiredOrgSlug =
		info && 'requiredOrgSlug' in info ? (info.requiredOrgSlug ?? null) : null
	const workspaceAccess = info?.workspaceAccess
	const [selectedWorkspaces, setSelectedWorkspaces] = useState<Array<string>>(
		[],
	)
	const [workspaceMode, setWorkspaceMode] = useState<string | null>(null)
	const workspaceTab =
		workspaceMode ??
		(workspaceAccess?.included.length
			? 'all'
			: workspaceAccess?.allowsSelection
				? 'selected'
				: 'single')
	const allWorkspaces =
		workspaceTab === 'all' && !!workspaceAccess?.included.length
	const specificWorkspaces =
		workspaceTab === 'selected' && !!workspaceAccess?.allowsSelection
	const eligibleWorkspaces =
		info?.orgs.filter((org) => workspaceAccess?.included.includes(org.slug)) ??
		[]
	const excludedWorkspaces =
		info?.orgs.filter((org) => workspaceAccess?.excluded.includes(org.slug)) ??
		[]
	const validSelection = selectedWorkspaces.filter((slug) =>
		workspaceAccess?.included.includes(slug),
	)
	const profileMode = workspaceTab === 'profile'
	const displayedOrgSlug = requiredOrgSlug
		? requiredOrgSlug
		: pickedOrgSlug === undefined
			? (info?.selectedOrgSlug ?? null)
			: pickedOrgSlug
	const profiles = workspaceConsentProfiles(info?.orgs ?? [], requiredOrgSlug)
	const selectedProfile = profileMode
		? profiles.find((profile) => profile.id === pickedProfileId)
		: undefined
	useResourceLifetime(() => {
		mounted.current = true
		function pageshow(event: PageTransitionEvent) {
			const current = getInteraction()
			const busy =
				current.status === 'signing_in' || current.status === 'redirecting'
			if (
				busy &&
				resolveSignInStatusAfterPageshow(event.persisted, 'submitting') ===
					'idle'
			) {
				if (current.status === 'signing_in') current.controller.abort()
				transition({
					type: 'RESET',
					data: uiContext({ status: 'idle' }).data,
				} as Parameters<typeof interactionActor.send>[0])
				resetTurnstileWidgets()
			}
		}
		window.addEventListener('pageshow', pageshow)
		return () => {
			mounted.current = false
			const current = getInteraction()
			if (current.status === 'signing_in') current.controller.abort()
			window.removeEventListener('pageshow', pageshow)
		}
	}, [getInteraction, transition])
	const renderTurnstile = useCallback(
		(node: HTMLDivElement | null) => {
			if (node && turnstileSiteKey)
				void renderTurnstileWidgets(turnstileSiteKey)
		},
		[turnstileSiteKey],
	)
	function protection() {
		const form = formRef.current
		return form
			? readPublicFormProtection(new FormData(form), form)
			: emptyPublicFormProtection()
	}
	function signInError(
		controller: AbortController,
		text: string | null,
		resetChallenge = true,
	) {
		const current = getInteraction()
		if (
			!mounted.current ||
			controller.signal.aborted ||
			current.status !== 'signing_in' ||
			current.controller !== controller
		)
			return
		if (text) {
			if (resetChallenge) resetTurnstileWidgets()
			transition({
				...({
					type: 'RESPONSE_ERROR',
					data: uiContext({
						status: 'error',
						message: text,
						clientFailure: null,
					}).data,
				} as Parameters<typeof interactionActor.send>[0]),
				requestId: controller,
			})
		} else
			transition({
				...({
					type: 'RESET',
					data: uiContext({ status: 'idle' }).data,
				} as Parameters<typeof interactionActor.send>[0]),
				requestId: controller,
			})
	}
	async function signIn(provider?: string) {
		const controller = new AbortController()
		if (
			!transition({
				...({
					type: 'SIGN_IN',
					data: uiContext({ status: 'signing_in', controller }).data,
				} as Parameters<typeof interactionActor.send>[0]),
				requestId: controller,
			})
		)
			return
		const redirectTo = readOAuthResumeTarget()
		try {
			if (provider) {
				const error = await startSocialSignIn(provider, redirectTo, {
					signal: controller.signal,
				})
				if (error) signInError(controller, error, false)
				return
			}
			const options = await webauthnAuthenticationOptions({ data: {} })
			if (!options) return
			if (!options.successful || options?.ok !== true || !options.options) {
				signInError(controller, 'Unable to start passkey sign-in.')
				return
			}
			let response
			try {
				response = await startAuthentication({ optionsJSON: options.options })
			} catch {
				signInError(controller, null)
				return
			}
			controller.signal.throwIfAborted()
			const result = await webauthnAuthenticationVerify({
				data: { response, rememberMe: false, ...protection() },
			})
			controller.signal.throwIfAborted()
			if (!result) return
			if (!result.successful || result?.ok !== true) {
				signInError(
					controller,
					typeof result?.error === 'string'
						? result.error
						: 'Passkey sign-in failed.',
				)
				return
			}
			window.location.assign(
				resolvePasswordAuthRedirect({
					mode: 'login',
					requiresTwoFactor: result.requiresTwoFactor === true,
					accountRestoreRequired: result.accountRestoreRequired === true,
					redirectTo,
				}),
			)
		} catch {
			if (!controller.signal.aborted)
				signInError(controller, 'Network error. Please try again.', !provider)
		}
	}
	function readOAuthResumeTarget() {
		return normalizeRedirectTo(currentHref)
	}
	async function refreshSession() {
		const nextSession = await fetchSessionInfo()
		if (nextSession === undefined) return
		await invalidatePages()
		return nextSession
	}
	async function handleResendVerification() {
		if (
			!transitionVerification({
				type: 'RESEND',
				data: uiContext({ status: 'sending' }).data,
			} as Parameters<typeof verificationActor.send>[0])
		)
			return
		try {
			const result = await requestResendVerification(readOAuthResumeTarget())
			if (!mounted.current) return
			if (!result) {
				transitionVerification({
					type: 'CANCEL',
					data: uiContext({ status: 'idle' }).data,
				} as Parameters<typeof verificationActor.send>[0])
				return
			}
			if (result.ok) await refreshSession()
			if (mounted.current)
				transitionVerification({
					type:
						(result.ok ? 'success' : 'error') === 'success'
							? 'RESPONSE_OK'
							: 'RESPONSE_ERROR',
					data: { message: result.message },
				} as Parameters<typeof verificationActor.send>[0])
		} catch {
			if (mounted.current)
				transitionVerification({
					type: 'RESPONSE_ERROR',
					data: uiContext({
						status: 'error',
						message: 'Unable to resend the verification email.',
					}).data,
				} as Parameters<typeof verificationActor.send>[0])
		}
	}
	async function handleContinueAfterVerify() {
		if (
			!transitionVerification({
				type: 'CHECK',
				data: uiContext({ status: 'checking' }).data,
			} as Parameters<typeof verificationActor.send>[0])
		)
			return
		try {
			const nextSession = await refreshSession()
			if (!mounted.current) return
			if (nextSession === undefined) {
				transitionVerification({
					type: 'CANCEL',
					data: uiContext({ status: 'idle' }).data,
				} as Parameters<typeof verificationActor.send>[0])
				return
			}
			transitionVerification({
				type: 'RESPONSE_OK',
				data: uiContext({
					status: 'success',
					message: nextSession?.emailVerified
						? 'Email verified. You can approve the connection now.'
						: 'Still waiting on verification. Keep this page open, finish verification in another tab, then continue.',
				}).data,
			} as Parameters<typeof verificationActor.send>[0])
		} catch {
			if (mounted.current)
				transitionVerification({
					type: 'RESPONSE_ERROR',
					data: uiContext({
						status: 'error',
						message: 'Unable to check verification status. Try again.',
					}).data,
				} as Parameters<typeof verificationActor.send>[0])
		}
	}

	async function submitDecision(
		decision: OAuthAuthorizeDecision,
		form?: HTMLFormElement,
	) {
		const request = {}
		if (
			!transition({
				...({
					type: 'DECIDE',
					data: uiContext({ status: 'deciding', decision, request }).data,
				} as Parameters<typeof interactionActor.send>[0]),
				requestId: request,
			})
		)
			return

		try {
			const body = new URLSearchParams()
			body.set('decision', decision)
			if (data.expectedActor !== undefined)
				body.set('expectedActor', data.expectedActor)
			if (decision === 'approve' && form) {
				const formData = new FormData(form)
				const org = String(formData.get('org') ?? '').trim()
				if (org) body.set('org', org)
				const scope = formData.get('workspace_access')
				if (typeof scope === 'string') body.set('workspace_access', scope)
				const profileId = String(formData.get('profile_id') ?? '').trim()
				if (profileId) body.set('profile_id', profileId)
				const email = String(formData.get('email') ?? '').trim()
				const password = String(formData.get('password') ?? '')
				if (email || password) {
					if (!email || !password) {
						transition({
							...({
								type: 'RESPONSE_ERROR',
								data: uiContext({
									status: 'error',
									message: 'Email and password are required.',
									clientFailure: null,
								}).data,
							} as Parameters<typeof interactionActor.send>[0]),
							requestId: request,
						})
						return
					}
					body.set('email', email)
					body.set('password', password)
					const protection = readPublicFormProtection(formData, form)
					body.set(honeypotFieldName, protection[honeypotFieldName])
					body.set(
						turnstileResponseFieldName,
						protection[turnstileResponseFieldName],
					)
				}
			}
			const payload = await submitDecisionRequest({
				data: {
					search: window.location.search,
					fields: Object.fromEntries(body),
					workspaceOrgs: form
						? new FormData(form)
								.getAll('workspace_org')
								.filter((value): value is string => typeof value === 'string')
						: undefined,
				},
			})
			if (!payload) return
			const current = getInteraction()
			if (
				!mounted.current ||
				current.status !== 'deciding' ||
				current.request !== request
			)
				return
			if (!payload.successful) {
				resetTurnstileWidgets()
				const errorText =
					typeof payload?.error === 'string'
						? payload.error
						: 'Unable to complete authorization.'
				transition({
					...({
						type: 'RESPONSE_ERROR',
						data: uiContext({
							status: 'error',
							message: errorText,
							clientFailure: payload?.clientFailure ?? null,
						}).data,
					} as Parameters<typeof interactionActor.send>[0]),
					requestId: request,
				})
				if (payload?.code === 'email_verification_required') {
					await refreshSession()
				}
				return
			}
			if (payload.guest && payload.redirectTo) {
				transition({
					...({
						type: 'GUEST_CREATED',
						data: uiContext({
							status: 'guest',
							connection: {
								redirectTo: payload.redirectTo,
								claimUrl: payload.guest.claimUrl,
								expiresAt: payload.guest.expiresAt,
							},
						}).data,
					} as Parameters<typeof interactionActor.send>[0]),
					requestId: request,
				})
				return
			}
			if (payload?.redirectTo) {
				transition({
					...({
						type: 'REDIRECT',
						data: uiContext({ status: 'redirecting', decision }).data,
					} as Parameters<typeof interactionActor.send>[0]),
					requestId: request,
				})
				window.location.assign(payload.redirectTo)
				return
			}
			if (typeof payload?.message === 'string') {
				transition({
					...({
						type: 'CLIENT_RESET',
						data: uiContext({
							status: 'reset_complete',
							message: payload.message,
						}).data,
					} as Parameters<typeof interactionActor.send>[0]),
					requestId: request,
				})
				return
			}
			transition({
				...({
					type: 'RESPONSE_ERROR',
					data: uiContext({
						status: 'error',
						message: 'Missing redirect response.',
						clientFailure: null,
					}).data,
				} as Parameters<typeof interactionActor.send>[0]),
				requestId: request,
			})
		} catch {
			const current = getInteraction()
			if (
				!mounted.current ||
				current.status !== 'deciding' ||
				current.request !== request
			)
				return
			resetTurnstileWidgets()
			transition({
				...({
					type: 'RESPONSE_ERROR',
					data: uiContext({
						status: 'error',
						message: 'Network error. Please try again.',
						clientFailure: null,
					}).data,
				} as Parameters<typeof interactionActor.send>[0]),
				requestId: request,
			})
		} finally {
			const current = getInteraction()
			if (
				mounted.current &&
				current.status === 'deciding' &&
				current.request === request
			)
				transition({
					...({
						type: 'RESET',
						data: uiContext({ status: 'idle' }).data,
					} as Parameters<typeof interactionActor.send>[0]),
					requestId: request,
				})
		}
	}

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		await submitDecision('approve', event.currentTarget)
	}

	const clientLabel = info?.client?.name ?? 'Unknown client'
	const clientVerification = info?.client
		? oauthAuthorizeClientVerificationText(info.client)
		: null
	const scopes = info?.scopes ?? []
	const sessionEmail = session?.email ?? ''
	const sessionDisplayName = getSessionDisplayName(session)
	const isSessionReady = true
	const isSessionLoading = false
	const requireCredentials = info?.requireCredentials === true
	const isLoggedIn =
		isSessionReady && Boolean(sessionEmail) && !requireCredentials
	const emailVerified = resolveAuthorizeEmailVerified({
		isSessionReady,
		sessionEmailVerified: session?.emailVerified,
		infoEmailVerified: info?.emailVerified,
	})
	const needsEmailVerification = isLoggedIn && !emailVerified
	const showResetClientCard = allowClientReset && !resetCompleted
	const showSignedOutChoices =
		!isLoggedIn && !sessionEmail && !resetCompleted && !clientFailure
	const showAuthorizeForm =
		!showSignedOutChoices &&
		!resetCompleted &&
		!needsEmailVerification &&
		status !== 'error' &&
		!clientFailure
	const showConsentCard = showAuthorizeForm && isLoggedIn && status === 'ready'
	const hydrated = consentInteractive
	const consentForm = oauthAuthorizeConsentFormAttrs(currentHref)
	const orgField = oauthAuthorizeOrgField({
		orgs: info?.orgs ?? [],
		selectedOrgSlug: displayedOrgSlug,
		signedIn: isLoggedIn,
		requiredOrgSlug,
	})
	const denyDisabled =
		interaction.status === 'signing_in' ||
		oauthAuthorizeActionsDisabled({
			hydrated,
			statusReady: status === 'ready',
			submitting: Boolean(submittingDecision),
			sessionLoading: isSessionLoading,
			needsEmailVerification,
		})
	const actionsDisabled =
		denyDisabled ||
		(profileMode
			? !selectedProfile
			: specificWorkspaces
				? validSelection.length === 0
				: !allWorkspaces && orgField.kind === 'missing')
	const resetClientDisabled =
		Boolean(submittingDecision) || isSessionLoading || !isLoggedIn
	const formReady = hydrated && status === 'ready' && !isSessionLoading
	const accessLead = oauthAuthorizeAccessLead(status, clientLabel)
	const authorizeLabel = submittingDecision
		? 'Submitting...'
		: isLoggedIn
			? 'Approve connection'
			: 'Authorize'
	const approveAriaLabel = oauthAuthorizeApproveAriaLabel({
		hydrated,
		label: authorizeLabel,
	})
	const resetClientLabel =
		submittingDecision === 'reset-client'
			? 'Resetting this connection...'
			: 'Reset this connection'
	const verificationNotice = clientVerification ? (
		<Alert
			data-testid="oauth-authorize-client-verification"
			data-verification={clientVerification.verification}
			{...css({
				'--padding-block': spacing.xs,
				'--padding-inline': spacing.sm,
			})}
		>
			{clientVerification.text}
		</Alert>
	) : null
	const grantSummary =
		status === 'ready'
			? renderOauthAuthorizeGrant({
					clientLabel,
					scopes,
					selectedOrgSlug: requiredOrgSlug ?? displayedOrgSlug,
					allWorkspaces,
					selectedCount: specificWorkspaces ? validSelection.length : null,
					profileMode,
				})
			: null

	if (guestConnection) {
		return (
			<section {...pageProps}>
				<OAuthAuthorizeGuestConnected
					clientLabel={clientLabel}
					connection={guestConnection}
				/>
				<OAuthAuthorizeDisconnectFooter clientLabel={clientLabel} />
			</section>
		)
	}

	return (
		<section {...pageProps}>
			{showConsentCard ? null : (
				<OAuthAuthorizeConnectionHeader clientLabel={clientLabel} />
			)}
			{showConsentCard ? null : verificationNotice}
			{accessLead && status !== 'ready' ? (
				<p {...css(pageDescriptionCss, { '--text-align': 'center' })}>
					{accessLead}
				</p>
			) : null}
			{showConsentCard ? null : grantSummary}
			{isLoggedIn && !showConsentCard ? (
				<section {...css(insetCardCss)}>
					<p
						{...css({
							'--margin': 0,
							'--font-weight': typography.fontWeight.medium,
							'--color': colors.text,
						})}
					>
						Signed in as {sessionDisplayName}
					</p>
					<p {...css(descriptionCss)}>
						{resetCompleted
							? 'Start the connection again from your client to continue with this account.'
							: needsEmailVerification
								? 'Verify your email before approving MCP access. Keep this page open so the original OAuth request is preserved.'
								: 'Approve to continue with this account.'}
					</p>
				</section>
			) : null}
			{needsEmailVerification ? (
				<EmailVerificationPrompt
					email={sessionEmail}
					description="MCP authorization cannot finish until this account email is verified. Resend the link here if needed. Keep this page open, verify in another tab, then continue without restarting the host connection."
					delivery={session?.emailVerificationDelivery ?? null}
					resendStatus={resendStatus}
					checking={verification.status === 'checking'}
					resendMessage={resendMessage}
					resendTone={resendTone}
					onResend={() => void handleResendVerification()}
					continueLabel="I've verified, continue"
					onContinue={() => void handleContinueAfterVerify()}
				/>
			) : null}
			{needsEmailVerification && !resetCompleted ? (
				<div {...css({ '--margin-bottom': spacing.md })}>
					<Button
						type="button"
						data-testid="oauth-authorize-email-verify-deny"
						disabled={oauthAuthorizeEmailVerificationDenyDisabled({
							hydrated,
							submitting: Boolean(submittingDecision),
							sessionLoading: isSessionLoading,
						})}
						aria-label={oauthAuthorizeApproveAriaLabel({
							hydrated,
							label: 'Deny',
						})}
						onClick={() => submitDecision('deny')}
						variant="secondary"
						size="md"
					>
						Deny
					</Button>
				</div>
			) : null}
			{clientFailure ? (
				<OAuthAuthorizeClientFailureCard
					failure={clientFailure}
					retryHref={currentHref}
				/>
			) : null}
			{message && !clientFailure ? (
				<Alert
					role={message.type === 'error' ? 'alert' : undefined}
					tone={message.type}
				>
					{message.text}
				</Alert>
			) : null}
			{message?.type === 'error' && !clientFailure ? (
				<ErrorAgentPromptButton
					prompt={buildMcpAuthorizeErrorAgentPrompt({
						errorMessage: message.text,
					})}
				/>
			) : null}
			{showResetClientCard ? (
				<section {...css(cardCss)}>
					<p {...css(sectionTitleCss)}>Reset stored connection</p>
					<p {...css(descriptionCss)}>
						Revoke this account&apos;s grants for the client, then start the
						connection again. Shared client registrations used by other accounts
						stay in place.
					</p>
					{isLoggedIn ? (
						<Button
							type="button"
							disabled={resetClientDisabled}
							onClick={() => submitDecision('reset-client')}
							variant="danger"
							size="md"
						>
							{resetClientLabel}
						</Button>
					) : isSessionReady ? (
						<p {...css(descriptionCss)}>
							Sign in first, then reset this connection.
						</p>
					) : null}
				</section>
			) : null}
			{showSignedOutChoices ? (
				<OAuthAuthorizeSignedOutChoices
					clientLabel={clientLabel}
					loginHref={buildAuthLink('/login', readOAuthResumeTarget())}
					signupHref={buildAuthLink('/signup', readOAuthResumeTarget())}
					disabled={!formReady || Boolean(submittingDecision)}
					tryingOut={submittingDecision === 'guest'}
					onTryItOut={
						requiredOrgSlug ? undefined : () => void submitDecision('guest')
					}
				/>
			) : null}
			{showAuthorizeForm ? (
				<form
					ref={formRef}
					method={consentForm.method}
					action={consentForm.action}
					data-testid="oauth-authorize-form"
					aria-busy={
						!hydrated ||
						interaction.status === 'deciding' ||
						interaction.status === 'redirecting' ||
						interaction.status === 'signing_in'
					}
					{...css(cardCss, {
						'--gap': spacing.sm,
						'--opacity': formReady ? 1 : 0.7,
					})}
					onSubmit={handleSubmit}
				>
					{showConsentCard ? (
						<>
							<header {...css(pageHeaderCss)}>
								<span {...css(pageEyebrowCss)}>Kody secure connection</span>
								<h1 {...css(pageTitleCss)}>Approve this connection?</h1>
							</header>
							{grantSummary}
							{verificationNotice}
							<p {...css(descriptionCss)}>Signed in as {sessionDisplayName}</p>
							{requiredOrgSlug ? (
								<LockedConsentWorkspace slug={requiredOrgSlug} />
							) : null}
						</>
					) : null}
					{hydrated ? null : (
						<p role="status" {...css(visuallyHiddenCss)}>
							Connection approval is available after the page finishes loading.
						</p>
					)}
					<input
						type="hidden"
						name="decision"
						value={oauthAuthorizeConsentDecision}
					/>
					{info?.expectedActor !== undefined ? (
						<input
							type="hidden"
							name="expectedActor"
							value={info.expectedActor}
						/>
					) : null}
					{isLoggedIn && info ? (
						<Tabs
							id="oauth-workspace-access"
							activeTab={workspaceTab}
							onActiveTabChange={setWorkspaceMode}
						>
							<input
								type="hidden"
								name="workspace_access"
								value={
									allWorkspaces
										? 'all'
										: specificWorkspaces
											? 'selected'
											: 'single'
								}
							/>
							<TabList
								aria-label="Workspace access"
								{...css(consentWorkspaceTabsCss)}
							>
								{workspaceAccess ? (
									<Tab name="all" disabled={!workspaceAccess.included.length}>
										All workspaces
									</Tab>
								) : null}
								{workspaceAccess?.allowsSelection ? (
									<Tab name="selected">Specific workspaces</Tab>
								) : (
									<Tab name="single">
										{requiredOrgSlug ? 'Full access' : 'One workspace'}
									</Tab>
								)}
								<Tab name="profile">Agent profile</Tab>
							</TabList>
							{workspaceAccess ? (
								<TabPanel name="all">
									<AllConsentWorkspaces
										included={eligibleWorkspaces}
										excluded={excludedWorkspaces}
									/>
								</TabPanel>
							) : null}
							{workspaceAccess?.allowsSelection ? (
								<TabPanel name="selected">
									{specificWorkspaces ? (
										<SpecificWorkspaces
											orgs={eligibleWorkspaces}
											selected={validSelection}
											onChange={setSelectedWorkspaces}
										/>
									) : null}
									<ConsentWorkspaceDisclosure
										summary={`${excludedWorkspaces.length} workspaces require a dedicated connection`}
										orgs={excludedWorkspaces}
									/>
								</TabPanel>
							) : null}
							<TabPanel name="single">
								{workspaceTab === 'single' &&
									(requiredOrgSlug && orgField.kind !== 'missing' ? (
										<input
											type="hidden"
											name="org"
											value={requiredOrgSlug}
											data-testid="oauth-authorize-org"
										/>
									) : (
										<AuthorizeOrgField
											orgs={info?.orgs ?? []}
											selectedOrgSlug={displayedOrgSlug}
											signedIn={isLoggedIn}
											requiredOrgSlug={requiredOrgSlug}
											onChange={(slug) => {
												setPickedOrgSlug(slug)
												setPickedProfileId('')
											}}
										/>
									))}
							</TabPanel>
							<TabPanel name="profile">
								{profileMode ? (
									<>
										{selectedProfile ? (
											<input
												type="hidden"
												name="org"
												value={selectedProfile.orgSlug}
											/>
										) : null}
										<AuthorizeProfileField
											profiles={profiles}
											profileId={pickedProfileId}
											onChange={setPickedProfileId}
										/>
									</>
								) : null}
							</TabPanel>
						</Tabs>
					) : (
						<AuthorizeOrgField
							orgs={info?.orgs ?? []}
							selectedOrgSlug={displayedOrgSlug}
							signedIn={isLoggedIn}
							requiredOrgSlug={requiredOrgSlug}
							onChange={(slug) => {
								setPickedOrgSlug(slug)
								setPickedProfileId('')
							}}
						/>
					)}
					<Honeypot />
					{!isLoggedIn && isSessionReady ? (
						<>
							{!sessionEmail ? (
								<p
									{...css(descriptionCss)}
									data-testid="oauth-authorize-signup"
								>
									New to Kody?{' '}
									<SiteLink
										href={buildAuthLink('/signup', readOAuthResumeTarget())}
									>
										Create an account
									</SiteLink>
									, then you'll come right back here to finish connecting.
								</p>
							) : null}
							<Field label="Email">
								<Input
									type="email"
									name="email"
									required
									autoComplete="email"
									placeholder="you@example.com"
									disabled={actionsDisabled}
								/>
							</Field>
							<div {...css(fieldCss)}>
								<label
									htmlFor="oauth-authorize-password"
									{...css(fieldLabelCss)}
								>
									Password
								</label>
								<PasswordRevealInput
									id="oauth-authorize-password"
									name="password"
									required
									autoComplete="current-password"
									placeholder="Enter your password"
									disabled={actionsDisabled}
								/>
							</div>
						</>
					) : null}
					{!isLoggedIn && isSessionReady ? (
						<>
							{authProviders.providers.length ? (
								<>
									<div role="separator" aria-label="or continue with">
										or continue with
									</div>
									<div
										{...css({
											'--display': 'flex',
											'--gap': spacing.sm,
											'--justify-content': 'center',
										})}
									>
										{authProviders.providers.map((provider) => (
											<Button
												key={provider.id}
												type="button"
												disabled={actionsDisabled}
												aria-label={`Continue with ${provider.label}`}
												data-testid={`social-sign-in-${provider.id}`}
												variant="secondary"
												size="md"
												onClick={() => void signIn(provider.id)}
											>
												<ProviderIcon providerId={provider.id} size="1.4rem" />
											</Button>
										))}
									</div>
								</>
							) : null}
							<Button
								type="button"
								disabled={actionsDisabled}
								data-testid="oauth-authorize-passkey"
								variant="secondary"
								size="md"
								onClick={() => void signIn()}
							>
								Sign in with a passkey
							</Button>
							{!sessionEmail ? (
								<p {...css(descriptionCss)}>
									<TextLink
										tone="muted"
										href={buildAuthLink('/login', readOAuthResumeTarget())}
									>
										Use the full sign-in page
									</TextLink>
								</p>
							) : null}
						</>
					) : null}
					{!isLoggedIn && turnstileSiteKey ? (
						<div
							ref={renderTurnstile}
							className={turnstileWidgetClassName}
						></div>
					) : null}
					<div
						{...css({
							'--display': 'flex',
							'--gap': spacing.sm,
							'--flex-wrap': 'wrap',
						})}
					>
						<Button
							type="submit"
							data-testid="oauth-authorize-approve"
							disabled={actionsDisabled}
							aria-label={approveAriaLabel}
							variant="primary"
							size="md"
						>
							{authorizeLabel}
						</Button>
						<Button
							type="button"
							disabled={denyDisabled}
							aria-label={oauthAuthorizeApproveAriaLabel({
								hydrated,
								label: 'Deny',
							})}
							onClick={() => submitDecision('deny')}
							variant="secondary"
							size="md"
						>
							Deny
						</Button>
					</div>
				</form>
			) : null}
			<OAuthAuthorizeDisconnectFooter clientLabel={clientLabel} />
		</section>
	)
}

const pageProps = css(stackedPageCss, {
	'--max-width': '36rem',
	'--width': '100%',
	'--margin': '0 auto',
})

const [codeClass] = css.compose({
	'--font-family': 'var(--font_mono)',
	'--font-size': 'var(--size_sm)',
	'--overflow-wrap': 'anywhere',
})()
const commandCss = {
	'--margin': 0,
	'--padding': spacing.sm,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--color': colors.text,
	'--font-family': typography.fontFamilyMono,
	'--font-size': typography.fontSize.sm,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
}
const [failureValueClass] = css.compose({
	'--margin': 0,
	'--min-width': '0',
	'--color': 'var(--color_text)',
	'--overflow-wrap': 'anywhere',
})()
const failureDetailsCss = {
	'--margin': 0,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
	'--gap': spacing.md,
}
const retryLinkCss = {
	'--text-decoration': 'none',
	'--hover_text-decoration': 'none',
}

const mutationResources = [
	'loadAccountPage',
	'loadConnectionsPage',
	'loadOnboarding',
] as const
