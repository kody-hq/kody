import { css, type TokenamiProperties } from '@tokenami/css'
import { permanentHandleInputProps } from '#client/handle-field.ts'
import { submissionGateState } from '#client/routes/submission-gate-state.ts'
import { sendUiEvent } from '#client/ui-actor.ts'
import { useActorRef } from '@xstate/react'
import { Badge } from '../components/badge.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import {
	getHandleFormatProblem,
	handleFormatHint,
	suggestHandle,
} from '@kody-internal/shared/handle-rules.ts'
import {
	HandleSuggestion,
	useVerifiedHandleSuggestion,
} from '../components/handle-suggestion.tsx'

import { workspaceHomeHref } from '#client/routes/account-rail.ts'
import {
	usePendingInviteActions,
	renderPendingInviteActions,
	type PendingInviteActions,
} from './pending-invite-actions.tsx'
import { useRef, useState, type ReactNode } from 'react'

import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { renderIcon } from '../components/icon.tsx'
import { UserAvatar } from '../components/user-avatar.tsx'
import { routes } from '#universal/routes.ts'
import {
	colors,
	radius,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter, useRouteContext } from '@tanstack/react-router'
import { createOrg, restoreOrganization } from '#start/server/org-organizations'
import { invalidateShellQueries } from '../shell-query.ts'
import { SiteLink } from '../components/site-link.tsx'
import {
	OrgVisibilityFieldset,
	type OrgProfileVisibilityChoice,
} from '../components/org-visibility-fieldset.tsx'
import type { AccountOrganizationsLoaderData } from '#universal/loader-data.ts'
import {
	orgIdentity,
	orgRoleLabel,
	orgOverviewPath,
	orderOrganizations,
	organizationsWithSignupFallback,
} from '#universal/org-pages.ts'
import {
	handlePermanentNote,
	handleUrlPreview,
} from '@kody-internal/shared/handle-permanence.ts'
import {
	AccountManagementShell,
	AccountManagementPanel,
	AccountPageHeader,
	AccountManagementMessage,
	accountActionsCss,
	noticeCardCss,
} from './account-management-components.tsx'
import {
	fieldCss,
	fieldLabelCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import { Input, InputAddon, InputGroup } from '../components/input.tsx'
import {
	organizationHandleFeedback,
	type OrganizationHandleDraft,
} from './organization-handle-draft.ts'
export function OrganizationsPage({
	data,
}: {
	data: AccountOrganizationsLoaderData
}) {
	const { pageLocation } = useMatchedPageScope()
	const inviteActions = usePendingInviteActions()
	const restore = useOrganizationRestore()
	return (
		<AccountManagementShell layout="list" currentHref={pageLocation.href}>
			<AccountPageHeader
				title="Organizations"
				description="Each organization has its own repositories, secrets, and members. Open one to work in it, or switch from your avatar menu. Deleted organizations you owned can be restored here for 30 days."
				currentHref={pageLocation.href}
				actions={
					<Button
						href={routes.accountOrganizationsNew.href()}
						data-testid="account-organizations-create"
						variant="primary"
					>
						{renderIcon('plus', { size: '1.05rem' })}Create organization
					</Button>
				}
			/>
			<AccountManagementPanel
				title="Your organizations"
				ariaLabel="Your organizations"
			>
				{renderOrganizationList(data)}
			</AccountManagementPanel>
			{data.restorableOrganizations.length || restore.error ? (
				<AccountManagementPanel
					title="Recently deleted"
					ariaLabel="Recently deleted organizations"
					description="Organizations you owned that can be restored for 30 days after deletion. Handles stay reserved until the window ends."
				>
					{restore.error ? (
						<AccountManagementMessage tone="error">
							{restore.error.message}
						</AccountManagementMessage>
					) : null}
					<ul className={orgListClass} data-testid="restorable-organizations">
						{data.restorableOrganizations.map((org) =>
							renderOrgRow({
								key: org.slug,
								slug: org.slug,
								displayName: org.displayName,
								// The org avatar route only serves live orgs, so deleted rows
								// keep the initial fallback.
								personal: false,
								viewer: data.viewer,
								detail: (
									<>
										Deleted {formatTimestampDate(org.deletedAt)}
										{org.restoreUntil ? (
											<>
												{' · Restorable until '}
												{formatTimestampDate(org.restoreUntil)}
											</>
										) : null}
									</>
								),
								pills: [{ label: 'Deleted', tone: 'quiet' }],
								testId: 'restorable-organization',
								trailing: (
									<Button
										type="button"
										data-testid="restore-organization"
										aria-label={`Restore @${org.slug}`}
										disabled={restore.isPending}
										variant="primary"
										onClick={() => restore.submit(org.slug)}
									>
										{restore.isPending &&
										restore.variables?.orgSlug === org.slug
											? 'Restoring…'
											: 'Restore'}
									</Button>
								),
							}),
						)}
					</ul>
				</AccountManagementPanel>
			) : null}
			<AccountManagementPanel
				id="invites"
				title="Invites"
				description="Invites addressed to you and invite links you opened. They also wait on your Waiting page."
				ariaLabel="Invites"
			>
				{inviteActions.message ? (
					<AccountManagementMessage tone={inviteActions.tone}>
						{inviteActions.message}
					</AccountManagementMessage>
				) : null}
				{renderInvites(data.pendingInvites, inviteActions)}
			</AccountManagementPanel>
		</AccountManagementShell>
	)
}
export function CreateOrganizationPage() {
	const { actorKey, pageLocation } = useMatchedPageScope()
	return <CreateOrganizationForm key={`${actorKey}:${pageLocation.href}`} />
}
function CreateOrganizationForm() {
	const client = useQueryClient(),
		router = useRouter(),
		{ actorKey } = useRouteContext({ from: '__root__' })
	const capture = useSubmitterScope()
	const { pageLocation } = useMatchedPageScope()
	const draft = new URL(pageLocation.href, 'https://kody.local').searchParams
	const [displayName, setDisplayName] = useState(draft.get('displayName') ?? '')
	const [handle, setHandle] = useState<OrganizationHandleDraft>({
		slug: draft.get('slug') ?? '',
		error: draft.get('error'),
		restorableSlug: draft.get('restorableSlug'),
	})
	const { slug } = handle
	const [slugEdited, setSlugEdited] = useState(Boolean(draft.get('slug')))
	const [profileVisibility, setProfileVisibility] =
		useState<OrgProfileVisibilityChoice>(
			draft.get('profileVisibility') === 'private' ? 'private' : 'public',
		)
	const [confirming, setConfirming] = useState(false)
	const [clientError, setClientError] = useState<{
		message: string
		field: 'displayName' | 'slug'
		suggestion?: string | null
	} | null>(null)
	const slugInputRef = useRef<HTMLInputElement>(null)
	const slugSuggestion = useVerifiedHandleSuggestion(
		clientError?.field === 'slug' ? (clientError.suggestion ?? null) : null,
	)
	const restore = useOrganizationRestore()
	const formErrorId = 'create-organization-form-error'
	const createGate = useActorRef(submissionGateState)
	const mutation = useMutation({
		mutationFn: ({
			displayName,
			handle,
			profileVisibility,
		}: {
			displayName: string
			handle: OrganizationHandleDraft
			profileVisibility: OrgProfileVisibilityChoice
			actorKey: string | null
		}) =>
			createOrg({
				data: { displayName, slug: handle.slug, profileVisibility },
			}),
		onSuccess: async (_result, { actorKey }) => {
			await Promise.all([
				invalidateShellQueries(client, actorKey),
				client.invalidateQueries({
					queryKey: ['page', actorKey, 'loadOrganizations'],
				}),
			])
		},
		onSettled: () => createGate.send({ type: 'SETTLED' }),
	})
	const pending = mutation.isPending || restore.isPending
	const { error, restorableSlug } = organizationHandleFeedback(handle, mutation)
	const formError = clientError?.message ?? error
	function editHandle(value: string, edited: boolean) {
		setHandle({ slug: value })
		setSlugEdited(edited)
		setClientError(null)
		setConfirming(false)
		if (restore.error) restore.reset()
	}
	const slugInvalid =
		clientError?.field === 'slug' ||
		Boolean(
			formError &&
			!clientError &&
			/(handle|slug|taken|reserved)/i.test(formError),
		)

	return (
		<AccountManagementShell
			layout="form"
			currentHref="/account/organizations/new"
			maxWidth="40rem"
		>
			<AccountPageHeader
				title="Create organization"
				description="An organization owns its own packages, secrets, and members, separate from your personal account."
				currentHref="/account/organizations/new"
			/>
			{formError ? (
				<AccountManagementMessage tone="error">
					<span id={formErrorId}>
						{formError}
						{clientError?.field === 'slug' ? (
							<HandleSuggestion
								suggestion={slugSuggestion}
								disabled={pending}
								onApply={(suggestion) => {
									slugInputRef.current?.focus()
									editHandle(suggestion, true)
								}}
							/>
						) : null}
					</span>
				</AccountManagementMessage>
			) : null}
			{restore.error ? (
				<AccountManagementMessage tone="error">
					{restore.error.message}
				</AccountManagementMessage>
			) : null}
			{restorableSlug ? (
				<div {...css(accountActionsCss)} data-testid="create-org-restore">
					<Button
						type="button"
						disabled={pending}
						variant="primary"
						onClick={() => restore.submit(restorableSlug)}
					>
						{restore.isPending ? 'Restoring…' : `Restore @${restorableSlug}`}
					</Button>
				</div>
			) : null}
			<AccountManagementPanel title="Details">
				<form
					data-testid="create-organization-form"
					noValidate
					onSubmit={(event) => {
						event.preventDefault()
						if (pending) return
						const name = displayName.trim()
						if (!name || name.length > 80) {
							setClientError({
								message: 'Enter a name up to 80 characters.',
								field: 'displayName',
							})
							setConfirming(false)
							return
						}
						const slugProblem = getHandleFormatProblem(slug.trim(), {
							label: 'Handle',
						})
						if (slugProblem) {
							setClientError({
								message: slugProblem.message,
								field: 'slug',
								suggestion: slugProblem.suggestion,
							})
							setConfirming(false)
							return
						}
						setClientError(null)
						if (!confirming) {
							setConfirming(true)
							return
						}
						if (!sendUiEvent(createGate, { type: 'SUBMIT' })) return
						const isCurrent = capture()
						mutation.mutate(
							{ displayName, handle, profileVisibility, actorKey },
							{
								onSuccess: (result) => {
									if (!isCurrent()) return
									if (!result.ok) {
										setConfirming(false)
										return
									}
									void router.navigate({
										href: orgOverviewPath(result.slug),
									})
								},
							},
						)
					}}
					{...css(formCss)}
				>
					<Field
						label="Name"
						description="Shown in the header and to members. You can change it later."
					>
						<Input
							name="displayName"
							disabled={pending}
							aria-invalid={clientError?.field === 'displayName' || undefined}
							aria-describedby={
								clientError?.field === 'displayName' ? formErrorId : undefined
							}
							required
							maxLength={80}
							autoComplete="organization"
							value={displayName}
							onChange={(event) => {
								const name = event.currentTarget.value
								setDisplayName(name)
								if (!slugEdited) editHandle(slugFromName(name), false)
								else setClientError(null)
							}}
						/>
					</Field>
					<label {...css(fieldCss)}>
						<span {...css(fieldLabelCss)}>Handle</span>
						<InputGroup>
							<InputAddon aria-hidden="true">kody.codes/@</InputAddon>
							<Input
								ref={slugInputRef}
								aria-describedby={[
									'create-organization-slug-note',
									slugInvalid ? formErrorId : null,
								]
									.filter(Boolean)
									.join(' ')}
								aria-invalid={slugInvalid || undefined}
								name="slug"
								disabled={pending}
								value={slug}
								onChange={(event) => {
									const value = event.currentTarget.value.toLowerCase()
									editHandle(value, value.length > 0)
								}}
								{...permanentHandleInputProps()}
								autoComplete="off"
								required
							/>
						</InputGroup>
						<p id="create-organization-slug-note" {...css(fieldDescriptionCss)}>
							{handleFormatHint} {handlePermanentNote} Your organization's URL
							will be{' '}
							<strong data-testid="create-organization-url-preview">
								{handleUrlPreview(slug || 'your-handle')}
							</strong>
							.
						</p>
					</label>
					<OrgVisibilityFieldset
						value={profileVisibility}
						disabled={pending}
						onChange={(value) => {
							setProfileVisibility(value)
							setConfirming(false)
						}}
						handle={slug}
						testId="create-organization-visibility"
					/>
					{confirming ? (
						<p
							{...css(fieldDescriptionCss)}
							role="status"
							data-testid="create-organization-confirm"
						>
							Your organization URL will be{' '}
							<strong>{handleUrlPreview(slug)}</strong>. This can't be changed.
							Create it?
						</p>
					) : null}
					<div {...css(accountActionsCss)}>
						<Button type="submit" disabled={pending} variant="primary">
							{mutation.isPending
								? 'Creating…'
								: confirming
									? 'Yes, create organization'
									: 'Create organization'}
						</Button>
						<Button href="/account/organizations" variant="secondary">
							Cancel
						</Button>
					</div>
				</form>
			</AccountManagementPanel>
		</AccountManagementShell>
	)
}

function slugFromName(name: string) {
	return suggestHandle(name) ?? ''
}

type OrgViewer = { displayName: string; avatarUrl: string | null }

/**
 * One organization as a row: avatar, name, handle, and trailing pills. A row
 * with an `href` is a link card; without one it is a plain listing (invites
 * point at organizations the person cannot open yet).
 */
function renderOrgRow(input: {
	key: string
	slug: string
	displayName: string | null
	avatarUrl?: string | null
	personal: boolean
	viewer: OrgViewer
	detail: ReactNode
	pills: Array<{ label: string; tone: 'accent' | 'quiet' }>
	href?: string
	testId: string
	trailing?: ReactNode
}) {
	const identity = orgIdentity(input, input.viewer)
	const detail = (
		<>
			{identity.hasName ? identity.handle : null}
			{identity.hasName && input.detail ? ' · ' : null}
			{input.detail}
		</>
	)
	const body = (
		<>
			<UserAvatar
				displayName={identity.avatarName}
				avatarUrl={identity.avatarUrl}
				size={44}
				variant="well"
			/>
			<span {...css(orgRowTextCss)}>
				<span {...css(orgRowNameCss)}>{identity.name}</span>
				{detail ? <span {...css(orgRowDetailCss)}>{detail}</span> : null}
			</span>
			{input.pills.length > 0 ? (
				<span {...css(orgRowPillsCss)}>
					{input.pills.map((pill) => (
						<Badge
							key={pill.label}
							tone={pill.tone === 'accent' ? 'accent' : 'neutral'}
						>
							{pill.label}
						</Badge>
					))}
				</span>
			) : null}
			{input.trailing ?? null}
		</>
	)
	return (
		<li key={input.key} data-testid={input.testId} {...css(orgRowItemCss)}>
			{input.href ? (
				<SiteLink href={input.href} {...css(orgRowCss, orgRowLinkCss)}>
					{body}
					<span aria-hidden="true" {...css(orgRowChevronCss)}>
						{renderIcon('chevron-right', { size: '1.1rem' })}
					</span>
				</SiteLink>
			) : (
				<div {...css(orgRowCss)}>{body}</div>
			)}
		</li>
	)
}

function renderOrganizationList(data: AccountOrganizationsLoaderData) {
	const organizations = orderOrganizations(
		organizationsWithSignupFallback({
			organizations: data.organizations,
			username: data.username,
		}),
	)
	return (
		<ul className={orgListClass} data-testid="account-organizations">
			{organizations.map((org) =>
				renderOrgRow({
					key: org.slug,
					slug: org.slug,
					displayName: org.displayName,
					avatarUrl: org.avatarUrl,
					personal: org.personal,
					viewer: data.viewer,
					detail: orgRoleLabel(org.role),
					pills: [],
					// Every org a person belongs to opens its workspace
					// Overview. Grant-only collaborators have no Overview, so
					// they open the org home that lists what was shared.
					href: workspaceHomeHref(org),
					testId: 'account-organization',
				}),
			)}
		</ul>
	)
}

function renderInvites(
	invites: AccountOrganizationsLoaderData['pendingInvites'],
	actions: PendingInviteActions,
) {
	if (invites.length === 0) {
		return (
			<div {...emptyStateProps} data-testid="invites-empty">
				<span aria-hidden="true" {...css(emptyIconCss)}>
					{renderIcon('inbox', { size: '1.5rem' })}
				</span>
				<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
					<p {...css(emptyTitleCss)}>No invites waiting</p>
					<p {...css(mutedCopyCss)}>
						When someone invites you to an organization, team, or package, it
						shows up here.
					</p>
				</div>
			</div>
		)
	}
	return (
		<ul className={orgListClass} data-testid="invites-list">
			{invites.map((invite) =>
				renderOrgRow({
					key: `${invite.source}:${invite.id}`,
					slug: invite.orgSlug,
					displayName: invite.orgDisplayName,
					personal: invite.orgPersonal,
					viewer: { displayName: '', avatarUrl: null },
					detail: (
						<>
							{invite.label} · Expires {formatTimestampDate(invite.expiresAt)}
						</>
					),
					pills: [],
					testId: 'pending-invite',
					trailing: renderPendingInviteActions(invite, actions),
				}),
			)}
		</ul>
	)
}

const [orgListClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()

const orgRowItemCss: TokenamiProperties = { '--min-width': '0' }

const orgRowCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--min-width': '0',
	'--padding': `${spacing.md} ${spacing.md}`,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--color': colors.text,
	'--text-decoration': 'none',
}

const orgRowLinkCss: TokenamiProperties = {
	'--transition': `border-color ${transitions.fast}, transform ${transitions.fast}`,
	'--active_transform': 'scale(0.995)',
	'--fine-pointer_hover_border-color': colors.textMuted,
	'--fine-pointer_hover_color': colors.text,
	'--reduce-motion_active_transform': 'none',
}

const orgRowTextCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--min-width': '0',
	'--flex': '1 1 auto',
}

const orgRowNameCss: TokenamiProperties = {
	'--font-weight': 650,
	'--font-size': '1rem',
	'--line-height': 1.25,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
}

const orgRowDetailCss: TokenamiProperties = {
	'--font-size': typography.fontSize.sm,
	'--color': colors.textMuted,
	'--line-height': 1.3,
	'--overflow-wrap': 'anywhere',
}

const orgRowPillsCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'flex-end',
	'--gap': spacing.xs,
	'--flex-shrink': 0,
}

const orgRowChevronCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--flex-shrink': 0,
	'--color': colors.textMuted,
}

const formCss: TokenamiProperties = { '--display': 'grid', '--gap': spacing.lg }

const mutedCopyCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
}

const emptyStateProps = css(noticeCardCss, {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
})

const emptyIconCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--flex-shrink': 0,
	'--width': '3rem',
	'--height': '3rem',
	'--border-radius': radius.full,
	'--border': `1px dashed ${colors.border}`,
	'--color': colors.textMuted,
}

const emptyTitleCss: TokenamiProperties = {
	'--margin': 0,
	'--font-weight': 650,
	'--color': colors.text,
}

function useOrganizationRestore() {
	const client = useQueryClient(),
		router = useRouter()
	const { actorKey } = useMatchedPageScope()
	const capture = useSubmitterScope()
	const mutation = useMutation({
		gcTime: 0,
		retry: false,
		mutationFn: ({ orgSlug }: { orgSlug: string; actorKey: string | null }) =>
			restoreOrganization({ data: { orgSlug } }),
		onSettled: async (_data, _error, input) => {
			await Promise.allSettled([
				invalidateShellQueries(client, input.actorKey),
				client.invalidateQueries({
					queryKey: ['page', input.actorKey, 'loadOrganizations'],
				}),
			])
		},
	})
	return {
		...mutation,
		error: mutation.variables?.actorKey === actorKey ? mutation.error : null,
		isPending: mutation.variables?.actorKey === actorKey && mutation.isPending,
		submit: (orgSlug: string) => {
			if (mutation.isPending) return
			const isCurrent = capture()
			mutation.mutate(
				{ orgSlug, actorKey },
				{
					onSuccess: (result) => {
						if (isCurrent())
							void router.navigate({ href: orgOverviewPath(result.slug) })
					},
				},
			)
		},
	}
}
