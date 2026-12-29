/** @jsxImportSource @emotion/react */
import { restoreActor } from 'xstate/persist'
import { useSelector, useActor } from '@xstate/react'
import {
	connectOauthStepContext,
	connectOauthStepState,
	connectOauthOperationState,
} from '#client/routes/connect-oauth-state.ts'
import { uiState, sendUiEvent } from '#client/ui-actor.ts'
import {
	toConnectOauthUi,
	projectConnectOauthUi,
	type OauthState,
	type ConnectOauthUiState,
} from './connect-oauth-ui-state.ts'
import { useRouter } from '@tanstack/react-router'
import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'
import { createOAuthCallbackNavigationScope } from '../oauth-callback-navigation.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useQueryClient } from '@tanstack/react-query'
import { settleCredentialConnectionResources } from '../connection-resource-settlement.ts'
import { PendingPlatformSignIns } from './pending-platform-sign-ins.tsx'
import {
	forgetSubmission,
	previousGrantNotice,
	type SubmissionScope,
} from '../platform-submissions.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useState, useRef, useCallback, useMemo, type FormEvent } from 'react'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import type {
	ConnectOauthExistingConnection,
	ConnectOauthLoaderData,
} from '#universal/loader-data.ts'
import {
	formatScopeGrantNotice,
	resolveOauthScopeMenu,
	uniqueOauthScopes,
} from '#universal/oauth-scopes.ts'
import {
	buildConnectOauthHref,
	isConnectOauthCallbackUrl,
	readConnectOauthCallback,
} from '#universal/oauth-connect.ts'
import { useHydrated } from '../components/use-hydrated.ts'
import { readOrgSlugFromUrl } from '#universal/org-binding/url.ts'
import { useShellData } from '../routes/__root.tsx'
import { orgSectionRestPath } from '#universal/org-section-hrefs.ts'
import { organizationsWithSignupFallback } from '#universal/org-pages.ts'
import { ProviderMark } from '../components/provider-icons.tsx'
import {
	ConnectOauthOrgPicker,
	ConnectOauthOrgTarget,
	connectOauthTargetOrg,
	shouldPickConnectOauthOrg,
} from './connect-oauth-org.tsx'
import {
	pageDescriptionCss,
	pageTitleCss,
} from '#universal/styles/style-primitives.ts'
import {
	renderAdvancedDetails,
	renderRedirectUriCard,
	renderSuccessAdvancedDetails,
} from './connect-oauth-detail.tsx'
import { createConnectOauthDeviceStep } from './connect-oauth-device-step.tsx'
import {
	ConnectOauthCredentialsForm,
	renderConnectStep as ConnectStep,
	renderSuccessCard as SuccessCard,
} from './connect-oauth-forms.tsx'
import {
	connectOauthHeaderDescription,
	connectOauthHeaderTitle,
	renderCallbackPending,
	renderChooser,
	renderIncompleteConfig,
	renderStatusCallout,
	renderPinnedConnectNotice,
	renderPinnedConnectError,
	PinnedConnectionActions,
	renderLiveAppReplaceWarning,
	type LiveReplaceState,
	newConnectionNameError,
	suggestNewConnectionName,
	storedClientSecretApplies,
	wouldReplaceDifferentApp,
	wouldReplaceLiveApp,
} from './connect-oauth-sections.tsx'
import {
	type ConnectOauthChooserOption,
	type ConnectOauthStatusTone,
	type ConnectOauthStep,
	persistConnectOauthOrgSlug,
	persistConnectOauthReplaceLive,
	readConnectOauthOrgSlug,
	useConnectOauthOperations,
	connectOauthCallbackHref,
	connectOauthErrorStatus,
	connectOauthDataWithChooserOrg,
	withConnectOauthChooserOrg,
	buildConnectOauthAuthorizeUrl,
	connectOauthHeaderCss,
	connectOauthEyebrowCss,
	connectOauthPageCss,
	getConnectOauthRedirectUri,
	getConnectOauthStateKey,
	persistConnectOauthConfig,
	readConnectOauthQueryConfig,
	readStoredConnectOauthConfig,
	validateConnectOauthState,
} from './connect-oauth-shared.ts'
import {
	type ConnectOauthConfig,
	type ConnectOauthNextSteps,
	type StoredIntegrationConfig,
	connectOauthDisplayName,
	formatConnectOauthCaughtError,
	formatMissingSetupFields,
	mergeConnectOauthConfig,
	parseConnectOauthNextSteps,
	summarizeStoredSetupState,
	toStoredIntegrationConfig,
} from '#client/routes/connect-oauth-config.ts'
function initialOauthState(
	routeData: ConnectOauthLoaderData,
	href: string,
): OauthState {
	let statusMessage = 'Loading provider configuration…'
	let statusTone: ConnectOauthStatusTone = 'info'
	let currentStep: ConnectOauthStep = 'setup'
	let config: ConnectOauthConfig | null = null
	let existingIntegrationConfig: StoredIntegrationConfig | null = null
	let accessTokenSaved = false
	let refreshTokenSaved = false
	let hasConfigError = false
	/** The connection currently stored under the target name, when any. */
	let existingConnection: ConnectOauthExistingConnection | null = null
	/** The user explicitly confirmed replacing a different-app connection. */
	let replaceConfirmed = false
	let liveReplace: LiveReplaceState | null = null
	let chooserOptions: Array<ConnectOauthChooserOption> = []
	let chooserFilter = ''
	let requestedProvider: string | null = null
	/**
	 * Scope checkboxes stay on this list while the user unchecks. BYO has no
	 * operator menu, so using live `config.scopes` as the menu would delete
	 * unchecked items (and hide the picker if every box is cleared).
	 */
	let offeredScopeMenu: Array<string> = []
	let nextSteps: ConnectOauthNextSteps | null = null
	let submitting = false
	/**
	 * Normalized pathname+search the current resolution state belongs to.
	 * SPA navigations to a different connect URL (another provider)
	 * reset and re-resolve instead of keeping the previous provider's
	 * config on screen.
	 */
	/** Server-computed redirect URI so SSR renders the card `window` builds. */
	let ssrRedirectUri: string | null = null
	let clientIdInput = ''
	let clientSecretInput = ''
	let hasStoredClientId = false
	let hasStoredClientSecret = false
	let revealStoredClientSecretField = false

	const applySetupState = (nextConfig: ConnectOauthConfig) => {
		clientIdInput = nextConfig.clientId
		clientSecretInput = ''
		hasStoredClientId = Boolean(nextConfig.clientId.trim())
		hasStoredClientSecret =
			nextConfig.hasClientSecret === true || hasStoredClientSecret
		revealStoredClientSecretField = false
		const setupStatus = summarizeStoredSetupState({
			flow: nextConfig.flow,
			clientId: nextConfig.clientId,
			hasStoredClientSecret,
			platform: Boolean(nextConfig.platformAppSlug),
		})
		offeredScopeMenu = resolveOauthScopeMenu({
			allowedScopes: nextConfig.platformAllowedScopes,
			selectedScopes: nextConfig.scopes,
		})
		if (setupStatus.isReady) {
			statusMessage = 'Ready to connect.'
			statusTone = 'info'
			currentStep = 'connect'
			return
		}
		const missingDetails = formatMissingSetupFields(setupStatus.missingFields)
		statusMessage = existingIntegrationConfig
			? `Loaded your existing integration config. ${missingDetails}`
			: missingDetails
		statusTone = 'info'
		currentStep = 'setup'
	}

	const apply = () => {
		const url = new URL(href, 'https://kody.local')
		ssrRedirectUri = routeData.redirectUri ?? null
		existingConnection = routeData.existingConnection ?? null
		chooserOptions = routeData.chooser?.options ?? []
		if (isConnectOauthCallbackUrl(url)) return
		if (routeData.pinnedConnectError || routeData.chooser?.pinnedOnly) return
		const pinnedProvider = routeData.pinnedConnect ? routeData.provider : null
		requestedProvider =
			pinnedProvider ||
			url.searchParams.get('provider')?.trim() ||
			routeData.provider
		if (!requestedProvider) {
			statusMessage = 'Choose a service to connect.'
			statusTone = 'info'
			return
		}
		const parsed = readConnectOauthQueryConfig(url, pinnedProvider)
		if (!parsed.ok) {
			hasConfigError = true
			statusMessage = parsed.error
			statusTone = 'error'
			return
		}
		const storedIntegration =
			routeData.provider === parsed.value.providerKey && routeData.integration
				? toStoredIntegrationConfig(routeData.integration)
				: null
		existingIntegrationConfig = storedIntegration
		const nextConfig = mergeConnectOauthConfig({
			queryConfig: parsed.value,
			storedIntegration,
		})
		if (!nextConfig) {
			hasConfigError = true
			statusMessage = 'Missing required OAuth configuration parameters.'
			statusTone = 'error'
			return
		}
		config = nextConfig
		hasStoredClientSecret = routeData.hasStoredClientSecret === true
		applySetupState(nextConfig)
		if (routeData.pinnedConnect) currentStep = 'connect'
	}

	apply()
	return {
		statusMessage,
		statusTone,
		currentStep,
		config,
		existingIntegrationConfig,
		accessTokenSaved,
		refreshTokenSaved,
		hasConfigError,
		existingConnection,
		replaceConfirmed,
		liveReplace,
		chooserOptions,
		chooserFilter,
		requestedProvider,
		offeredScopeMenu,
		nextSteps,
		submitting,
		ssrRedirectUri,
		clientIdInput,
		clientSecretInput,
		hasStoredClientId,
		hasStoredClientSecret,
		revealStoredClientSecretField,
	}
}
export function ConnectOauthRoute({
	initialData,
	currentHref,
	flowKey,
}: {
	initialData: ConnectOauthLoaderData
	currentHref: string
	flowKey: string
}) {
	const {
		readIntegration,
		readChooser,
		saveApp,
		exchangeCode,
		saveConnection,
	} = useConnectOauthOperations()
	const router = useRouter()
	const [navigationScope] = useState(() =>
		createOAuthCallbackNavigationScope({
			href: currentHref,
			state: router.latestLocation.state,
		}),
	)
	const [flowOrg] = useState(() =>
		readConnectOauthOrgSlug(new URL(currentHref, 'https://kody.local')),
	)
	const [reconnecting, setReconnecting] = useState(false)
	const [disconnectedCredentialId, setDisconnectedCredentialId] = useState<
		string | null
	>(null)
	const existingPinned = initialData.pinnedConnect?.existing
	const hasExistingPinned =
		existingPinned != null &&
		existingPinned.credentialId !== disconnectedCredentialId
	const { session } = useShellData()
	const organizations = session
		? organizationsWithSignupFallback({
				organizations: session.organizations ?? [],
				username: session.username,
			})
		: []
	const destinationOrg =
		organizations.find((org) => org.slug === flowOrg)?.slug ??
		organizations.find((org) => org.personal)?.slug ??
		organizations[0]?.slug
	const hydrated = useHydrated()
	const pickOrg = shouldPickConnectOauthOrg({
		organizations,
		flowOrg,
		href: currentHref,
	})
	const viewer = {
		displayName: session?.username ?? '',
		avatarUrl: session?.avatarUrl ?? null,
	}
	const { actorKey } = useMatchedPageScope()
	const saveOrg = flowOrg ?? destinationOrg ?? null
	const invalidatePages = useConnectionSettlement(actorKey, saveOrg)
	const [initialFlow] = useState(() =>
		toConnectOauthUi(
			initialOauthState(
				connectOauthDataWithChooserOrg(initialData, flowOrg),
				currentHref,
			),
		),
	)
	const [operationSnapshot, , operationActor] = useActor(
		connectOauthOperationState,
	)
	const [flowSnapshot, , flowActor] = useActor(
		useState(() =>
			restoreActor(
				connectOauthStepState,
				connectOauthStepState.getPersistedSnapshot(
					(() => {
						const initialView = initialFlow
						return connectOauthStepState.resolveState({
							value: initialView.status,
							context: connectOauthStepContext(initialView),
						})
					})(),
				),
			),
		)[0],
	)
	const screen = uiState<ConnectOauthUiState>(flowSnapshot)
	const flow =
		screen.status === 'success'
			? screen
			: { ...screen, request: operationSnapshot.value }
	const transitionFlow = useCallback(
		(event: Parameters<typeof flowActor.send>[0]) =>
			sendUiEvent(flowActor, event),
		[flowActor],
	)
	const getFlow = useCallback(() => {
		const screen = uiState<ConnectOauthUiState>(flowActor.getSnapshot())
		return screen.status === 'success'
			? screen
			: { ...screen, request: operationActor.getSnapshot().value }
	}, [flowActor, operationActor])
	const state = projectConnectOauthUi(flow)
	const isSubmitting = useCallback(() => {
		const current = getFlow()
		return current.status !== 'success' && current.request === 'submitting'
	}, [getFlow])
	const setState = useCallback(
		(update: (previous: OauthState) => OauthState) => {
			const previous = projectConnectOauthUi(getFlow())
			const next = update(previous)
			const submitting = next.currentStep !== 'success' && next.submitting
			const event =
				operationActor.getSnapshot().matches('submitting') === submitting
					? null
					: {
							type: submitting ? ('SUBMIT' as const) : ('SETTLED' as const),
							data: {},
						}
			if (event && !operationActor.getSnapshot().can(event)) return
			const moved = transitionFlow(
				(() => {
					const view = toConnectOauthUi(next)
					if (flowActor.getSnapshot().value === view.status)
						return { type: 'EDIT', data: connectOauthStepContext(view).data }
					switch (view.status) {
						case 'setup':
							return {
								type: 'SETUP',
								data: connectOauthStepContext(view).data,
							}
						case 'connect':
							return {
								type: 'CONNECT',
								data: connectOauthStepContext(view).data,
							}
						case 'device':
							return {
								type: 'DEVICE',
								data: connectOauthStepContext(view).data,
							}
						case 'callback':
							return {
								type: 'CALLBACK',
								data: connectOauthStepContext(view).data,
							}
						case 'success':
							return {
								type: 'CREDENTIALS_SAVED',
								data: connectOauthStepContext(view).data,
							}
					}
				})() as Parameters<typeof flowActor.send>[0],
			)
			if (moved && event) operationActor.send(event)
		},
		[getFlow, flowActor, operationActor, transitionFlow],
	)
	const {
		statusMessage,
		statusTone,
		currentStep,
		config,
		existingIntegrationConfig,
		accessTokenSaved,
		refreshTokenSaved,
		hasConfigError,
		existingConnection,
		replaceConfirmed,
		liveReplace,
		chooserOptions,
		chooserFilter,
		requestedProvider,
		offeredScopeMenu,
		nextSteps,
		submitting,
		ssrRedirectUri,
		clientIdInput,
		clientSecretInput,
		hasStoredClientId,
		hasStoredClientSecret,
		revealStoredClientSecretField,
	} = state
	const pinnedAppSlug = config?.pinnedAppSlug ?? null
	// The provider callback restores the org and `mode=personal` from
	// sessionStorage, which SSR cannot read; wait for the restored config.
	const orgKnown =
		(hydrated && config !== null) ||
		!isConnectOauthCallbackUrl(new URL(currentHref, 'https://kody.local'))
	const targetOrg = connectOauthTargetOrg({ organizations, flowOrg })
	const pinnedFlow = Boolean(
		initialData.pinnedConnect ||
		pinnedAppSlug ||
		initialData.chooser?.pinnedOnly,
	)
	const orgTarget =
		targetOrg && !pickOrg && orgKnown ? (
			<ConnectOauthOrgTarget
				org={targetOrg}
				viewer={viewer}
				pinned={pinnedFlow}
			/>
		) : null
	const mounted = useRef(false),
		callbackStarted = useRef(false)
	const isFlowActive = useCallback(
		() => mounted.current && navigationScope.isActive(),
		[navigationScope],
	)
	const savedAttempt = useRef<(SubmissionScope & { attemptId: string }) | null>(
		null,
	)
	useExternalInstanceSync(() => {
		const attempt = savedAttempt.current
		if (currentStep !== 'success' || !attempt || !isFlowActive()) return
		forgetSubmission(attempt, attempt.attemptId)
		savedAttempt.current = null
	}, [currentStep, isFlowActive])
	const update = useCallback(
		(next: Partial<OauthState>) => {
			setState((previous) => ({ ...previous, ...next }))
		},
		[setState],
	)
	function setStatus(
		statusMessage: string,
		statusTone: ConnectOauthStatusTone = 'info',
	) {
		update({ statusMessage, statusTone })
	}
	const stateRef = useRef(state)
	useExternalInstanceSync(() => {
		stateRef.current = state
	}, [state])
	const [, setDeviceTick] = useState(0)
	const deviceStep = useMemo(
		() =>
			createConnectOauthDeviceStep({
				getConfig: () => stateRef.current.config,
				getSubmitting: isSubmitting,
				setSubmitting: (value) => {
					setState((previous) => ({ ...previous, submitting: value }))
				},
				setStatus: (message, tone = 'info') => {
					setState((previous) => ({
						...previous,
						statusMessage: message,
						statusTone: tone,
					}))
				},
				setStep: (step) => {
					setState((previous) => ({ ...previous, currentStep: step }))
				},
				onSuccess: (result) => {
					setState((previous) => ({
						...previous,
						currentStep: 'success',
						accessTokenSaved: result.accessTokenSaved,
						refreshTokenSaved: result.refreshTokenSaved,
						nextSteps: result.nextSteps,
					}))
					invalidatePages()
				},
				update: () => {
					setDeviceTick((tick) => tick + 1)
				},
			}),
		[invalidatePages, isSubmitting, setState],
	)
	useSelector(deviceStep.actor, (snapshot) => snapshot)
	useResourceLifetime(() => () => deviceStep.dispose(), [deviceStep])
	useResourceLifetime(() => {
		mounted.current = true
		const unsubscribe = router.subscribe('onBeforeNavigate', ({ toLocation }) =>
			navigationScope.navigate(toLocation),
		)
		return () => {
			mounted.current = false
			unsubscribe()
		}
	}, [router, navigationScope])
	async function handleSetupSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		await submitSetup({})
	}
	/**
	 * `replace` and `newName` are the two explicit answers to the live-app
	 * warning; without either, a save that would rewrite the app behind a
	 * live connection stops and asks first.
	 */
	function storedSecretApplies(current: ConnectOauthConfig, clientId: string) {
		return storedClientSecretApplies({
			hasStoredClientSecret,
			storedClientId: current.clientId,
			nextClientId: clientId,
		})
	}
	async function submitSetup(choice: { replace?: boolean; newName?: string }) {
		if (!config || config.pinnedAppSlug || isSubmitting()) return

		update({ submitting: true })
		try {
			const clientId = clientIdInput.trim(),
				clientSecret = clientSecretInput.trim()
			if (!clientId) {
				setStatus('Client ID is required.', 'error')
				return
			}
			const keepsStoredSecret = storedSecretApplies(config, clientId)
			if (
				config.flow === 'confidential' &&
				(!keepsStoredSecret || revealStoredClientSecretField) &&
				!clientSecret
			) {
				setStatus(
					keepsStoredSecret || !hasStoredClientSecret
						? 'Client secret is required for confidential flow.'
						: 'Enter the client secret for the new client ID.',
					'error',
				)
				return
			}
			const sameNameConfig = {
				...config,
				clientId,
				hasClientSecret:
					keepsStoredSecret ||
					(config.flow === 'confidential' && Boolean(clientSecret)),
			}
			if (
				!choice.replace &&
				!choice.newName &&
				wouldReplaceLiveApp({ next: sameNameConfig, existingConnection })
			) {
				update({
					liveReplace: {
						mode: 'choose',
						newName: suggestNewConnectionName(config.providerKey),
						nameError: null,
					},
				})
				return
			}
			if (choice.newName && config.flow === 'confidential' && !clientSecret) {
				setStatus('Enter the client secret for the new app.', 'error')
				return
			}
			const nextConfig = choice.newName
				? {
						...sameNameConfig,
						provider: choice.newName,
						providerKey: choice.newName,
						hasClientSecret: config.flow === 'confidential',
					}
				: sameNameConfig
			persistConnectOauthOrgSlug(flowOrg)
			persistConnectOauthReplaceLive(choice.replace ? config.providerKey : null)
			const result = await saveApp(
				nextConfig,
				clientSecret || undefined,
				flowOrg,
				{
					replaceLiveConnection: choice.replace === true,
					newConnection: Boolean(choice.newName),
				},
			)
			if (!result || !isFlowActive()) return
			if (!result.ok) {
				setStatus(result.error, 'error')
				return
			}
			const saved = {
				...nextConfig,
				clientId: result.clientId,
				appSlug: result.appSlug,
				extraAuthorizeParams: result.extraAuthorizeParams,
			}
			persistConnectOauthConfig(saved)
			update({
				config: saved,
				liveReplace: null,
				...(choice.newName ? { existingConnection: null } : {}),
				hasStoredClientId: true,
				hasStoredClientSecret: saved.hasClientSecret,
				revealStoredClientSecretField: false,
				clientSecretInput: '',
				statusMessage: 'Saved OAuth client configuration.',
				statusTone: 'info',
				currentStep: 'connect',
			})
			invalidatePages()
		} catch (error) {
			if (isFlowActive())
				setStatus(
					formatConnectOauthCaughtError(
						error,
						'Network error. Please try again.',
					),
					'error',
				)
		} finally {
			if (isFlowActive()) update({ submitting: false })
		}
	}
	function toggleRequestedScope(scope: string) {
		if (!config) return
		const menu = resolveOauthScopeMenu({
			allowedScopes: config.platformAllowedScopes.length
				? config.platformAllowedScopes
				: offeredScopeMenu,
			selectedScopes: config.scopes,
		})
		if (!menu.includes(scope)) return
		const selected = new Set(config.scopes)
		if (selected.has(scope)) selected.delete(scope)
		else selected.add(scope)
		const nextConfig = {
			...config,
			scopes: uniqueOauthScopes(menu.filter((entry) => selected.has(entry))),
		}
		persistConnectOauthConfig(nextConfig)
		update({ config: nextConfig })
	}
	async function handleConnect() {
		if (!config || isSubmitting()) return
		if (config.flow === 'device') {
			await deviceStep.handleDeviceConnect()
			return
		}

		update({ submitting: true })
		try {
			persistConnectOauthOrgSlug(flowOrg)
			const href = await buildConnectOauthAuthorizeUrl({
				config,
				hasConfigError,
				redirectUri: getConnectOauthRedirectUri(ssrRedirectUri),
			})
			if (isFlowActive()) window.location.assign(href)
		} catch (error) {
			if (isFlowActive())
				setStatus(
					formatConnectOauthCaughtError(error, 'Unable to start OAuth.'),
					'error',
				)
		} finally {
			if (isFlowActive()) update({ submitting: false })
		}
	}
	useResourceLifetime(() => {
		if (callbackStarted.current) return () => {}
		const callback = readConnectOauthCallback(
			new URL(currentHref, 'https://kody.local').searchParams,
		)
		if (callback.kind === 'none') {
			persistConnectOauthOrgSlug(
				readOrgSlugFromUrl(new URL(currentHref, window.location.origin)),
			)
			return () => {}
		}
		callbackStarted.current = true
		async function complete() {
			try {
				const cleanHref = connectOauthCallbackHref(ssrRedirectUri, flowOrg)
				navigationScope.replace(cleanHref, flowKey)
				await router.navigate({
					href: cleanHref,
					replace: true,
					state: { oauthCallbackFlow: { key: flowKey, href: cleanHref } },
				})
				if (!isFlowActive()) return
				let nextConfig = readStoredConnectOauthConfig()
				if (!nextConfig) {
					const parsed = readConnectOauthQueryConfig(
						new URL(currentHref, window.location.origin),
					)
					if (parsed.ok) {
						const payload = await readIntegration({
							data: {
								orgSlug: flowOrg ?? undefined,
								name: parsed.value.providerKey,
								app:
									new URL(currentHref, window.location.origin).searchParams.get(
										'app',
									) ?? undefined,
							},
						})
						if (!payload || !isFlowActive()) return
						nextConfig = mergeConnectOauthConfig({
							queryConfig: parsed.value,
							storedIntegration: payload.integration
								? toStoredIntegrationConfig(payload.integration)
								: null,
						})
					}
				}
				if (!isFlowActive()) return
				if (!nextConfig) {
					const chooser = await readChooser({
						data: { orgSlug: flowOrg ?? undefined },
					})
					if (!chooser || !isFlowActive()) return
					update({
						chooserOptions: withConnectOauthChooserOrg(
							chooser.options,
							flowOrg,
						),
					})
					update({
						hasConfigError: true,
						statusMessage: 'Missing required OAuth configuration parameters.',
						statusTone: 'error',
					})
					return
				}
				update({ config: nextConfig, currentStep: 'callback' })

				if (callback.kind === 'error') {
					update({
						...connectOauthErrorStatus(callback),
						currentStep: 'connect',
					})
					return
				}
				if (callback.kind !== 'success') return
				if (
					!validateConnectOauthState(
						getConnectOauthStateKey(nextConfig.providerKey),
						callback.state,
					)
				) {
					update({
						statusMessage: 'State mismatch. Restart the OAuth flow.',
						statusTone: 'error',
						currentStep: 'connect',
					})
					return
				}
				if (nextConfig.platformAppSlug && !nextConfig.pinnedAppSlug) {
					update({
						statusTone: 'info',
						statusMessage:
							'Saving your connection… If you leave, check Credentials before trying again.',
					})
				}
				const exchange = await exchangeCode(
					nextConfig,
					callback.code,
					getConnectOauthRedirectUri(ssrRedirectUri),
					flowOrg,
					invalidatePages,
					{ actorKey, orgSlug: saveOrg },
				)
				if (!exchange || !isFlowActive()) return
				if (!exchange.ok) {
					update({
						statusMessage: exchange.error,
						statusTone: 'error',
						currentStep:
							!nextConfig.pinnedAppSlug &&
							(exchange.error.includes('client ID') ||
								exchange.error.includes('client secret'))
								? 'setup'
								: 'connect',
					})
					return
				}
				const payload =
					'saved' in exchange
						? exchange.saved
						: await saveConnection({
								config: nextConfig,
								callbackUrl: window.location.href,
								tokenPayload: exchange.data,
								orgSlug: flowOrg,
								onSaveSettled: invalidatePages,
							})
				if (!payload || !isFlowActive()) return
				if (!payload.ok) {
					update({
						statusMessage: payload.error,
						statusTone: 'error',
						currentStep: 'connect',
					})
					return
				}
				persistConnectOauthOrgSlug(null)

				if ('saved' in exchange && exchange.attemptId) {
					savedAttempt.current = {
						actorKey,
						orgSlug: saveOrg,
						attemptId: exchange.attemptId,
					}
				}
				update({
					accessTokenSaved: payload.accessTokenSaved === true,
					refreshTokenSaved: payload.refreshTokenSaved === true,
					nextSteps: parseConnectOauthNextSteps(payload.nextSteps),
					statusMessage: payload.reviewPreviousGrant
						? previousGrantNotice
						: [
								'OAuth tokens saved.',
								formatScopeGrantNotice(payload.scopeGrant),
							]
								.filter(Boolean)
								.join(' '),
					statusTone: payload.reviewPreviousGrant ? 'warn' : 'info',
					currentStep: 'success',
				})
			} catch (error) {
				if (isFlowActive())
					update({
						statusMessage: formatConnectOauthCaughtError(
							error,
							'Network error. Please try again.',
						),
						statusTone: 'error',
						currentStep: 'connect',
					})
			}
		}
		void complete()
		return () => {}
	}, [
		actorKey,
		saveOrg,
		readIntegration,
		update,
		readChooser,
		exchangeCode,
		saveConnection,
		currentHref,
		invalidatePages,
		ssrRedirectUri,
		flowOrg,
		flowKey,
		router,
		navigationScope,
		isFlowActive,
	])
	const headerInput = {
		config,
		requestedProvider,
		hasConfigError,
		statusTone,
		statusMessage,
		currentStep,
		href: currentHref,
	}
	const description = connectOauthHeaderDescription(headerInput)
	const title = connectOauthHeaderTitle(headerInput)
	if (pickOrg) {
		return (
			<section css={connectOauthPageCss}>
				<header css={connectOauthHeaderCss}>
					<span css={connectOauthEyebrowCss}>Connect an account</span>
					<h1 css={pageTitleCss}>{title}</h1>
					{description ? <p css={pageDescriptionCss}>{description}</p> : null}
				</header>
				<ConnectOauthOrgPicker
					organizations={organizations}
					viewer={viewer}
					href={currentHref}
				/>
			</section>
		)
	}
	if (!config) {
		return (
			<section css={connectOauthPageCss}>
				<header css={connectOauthHeaderCss}>
					<span css={connectOauthEyebrowCss}>Connect an account</span>
					<h1 css={pageTitleCss}>{title}</h1>
					{description ? <p css={pageDescriptionCss}>{description}</p> : null}
				</header>
				{orgTarget}
				{initialData.pinnedConnectError ? (
					renderPinnedConnectError(initialData.pinnedConnectError)
				) : (
					<>
						{renderStatusCallout({
							statusTone,
							statusMessage,
							currentStep,
							provider: requestedProvider,
							orgSlug: flowOrg ?? destinationOrg,
							includePrompt: !(requestedProvider && hasConfigError),
						})}
						{requestedProvider && hasConfigError
							? renderIncompleteConfig(
									requestedProvider,
									flowOrg ?? destinationOrg,
								)
							: isConnectOauthCallbackUrl(
										new URL(currentHref, 'https://kody.local'),
								  ) && statusTone !== 'error'
								? renderCallbackPending()
								: renderChooser({
										chooserOptions,
										chooserFilter,
										pinnedOnly: initialData.chooser?.pinnedOnly,
										onFilterChange: (value) => {
											update({ chooserFilter: value })
										},
									})}
					</>
				)}
			</section>
		)
	}
	const currentConfig = config
	const memberConnectionName =
		initialData.pinnedConnect?.connectionName ??
		currentConfig.memberConnectionName
	return (
		<section css={connectOauthPageCss}>
			<header css={connectOauthHeaderCss}>
				<ProviderMark
					providerKey={currentConfig.providerKey}
					label={connectOauthDisplayName(currentConfig)}
					logoPath={currentConfig.platformLogoPath ?? currentConfig.logoPath}
					autoLogoPath={currentConfig.autoLogoPath}
					catalogLogoPath={currentConfig.catalogLogoPath}
					host={currentConfig.authorizeHost}
				/>
				<span css={connectOauthEyebrowCss}>Connect an account</span>
				<h1 css={pageTitleCss}>{title}</h1>
				{description ? <p css={pageDescriptionCss}>{description}</p> : null}
			</header>
			{orgTarget}
			{currentConfig.pinnedAppSlug && (initialData.pinnedConnect || flowOrg)
				? renderPinnedConnectNotice({
						pinnedConnect: initialData.pinnedConnect ?? {
							orgSlug: flowOrg ?? '',
							appSlug: currentConfig.pinnedAppSlug,
							appLabel: null,
							connectionName: memberConnectionName,
						},
					})
				: null}
			{renderStatusCallout({
				statusTone,
				statusMessage,
				currentStep,
				provider: currentConfig.provider,
				connectionName: currentConfig.providerKey,
				orgSlug: flowOrg ?? destinationOrg,
			})}
			{currentStep === 'connect' &&
			initialData.pinnedConnect &&
			hasExistingPinned &&
			!reconnecting ? (
				<PinnedConnectionActions
					pinnedConnect={initialData.pinnedConnect}
					onReconnect={() => setReconnecting(true)}
					onDisconnect={() => {
						setDisconnectedCredentialId(existingPinned.credentialId)
						invalidatePages()
					}}
				/>
			) : null}
			{currentStep === 'setup' && !pinnedFlow
				? renderRedirectUriCard({
						config: currentConfig,
						redirectUri: getConnectOauthRedirectUri(ssrRedirectUri),
					})
				: null}
			{currentStep === 'setup' && !pinnedFlow ? (
				<ConnectOauthCredentialsForm
					config={currentConfig}
					existingIntegrationConfig={existingIntegrationConfig}
					hasStoredClientId={hasStoredClientId}
					hasStoredClientSecret={
						currentConfig
							? storedSecretApplies(currentConfig, clientIdInput)
							: false
					}
					revealStoredClientSecretField={revealStoredClientSecretField}
					clientIdInput={clientIdInput}
					clientSecretInput={clientSecretInput}
					submitting={submitting}
					onClientIdInput={(value) => {
						update({ clientIdInput: value, liveReplace: null })
					}}
					onClientSecretInput={(value) => {
						update({ clientSecretInput: value })
					}}
					onRevealStoredClientSecret={() => {
						update({ revealStoredClientSecretField: true })
					}}
					onSubmit={(event) => {
						void handleSetupSubmit(event)
					}}
				/>
			) : null}
			{currentStep === 'setup' &&
			!pinnedFlow &&
			liveReplace &&
			existingConnection
				? renderLiveAppReplaceWarning({
						connectionName: currentConfig.providerKey,
						existingConnection,
						state: liveReplace,
						submitting,
						onReplace: () => {
							void submitSetup({ replace: true })
						},
						onChooseNewName: () => {
							update({
								liveReplace: { ...liveReplace, mode: 'new-name' },
								...(currentConfig?.flow === 'confidential'
									? { revealStoredClientSecretField: true }
									: {}),
							})
						},
						onNewNameInput: (value) => {
							update({
								liveReplace: {
									...liveReplace,
									newName: value,
									nameError: null,
								},
							})
						},
						onSaveAsNew: (event) => {
							event.preventDefault()
							const nameError = newConnectionNameError(
								liveReplace.newName,
								currentConfig.providerKey,
							)
							if (nameError) {
								update({ liveReplace: { ...liveReplace, nameError } })
								return
							}
							void submitSetup({
								newName: normalizeProviderKey(liveReplace.newName),
							})
						},
						onCancel: () => {
							update({ liveReplace: null })
						},
					})
				: null}
			{currentStep === 'connect' &&
			currentConfig.platformAppSlug &&
			!pinnedFlow ? (
				<PendingPlatformSignIns
					actorKey={actorKey}
					orgSlug={saveOrg}
					name={currentConfig.provider}
					platformAppSlug={currentConfig.platformAppSlug}
				/>
			) : null}
			{currentStep === 'connect' && (!hasExistingPinned || reconnecting) ? (
				<ConnectStep
					{...{
						config: currentConfig,
						connectLabel: reconnecting
							? `Reconnect with ${connectOauthDisplayName(currentConfig)}`
							: undefined,
						existingConnection,
						replaceConfirmed,
						submitting,
						offeredScopeMenu,
						onConfirmReplace: () => {
							update({ replaceConfirmed: true })
						},
						onConnect: () => {
							void handleConnect()
						},
						onToggleScope: toggleRequestedScope,
						orgSlug: flowOrg ?? destinationOrg,
						memberConnectionName,
						wouldReplace: wouldReplaceDifferentApp({
							config: currentConfig,
							existingConnection,
						}),
						...(!pinnedFlow && !currentConfig.platformAppSlug
							? {
									onEditCredentials: () => {
										update({
											currentStep: 'setup',
											statusMessage: 'Edit the app credentials, then save.',
											statusTone: 'info',
										})
									},
								}
							: {}),
					}}
				/>
			) : null}
			{currentStep === 'device' ? deviceStep.render(currentConfig) : null}
			{currentStep === 'success' ? (
				<SuccessCard
					connectionHref={
						pinnedAppSlug && flowOrg
							? buildConnectOauthHref({
									name: pinnedAppSlug,
									appSlug: pinnedAppSlug,
									orgSlug: flowOrg,
									mode: 'personal',
								})
							: destinationOrg && config
								? orgSectionRestPath(
										destinationOrg,
										'integrations',
										config.providerKey,
									)
								: '/account'
					}
					{...{
						config: currentConfig,
						nextSteps,
						orgSlug: flowOrg ?? destinationOrg,
					}}
				/>
			) : null}
			{pinnedFlow
				? null
				: currentStep === 'success'
					? renderSuccessAdvancedDetails({
							config: currentConfig,
							accessTokenSaved,
							refreshTokenSaved,
						})
					: renderAdvancedDetails({
							config: currentConfig,
							existingIntegrationConfig,
						})}
		</section>
	)
}

const accountResources = ['loadOnboarding', 'loadAccountPage'] as const

function useConnectionSettlement(
	actorKey: string | null,
	saveOrg: string | null,
) {
	const queryClient = useQueryClient()
	const refreshAccount = usePageInvalidation(accountResources)
	// The original workspace owns the write, even after a navigation or lost
	// response. Only the mounted callback may update its own status and storage.
	return useCallback(() => {
		void settleCredentialConnectionResources(queryClient, actorKey, saveOrg, [
			'loadIntegrationPlatformCatalog',
		])
		void refreshAccount()
	}, [queryClient, actorKey, saveOrg, refreshAccount])
}
