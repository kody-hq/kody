/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { useActorRef } from '@xstate/react'
import { submissionGateState } from '#client/routes/submission-gate-state.ts'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import {
	addAccountAnchorId,
	resolveAddAccountConnectionName,
} from '#client/routes/integration-provider-catalog.ts'
import { rotateOauthAppCredentials } from '#start/server/account-mutations'
import type {
	AccountIntegrationListItem,
	AccountOauthAppListItem,
} from '#universal/loader-data.ts'
import {
	buildConnectOauthHref,
	nextSuggestedConnectionName,
} from '#universal/oauth-connect.ts'
import {
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import type { CSSObject } from '@emotion/react'
import { loadIntegrationUsagePackages } from '#start/server/account-collections'
import { createPageQuery } from '../page-query.ts'
import { noTemporaryChange } from '#universal/temporary-change.ts'
import { TemporaryChangeField } from './temporary-change-field.tsx'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	type IntegrationUsageDraft,
	integrationListId,
} from './account-integrations-shared.ts'
import { AccountManagementMessage } from './account-management-components.tsx'
import { Input } from '../components/input.tsx'
import { Checkbox, Radio } from '../components/choice-controls.tsx'
const addAccountLinkCss: CSSObject = {
	justifySelf: 'start',
	width: 'fit-content',
}

export function AddAccountForm(props: {
	slug: string
	/** Built-in row: also send `platform=` so the built-in lane wins over a same-slug personal app while it is discoverable. */
	platform?: boolean
	existingNames: ReadonlyArray<string>
	open: boolean
	openHref: string
}) {
	const router = useRouter()
	const { orgSlug } = useMatchedPageScope()
	const [nameError, setNameError] = useState<string | null>(null)
	const [editedName, setEditedName] = useState<string | null>(null)
	const [boundSlug, setBoundSlug] = useState(props.slug)

	function connectHref(connectionName: string) {
		return buildConnectOauthHref({
			name: connectionName,
			orgSlug,
			appSlug: props.slug,
			platformSlug: props.platform ? props.slug : undefined,
		})
	}

	if (props.slug !== boundSlug) {
		setBoundSlug(props.slug)
		setEditedName(null)
		setNameError(null)
	}
	const suggested = nextSuggestedConnectionName(props.slug, props.existingNames)
	const name = editedName ?? suggested
	if (!props.open) {
		return (
			<TextLink
				href={props.openHref}
				data-testid="add-account-open"
				resetScroll={false}
				css={addAccountLinkCss}
			>
				Add another account
			</TextLink>
		)
	}
	return (
		<form
			method="post"
			id={addAccountAnchorId}
			data-testid="add-account-form"
			onSubmit={(event) => {
				event.preventDefault()
				const resolved = resolveAddAccountConnectionName({
					name,
					suggested,
					existingNames: props.existingNames,
				})
				if (!resolved.ok) {
					setNameError(resolved.error)
					return
				}
				setNameError(null)
				void router.navigate({ href: connectHref(resolved.name) })
			}}
			css={{
				display: 'grid',
				gap: spacing.sm,
				justifyItems: 'start',
				scrollMarginTop: '5.5rem',
			}}
		>
			<label css={fieldCss}>
				<span css={fieldLabelCss}>Connection name</span>
				<Input
					type="text"
					name="connectionName"
					required
					value={name}
					aria-invalid={nameError ? 'true' : undefined}
					aria-describedby={nameError ? 'add-account-name-error' : undefined}
					{...passwordManagerIgnoreProps}
					onInput={(event) => {
						setEditedName(event.currentTarget.value)
						setNameError(null)
					}}
				/>
				{nameError ? (
					<p
						id="add-account-name-error"
						role="alert"
						data-testid="add-account-name-error"
						css={{
							...descriptionCss,
							color: colors.error,
						}}
					>
						{nameError}
					</p>
				) : null}
			</label>
			<Button type="submit" variant="primary" css={{ display: 'inline-flex' }}>
				Connect
			</Button>
		</form>
	)
}

const usagePackagesQuery = createPageQuery(
	'loadIntegrationUsagePackages',
	loadIntegrationUsagePackages,
)

export function ConnectionUsageForm(props: {
	connection: AccountIntegrationListItem
	draft: IntegrationUsageDraft
	saving: boolean
	onDraftChange: (draft: IntegrationUsageDraft) => void
	onSave: () => void
}) {
	const { connection, draft, saving, onDraftChange, onSave } = props
	const { actorKey, orgSlug } = useMatchedPageScope()
	const packages = useQuery({
		...usagePackagesQuery(actorKey, { orgSlug: orgSlug ?? '' }),
		enabled: draft.usageMode === 'packages',
	})
	const savedPackages = packages.data ?? []
	return (
		<section
			data-testid="integration-usage"
			css={{ display: 'grid', gap: spacing.xs }}
		>
			<p
				css={{
					...fieldLabelCss,
					margin: 0,
				}}
			>
				Usage
			</p>
			<label
				css={{
					display: 'flex',
					gap: spacing.xs,
					alignItems: 'flex-start',
					color: colors.text,
					fontSize: typography.fontSize.sm,
				}}
			>
				<Radio
					name={`usage-mode-${connection.name}`}
					checked={draft.usageMode === 'any'}
					disabled={saving}
					onChange={() =>
						onDraftChange({
							usageMode: 'any',
							allowedPackageIds: [],
							expiration: draft.expiration,
						})
					}
				/>
				<span>Any context (execute and every package)</span>
			</label>
			<label
				css={{
					display: 'flex',
					gap: spacing.xs,
					alignItems: 'flex-start',
					color: colors.text,
					fontSize: typography.fontSize.sm,
				}}
			>
				<Radio
					name={`usage-mode-${connection.name}`}
					checked={draft.usageMode === 'packages'}
					disabled={saving}
					onChange={() =>
						onDraftChange({
							usageMode: 'packages',
							allowedPackageIds: draft.allowedPackageIds,
							expiration: draft.expiration,
						})
					}
				/>
				<span>Specific packages only</span>
			</label>
			{draft.usageMode === 'packages' ? (
				packages.isError ? (
					<p role="alert" css={{ ...descriptionCss, margin: 0 }}>
						Couldn’t load packages.{' '}
						<Button type="button" onClick={() => void packages.refetch()}>
							Retry
						</Button>
					</p>
				) : packages.isPending ? (
					<p role="status" css={{ ...descriptionCss, margin: 0 }}>
						Loading packages…
					</p>
				) : savedPackages.length === 0 ? (
					<p css={{ ...descriptionCss, margin: 0 }}>
						Save a package first, then approve it here. Execute cannot use this
						connection while it is limited to specific packages.
					</p>
				) : (
					<div css={{ display: 'grid', gap: spacing.xs }}>
						{savedPackages.map((savedPackage) => {
							const checked = draft.allowedPackageIds.includes(savedPackage.id)
							return (
								<label
									key={savedPackage.id}
									css={{
										display: 'flex',
										gap: spacing.xs,
										alignItems: 'center',
										fontSize: typography.fontSize.sm,
									}}
								>
									<Checkbox
										checked={checked}
										disabled={saving}
										onChange={() =>
											onDraftChange({
												usageMode: 'packages',
												allowedPackageIds: checked
													? draft.allowedPackageIds.filter(
															(id) => id !== savedPackage.id,
														)
													: [...draft.allowedPackageIds, savedPackage.id],
												expiration: draft.expiration,
											})
										}
									/>
									<span>{savedPackage.kodyId}</span>
								</label>
							)
						})}
					</div>
				)
			) : null}
			<TemporaryChangeField
				draft={draft.expiration ?? noTemporaryChange}
				onChange={(expiration) => onDraftChange({ ...draft, expiration })}
				disabled={saving}
				subject="packages"
			/>
			<Button
				type="button"
				data-testid="save-integration-usage"
				disabled={saving}
				onClick={onSave}
				variant="primary"
				pending={saving}
				pendingLabel="Saving…"
			>
				Save usage
			</Button>
		</section>
	)
}

export function RotateCredentialsForm(props: {
	app: AccountOauthAppListItem
	onRotated: (app: AccountOauthAppListItem) => void
}) {
	const { orgSlug } = useMatchedPageScope()
	const captureSubmitter = useSubmitterScope()
	const invalidate = usePageInvalidation([
		'loadIntegrationsPage',
		'loadConnectionsPage',
	])
	const mutation = useMutation({
		mutationFn: async (input: {
			orgSlug: string | null
			body: Parameters<typeof rotateOauthAppCredentials>[0]['data']['input']
		}) => {
			const result = await rotateOauthAppCredentials({
				data: {
					input: input.body,
					orgSlug: input.orgSlug ?? undefined,
				},
			})
			if (!('app' in result)) throw new Error('Unable to rotate credentials.')
			return result.app
		},
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
		gcTime: 0,
	})
	const [clientId, setClientId] = useState(props.app.clientId)
	const [clientSecret, setClientSecret] = useState('')
	const [confirmed, setConfirmed] = useState(false)
	const runExclusiveActor = useActorRef(submissionGateState)
	const status = mutation.isPending ? 'saving' : 'idle'
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const [boundAppId, setBoundAppId] = useState(integrationListId(props.app))

	function reset(app: AccountOauthAppListItem) {
		setClientId(app.clientId)
		setClientSecret('')
		setConfirmed(false)

		setFeedback(createUiFeedback(null, 'info'))
		setBoundAppId(integrationListId(app))
	}

	async function submit(app: AccountOauthAppListItem) {
		if (!runExclusiveActor.getSnapshot().can({ type: 'SUBMIT' })) return
		runExclusiveActor.send({ type: 'SUBMIT' })
		try {
			return await (async () => {
				if (status === 'saving') return
				const nextClientId = clientId.trim()
				const nextClientSecret = clientSecret.trim()
				if (!confirmed) {
					setFeedback(
						createUiFeedback(
							'Confirm that every connection on this app should use the new credentials.',
							'error',
						),
					)
					return
				}
				if (!nextClientId && !nextClientSecret) {
					setFeedback(
						createUiFeedback(
							'Provide a new client id and/or client secret.',
							'error',
						),
					)
					return
				}
				if (nextClientId === app.clientId && !nextClientSecret) {
					setFeedback(
						createUiFeedback(
							'Enter a new client id or client secret to rotate.',
							'error',
						),
					)
					return
				}

				setFeedback(createUiFeedback(null))
				const isCurrentSubmitter = captureSubmitter()
				try {
					const rotatedApp = await mutation.mutateAsync({
						orgSlug,
						body: {
							appSlug: app.slug,
							...(nextClientId ? { clientId: nextClientId } : {}),
							...(nextClientSecret ? { clientSecret: nextClientSecret } : {}),
							confirm: true,
						},
					})
					if (!isCurrentSubmitter()) return
					reset(rotatedApp)
					setFeedback(
						createUiFeedback(
							'Rotated shared credentials for this integration.',
							'info',
						),
					)
					props.onRotated(rotatedApp)
				} catch (error) {
					if (!isCurrentSubmitter()) return

					setFeedback(
						createUiFeedback(
							error instanceof Error
								? error.message
								: 'Unable to rotate credentials.',
							'error',
						),
					)
				}
			})()
		} finally {
			runExclusiveActor.send({ type: 'SETTLED' })
		}
	}

	if (integrationListId(props.app) !== boundAppId) {
		reset(props.app)
	}
	const app = props.app
	return (
		<>
			{message ? (
				<AccountManagementMessage tone={messageTone}>
					{message}
				</AccountManagementMessage>
			) : null}
			<form
				method="post"
				onSubmit={(event) => {
					event.preventDefault()
					void submit(app)
				}}
				css={{
					display: 'grid',
					gap: spacing.md,
				}}
			>
				<Field label="Client ID (optional to keep current)">
					<Input
						type="text"
						name="oauthAppClientId"
						value={clientId}
						{...passwordManagerIgnoreProps}
						onInput={(event) => {
							setClientId(event.currentTarget.value)
						}}
					/>
				</Field>
				<Field label="New client secret">
					<Input
						type="password"
						name="oauthAppClientSecret"
						value={clientSecret}
						{...passwordManagerIgnoreProps}
						onInput={(event) => {
							setClientSecret(event.currentTarget.value)
						}}
					/>
				</Field>
				<label
					css={{
						display: 'flex',
						alignItems: 'flex-start',
						gap: spacing.sm,
						color: colors.text,
						fontSize: typography.fontSize.sm,
					}}
				>
					<Checkbox
						checked={confirmed}
						onChange={(event) => {
							setConfirmed(event.currentTarget.checked)
						}}
					/>
					<span>
						I understand this updates credentials for
						{app.connections.length === 0
							? ' this integration'
							: app.connections.length === 1
								? ' 1 connection on this integration'
								: ` all ${app.connections.length} connections on this integration`}
						.
					</span>
				</label>
				<div>
					<Button
						type="submit"
						disabled={status === 'saving' || !confirmed}
						variant="danger"
						pending={status === 'saving'}
						pendingLabel="Rotating..."
					>
						Rotate credentials
					</Button>
				</div>
			</form>
		</>
	)
}
