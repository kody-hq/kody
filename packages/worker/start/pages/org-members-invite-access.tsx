/** @jsxImportSource @emotion/react */
import { useId, useState } from 'react'
import { useQuery, type QueryKey } from '@tanstack/react-query'
import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { GrantPreset } from '@kody-internal/shared/grant-presets.ts'
import { loadOrgInviteAccessOptions } from '#start/server/org-management'
import { updateOrganizationMemberInvite } from '#start/server/org-mutations'
import type {
	OrgInviteView,
	OrgMembersLoaderData,
} from '#universal/loader-data.ts'
import type { StagedInviteGrant } from '#universal/org-people-mutations.ts'
import { orgRoleLabel } from '#universal/org-pages.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Disclosure } from '../components/disclosure.tsx'
import { Field } from '../components/field.tsx'
import { Select } from '../components/input.tsx'
import { Inline, Stack, inlineCss, stackCss } from '../components/layout.tsx'
import { createPageQuery } from '../page-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { AccountManagementMessage } from './account-management-components.tsx'
import { orgPermissionGroups, resourceTypeLabel } from './org-grant-summary.ts'
import { orgResourcePresetChoices } from './org-resource-preset-choices.ts'
import { useOrgPeopleMutation } from './org-people-mutation.ts'

type Teams = OrgMembersLoaderData['teams']
type ResourceType = Exclude<StagedInviteGrant['resourceType'], 'org'>
type AccessOptions = Awaited<ReturnType<typeof loadOrgInviteAccessOptions>>

const accessOptionsQuery = createPageQuery(
	'loadOrgInviteAccessOptions',
	loadOrgInviteAccessOptions,
)
const resourceTypes = ['package', 'app', 'credential', 'chat'] as const

function toggle<T>(values: ReadonlyArray<T>, value: T) {
	return values.includes(value)
		? values.filter((item) => item !== value)
		: [...values, value]
}

export function InviteTeamChecklist({
	teams,
	selected,
	disabled,
	loading,
	error,
	onChange,
}: {
	teams: Teams
	selected: ReadonlyArray<string>
	disabled?: boolean
	loading: boolean
	error: boolean
	onChange: (ids: Array<string>) => void
}) {
	const known = new Set(teams.map((team) => team.id))
	return (
		<fieldset css={fieldsetCss} disabled={disabled}>
			<legend>Teams</legend>
			{loading && !teams.length ? <p role="status">Loading teams…</p> : null}
			{error ? (
				<AccountManagementMessage tone="error">
					Team options could not load.
				</AccountManagementMessage>
			) : null}
			{!loading && !error && !teams.length && !selected.length ? (
				<p>No teams available.</p>
			) : null}
			{teams.map((team) => (
				<label css={inlineCss()} key={team.id}>
					<Checkbox
						checked={selected.includes(team.id)}
						onChange={() => onChange(toggle(selected, team.id))}
					/>
					{team.name}
				</label>
			))}
			{!loading && !error
				? selected
						.filter((id) => !known.has(id))
						.map((id) => (
							<label css={inlineCss()} key={id}>
								<Checkbox
									checked
									onChange={() => onChange(toggle(selected, id))}
								/>
								Unavailable team
							</label>
						))
				: null}
		</fieldset>
	)
}

export function PendingInviteAccess({
	invite,
	slug,
	queryKey,
	teams,
	teamsLoading,
	teamsError,
	roleLocked,
	onDone,
}: {
	invite: OrgInviteView
	slug: string
	queryKey: QueryKey
	teams: Teams
	teamsLoading: boolean
	teamsError: boolean
	roleLocked: (role: OrgRole) => boolean
	onDone: () => void
}) {
	const [role, setRole] = useState<OrgRole | undefined>()
	const [changedTeamIds, setTeamIds] = useState<Array<string>>()
	const [changedGrants, setGrants] = useState<Array<StagedInviteGrant>>()
	const [error, setError] = useState('')
	const { actorKey } = useMatchedPageScope()
	const options = useQuery(accessOptionsQuery(actorKey, { slug }))
	const mutation = useOrgPeopleMutation(
		queryKey,
		updateOrganizationMemberInvite,
	)
	const capture = useSubmitterScope()
	const initialRole = invite.role ?? 'member'
	const locked = roleLocked(initialRole)
	const teamIds = changedTeamIds ?? invite.teamIds
	const grants = changedGrants ?? invite.stagedGrants
	const titleId = useId()
	const orgGrant = grants.find((grant) => grant.resourceType === 'org')
	const resourceGrants = grants.filter((grant) => grant.resourceType !== 'org')

	async function save() {
		if (locked || mutation.isPending) return
		const active = capture()
		setError('')
		try {
			await mutation.mutateAsync({
				orgSlug: slug,
				inviteId: invite.id,
				role,
				teamIds: changedTeamIds,
				stagedGrants: changedGrants,
			})
			if (active()) onDone()
		} catch (error) {
			if (active())
				setError(
					error instanceof Error
						? error.message
						: 'Unable to save invite access.',
				)
		}
	}

	function togglePermission(permission: OrgPermission) {
		const permissions = toggle(orgGrant?.permissions ?? [], permission)
		setGrants([
			...resourceGrants,
			...(permissions.length
				? [
						{
							id: orgGrant?.id ?? crypto.randomUUID(),
							resourceType: 'org' as const,
							resourceId: orgGrant?.resourceId ?? null,
							permissions,
						},
					]
				: []),
		])
	}

	return (
		<form
			css={editorCss}
			aria-labelledby={titleId}
			onSubmit={(event) => {
				event.preventDefault()
				void save()
			}}
		>
			<h3 id={titleId}>Teams &amp; access</h3>
			{error ? (
				<AccountManagementMessage tone="error">
					{error}
				</AccountManagementMessage>
			) : null}
			<Field label="Role">
				<Select
					disabled={locked || mutation.isPending}
					value={role ?? initialRole}
					onChange={(event) => setRole(event.currentTarget.value as OrgRole)}
				>
					{orgRoles.map((option) => (
						<option key={option} value={option} disabled={roleLocked(option)}>
							{orgRoleLabel(option)}
						</option>
					))}
				</Select>
			</Field>
			<InviteTeamChecklist
				teams={teams}
				selected={teamIds}
				loading={teamsLoading}
				error={teamsError}
				disabled={locked || mutation.isPending}
				onChange={setTeamIds}
			/>
			<Stack gap="sm">
				<h4>Staged permissions &amp; access</h4>
				<p>These settings apply when the invite is accepted.</p>
				{options.isError ? (
					<AccountManagementMessage tone="error">
						Access options could not load.
					</AccountManagementMessage>
				) : null}
				{options.isPending ? (
					<p role="status">Loading access options…</p>
				) : null}
				<Disclosure summary="Organization permissions">
					{[
						...new Set([
							...(options.data?.orgPermissions ?? []),
							...(orgGrant?.permissions ?? []),
						]),
					].map((permission) => {
						const label =
							orgPermissionGroups([permission])
								.flatMap((group) => group.items)
								.join(', ') || permission
						return (
							<label css={inlineCss()} key={permission}>
								<Checkbox
									checked={orgGrant?.permissions?.includes(permission) ?? false}
									disabled={locked || mutation.isPending}
									onChange={() => togglePermission(permission)}
								/>
								{label}
							</label>
						)
					})}
					{options.data &&
					!options.data.orgPermissions.length &&
					!orgGrant?.permissions?.length ? (
						<p>No organization permissions available.</p>
					) : null}
				</Disclosure>
				{resourceGrants.length ? (
					<Stack as="ul" gap="sm" css={{ paddingInlineStart: spacing.lg }}>
						{resourceGrants.map((grant) => {
							const type = grant.resourceType as ResourceType
							const label = resourcesForType(options.data, type).find(
								(item) => item.resourceId === grant.resourceId,
							)?.label
							return (
								<li key={grant.id}>
									<Inline>
										<span>
											{label ?? 'Unavailable resource'} ·{' '}
											{resourceTypeLabel(type)} ·{' '}
											{grant.preset ?? 'Custom permissions'}
										</span>
										<Button
											type="button"
											size="sm"
											variant="ghost"
											disabled={locked || mutation.isPending}
											aria-label={`Remove staged access to ${label ?? resourceTypeLabel(type)}`}
											onClick={() =>
												setGrants(grants.filter((item) => item.id !== grant.id))
											}
										>
											Remove
										</Button>
									</Inline>
								</li>
							)
						})}
					</Stack>
				) : (
					<p>No resource grants staged.</p>
				)}
				{options.data ? (
					<ResourceGrantPicker
						options={options.data}
						grants={resourceGrants}
						disabled={locked || mutation.isPending}
						onAdd={(grant) => setGrants([...grants, grant])}
					/>
				) : null}
			</Stack>
			<Inline>
				<Button
					type="submit"
					size="sm"
					disabled={locked || mutation.isPending}
					pending={mutation.isPending}
					pendingLabel="Saving…"
				>
					Save changes
				</Button>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					disabled={mutation.isPending}
					onClick={onDone}
				>
					Cancel
				</Button>
			</Inline>
		</form>
	)
}

function resourcesForType(
	options: AccessOptions | undefined,
	type: ResourceType,
) {
	if (!options) return []
	switch (type) {
		case 'package':
			return options.packages
		case 'app':
			return options.packages.filter((option) => option.appGrantable)
		case 'credential':
			return options.credentials
		case 'chat':
			return options.chats
	}
}

function ResourceGrantPicker({
	options,
	grants,
	disabled,
	onAdd,
}: {
	options: AccessOptions
	grants: ReadonlyArray<StagedInviteGrant>
	disabled: boolean
	onAdd: (grant: StagedInviteGrant) => void
}) {
	const [type, setType] = useState<ResourceType>('package')
	const [id, setId] = useState('')
	const presets = orgResourcePresetChoices[type]
	const [selectedPreset, setSelectedPreset] = useState<GrantPreset | null>(null)
	const preset = selectedPreset ?? presets[0]!.value
	const resources = resourcesForType(options, type).filter(
		(option) =>
			!grants.some(
				(grant) =>
					grant.resourceType === type && grant.resourceId === option.resourceId,
			),
	)
	return (
		<Disclosure summary="Add resource grant">
			<Field label="Resource type">
				<Select
					value={type}
					disabled={disabled}
					onChange={(event) => {
						setType(event.currentTarget.value as ResourceType)
						setId('')
						setSelectedPreset(null)
					}}
				>
					{resourceTypes.map((item) => (
						<option key={item} value={item}>
							{resourceTypeLabel(item)}
						</option>
					))}
				</Select>
			</Field>
			<Field label="Resource">
				<Select
					value={id}
					disabled={disabled || !resources.length}
					onChange={(event) => setId(event.currentTarget.value)}
				>
					<option value="">
						{resources.length ? 'Choose a resource' : 'No resources available'}
					</option>
					{resources.map((item) => (
						<option key={item.resourceId} value={item.resourceId}>
							{item.label}
						</option>
					))}
				</Select>
			</Field>
			<Field label="Access preset">
				<Select
					value={preset}
					disabled={disabled}
					onChange={(event) =>
						setSelectedPreset(event.currentTarget.value as GrantPreset)
					}
				>
					{presets.map((choice) => (
						<option key={choice.value} value={choice.value}>
							{choice.label}
						</option>
					))}
				</Select>
			</Field>
			<Inline>
				<Button
					type="button"
					size="sm"
					variant="secondary"
					disabled={disabled || !id}
					onClick={() => {
						onAdd({
							id: crypto.randomUUID(),
							resourceType: type,
							resourceId: id,
							preset,
						})
						setId('')
					}}
				>
					Stage grant
				</Button>
			</Inline>
		</Disclosure>
	)
}

const fieldsetCss = {
	...stackCss('sm'),
	minInlineSize: 0,
	border: 0,
	margin: 0,
	padding: 0,
	'& > legend': { marginBlockEnd: spacing.sm },
	'& > p': { margin: 0 },
}

const editorCss = {
	...stackCss(),
	padding: spacing.md,
	marginBlockStart: spacing.xs,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.card,
	'& > h3': { margin: 0 },
}
