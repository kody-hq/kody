import {
	compactCorners,
	controlCorners,
} from '../components/control-corners.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { Table } from '../components/table.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { useQuery } from '@tanstack/react-query'

import {
	type FormEvent,
	type KeyboardEvent,
	useMemo,
	useRef,
	useState,
} from 'react'
import {
	createProfile,
	createProfileToken,
	grantProfileAccess,
	loadProfileGrantOptions,
	revokeProfile,
	revokeProfileGrant,
	revokeProfileToken,
	shortenProfileExpiry,
} from '#start/server/profiles'
import {
	type ProfileGrantOption,
	type ProfileItem,
	type ProfilesPageData,
	type ProfileStatus,
	type ProfileTokenItem,
	type ProfileTreeNode,
	buildProfileTree,
	canEditProfile,
	canRevokeProfile,
	descendantCount,
	expiryChangeProblem,
	findTreeNode,
	profileAgentHints,
	profileStatusExplanation,
	profileStatusLabel,
	profileTreeMaxDepth,
	subProfileBlock,
	subProfileBlockMessage,
	subProfileGrantOptions,
	tokensForProfile,
	visibleTreeIds,
} from '#universal/profiles.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import {
	visuallyHiddenCss,
	fieldLabelCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { SiteLink } from '../components/site-link.tsx'
import {
	profileTokensQuery,
	useRefreshProfilesPage,
} from '../profiles-query.ts'
import { createPageQuery } from '../page-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	IdValue,
	MetadataGrid,
	TimestampValue,
	accountActionsCss,
} from './account-management-components.tsx'
import { Input, Select } from '../components/input.tsx'
import { Checkbox } from '../components/choice-controls.tsx'

type EnabledData = ProfilesPageData
const grantOptionsQuery = createPageQuery(
	'loadProfileGrantOptions',
	loadProfileGrantOptions,
)

function useProfileGrantOptions(orgSlug: string, enabled: boolean) {
	const { actorKey } = useMatchedPageScope()
	return useQuery({ ...grantOptionsQuery(actorKey, { orgSlug }), enabled })
}

type MutationResult =
	| ({ ok: true } & Record<string, unknown>)
	| { ok: false; error: string; message: string }

const pageTitle = 'Agent profiles'
const pageDescription =
	'Scoped identities for the agents and bots you run, and the sub-profiles below them. Not your public profile.'

export function ProfilesRoute(props: {
	payload: ProfilesPageData
	currentHref: string
}) {
	const { payload, currentHref } = props
	return <EnabledPage payload={payload} currentHref={currentHref} />
}

type Composer = { parentId: string | null } | null

function EnabledPage(props: { payload: EnabledData; currentHref: string }) {
	const { payload, currentHref } = props
	const { actorKey } = useMatchedPageScope()
	const tokenQuery = useQuery({
		...profileTokensQuery(actorKey, { orgSlug: payload.orgSlug }),
		enabled: payload.profiles.some(
			(profile) => profile.actingUserId === payload.viewer.userId,
		),
		refetchInterval: 60_000,
	})
	const tree = useMemo(
		() => buildProfileTree(payload.profiles),
		[payload.profiles],
	)
	const [selectedId, setSelectedId] = useState<string | null>(
		tree[0]?.profile.id ?? null,
	)
	const [composer, setComposer] = useState<Composer>(null)
	const selected =
		(selectedId ? findTreeNode(tree, selectedId) : null) ?? tree[0] ?? null
	const base = orgResourcePath(payload.orgSlug, 'profiles')
	const showMembersToggle = payload.viewer.isOwner && !payload.personalOrg
	const parent =
		composer?.parentId != null
			? (findTreeNode(tree, composer.parentId)?.profile ?? null)
			: null
	const rootOptions = useProfileGrantOptions(
		payload.orgSlug,
		composer !== null && parent === null,
	)

	return (
		<AccountManagementShell layout="list" currentHref={currentHref}>
			<AccountPageHeader
				entity="profiles"
				title={pageTitle}
				description={pageDescription}
				currentHref={currentHref}
				actions={
					payload.listError ? null : (
						<Button
							type="button"
							variant="primary"
							onClick={() => setComposer({ parentId: null })}
						>
							New profile
						</Button>
					)
				}
			/>
			{payload.listError ? (
				<AccountManagementPanel>
					<AccountManagementMessage tone="error">
						{payload.listError}
					</AccountManagementMessage>
				</AccountManagementPanel>
			) : null}
			{showMembersToggle ? (
				<nav aria-label="Whose profiles" {...css(segmentedCss)}>
					<SiteLink
						href={base}
						aria-current={payload.allMembers ? undefined : 'page'}
						{...segmentProps(!payload.allMembers)}
					>
						Your profiles
					</SiteLink>
					<SiteLink
						href={`${base}?members=all`}
						aria-current={payload.allMembers ? 'page' : undefined}
						{...segmentProps(payload.allMembers)}
					>
						Every member (Owner)
					</SiteLink>
				</nav>
			) : null}
			{payload.allMembers ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					As an Owner you can see and revoke every member’s profiles here. Only
					the person a profile acts for can edit it or add sub-profiles.
				</p>
			) : null}
			{composer && (parent || rootOptions.isSuccess) ? (
				<CreateProfilePanel
					key={composer.parentId ?? 'root'}
					orgSlug={payload.orgSlug}
					parent={parent}
					grantOptions={
						parent
							? subProfileGrantOptions(parent, payload.profiles)
							: (rootOptions.data ?? [])
					}
					onCancel={() => setComposer(null)}
					onCreated={(id) => {
						setComposer(null)
						if (id) setSelectedId(id)
					}}
				/>
			) : composer ? (
				<AccountManagementPanel>
					{rootOptions.isError ? (
						<Button onClick={() => void rootOptions.refetch()}>
							Retry loading grant options
						</Button>
					) : (
						<p role="status">Loading grant options…</p>
					)}
					<Button onClick={() => setComposer(null)}>Cancel</Button>
				</AccountManagementPanel>
			) : null}
			{tree.length === 0 && !payload.listError ? (
				composer ? null : (
					<EmptyState
						allMembers={payload.allMembers}
						onCreate={() => setComposer({ parentId: null })}
					/>
				)
			) : tree.length > 0 ? (
				<div {...css(layoutCss)}>
					<AccountManagementPanel title="Hierarchy">
						<ProfileTree
							tree={tree}
							selectedId={selected?.profile.id ?? null}
							onSelect={setSelectedId}
							tokens={tokenQuery.data ?? []}
							showOwner={payload.allMembers}
						/>
						<StatusLegend />
					</AccountManagementPanel>
					{selected ? (
						<ProfileDetail
							key={selected.profile.id}
							node={selected}
							payload={payload}
							tokens={tokenQuery.data}
							retryTokens={
								tokenQuery.isError ? () => void tokenQuery.refetch() : undefined
							}
							onAddSubProfile={() =>
								setComposer({ parentId: selected.profile.id })
							}
						/>
					) : null}
				</div>
			) : null}
			<AgentHints
				orgSlug={payload.orgSlug}
				personalOrg={payload.personalOrg}
				profileId={selected?.profile.id}
			/>
		</AccountManagementShell>
	)
}

function EmptyState(props: { allMembers: boolean; onCreate: () => void }) {
	return (
		<AccountManagementPanel
			title={
				props.allMembers
					? 'No member has a profile here yet'
					: 'Give an agent its own identity'
			}
		>
			<div
				data-testid="profiles-empty"
				{...css({ '--display': 'grid', '--gap': spacing.md })}
			>
				<p {...css({ '--margin': 0 })}>
					A profile is a scoped identity for one agent or bot you run. It starts
					with only the grants you pick, each one a subset of what you hold, and
					it never gains access later. Make sub-profiles under it for helpers,
					up to {profileTreeMaxDepth} levels deep, each narrower than its
					parent.
				</p>
				<ul
					{...css({
						'--margin': 0,
						'--padding-inline-start': spacing.md,
						'--color': colors.textMuted,
					})}
				>
					<li>Set an expiry. It can only move earlier.</li>
					<li>Mint a token bound to the profile for the agent to use.</li>
					<li>Revoke it, and every sub-profile below stops working too.</li>
				</ul>
				<div {...css(accountActionsCss)}>
					<Button type="button" variant="primary" onClick={props.onCreate}>
						Create your first profile
					</Button>
					<TextLink href={routes.docDetail.href({ slug: 'profiles' })}>
						How profiles work
					</TextLink>
				</div>
			</div>
		</AccountManagementPanel>
	)
}

const statusTone: Record<ProfileStatus, TokenamiProperties> = {
	active: {
		'--color': colors.primary,
		'--border-color': colors.primary,
		'--background-color': colors.primarySoft,
	},
	expired: {
		'--color': colors.warningText,
		'--border-color': colors.warning,
		'--background-color': `color-mix(in srgb, ${colors.warning} 14%, transparent)`,
	},
	revoked: {
		'--color': colors.danger,
		'--border-color': colors.danger,
		'--background-color': `color-mix(in srgb, ${colors.danger} 12%, transparent)`,
	},
	parent_inactive: {
		'--color': colors.textMuted,
		'--border-color': colors.border,
		'--border-style': 'dashed',
		'--background-color': 'transparent',
	},
}

function ProfileStatusBadge(props: { status: ProfileStatus }) {
	return (
		<span
			data-profile-status={props.status}
			{...css(
				{
					'--display': 'inline-flex',
					'--align-items': 'center',
					'--padding': `0.05rem ${spacing.sm}`,
					'--border-radius': radius.full,
					'--border': '1px solid',
					'--font-size': typography.fontSize.xs,
					'--font-weight': typography.fontWeight.semibold,
					'--white-space': 'nowrap',
				},
				statusTone[props.status],
			)}
		>
			{profileStatusLabel(props.status)}
		</span>
	)
}

function StatusLegend() {
	const statuses: Array<ProfileStatus> = [
		'active',
		'expired',
		'revoked',
		'parent_inactive',
	]
	return (
		<details
			{...css({
				'--font-size': typography.fontSize.sm,
				'--color': colors.textMuted,
			})}
		>
			<summary {...css({ '--cursor': 'pointer' })}>
				What the statuses mean
			</summary>
			<dl
				{...css({
					'--margin': `${spacing.sm} 0 0`,
					'--display': 'grid',
					'--gap': spacing.sm,
				})}
			>
				{statuses.map((status) => (
					<div
						key={status}
						{...css({ '--display': 'flex', '--gap': spacing.sm })}
					>
						<dt>
							<ProfileStatusBadge status={status} />
						</dt>
						<dd {...css({ '--margin': 0 })}>
							{profileStatusExplanation(status)}
						</dd>
					</div>
				))}
			</dl>
		</details>
	)
}

function parentOf(
	tree: ReadonlyArray<ProfileTreeNode>,
	id: string,
	parent: string | null = null,
): string | null | undefined {
	for (const entry of tree) {
		if (entry.profile.id === id) return parent
		const found = parentOf(entry.children, id, entry.profile.id)
		if (found !== undefined) return found
	}
	return undefined
}

function ProfileTree(props: {
	tree: Array<ProfileTreeNode>
	selectedId: string | null
	onSelect: (id: string) => void
	tokens: Array<ProfileTokenItem>
	showOwner: boolean
}) {
	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
	const [focusedId, setFocusedId] = useState<string | null>(props.selectedId)
	const refs = useRef(new Map<string, HTMLLIElement>())
	const visible = visibleTreeIds(props.tree, collapsed)
	const activeId =
		focusedId && visible.includes(focusedId) ? focusedId : (visible[0] ?? null)

	function focus(id: string | null | undefined) {
		if (!id) return
		setFocusedId(id)
		refs.current.get(id)?.focus()
	}
	function toggle(id: string, open?: boolean) {
		setCollapsed((current) => {
			const next = new Set(current)
			const isOpen = !next.has(id)
			if (open ?? !isOpen) next.delete(id)
			else next.add(id)
			return next
		})
	}
	function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
		if (!activeId) return
		const index = visible.indexOf(activeId)
		const node = findTreeNode(props.tree, activeId)
		const hasChildren = Boolean(node?.children.length)
		const open = hasChildren && !collapsed.has(activeId)
		switch (event.key) {
			case 'ArrowDown':
				focus(visible[index + 1])
				break
			case 'ArrowUp':
				focus(visible[index - 1])
				break
			case 'Home':
				focus(visible[0])
				break
			case 'End':
				focus(visible.at(-1))
				break
			case 'ArrowRight':
				if (hasChildren && !open) toggle(activeId, true)
				else if (open) focus(node?.children[0]?.profile.id)
				break
			case 'ArrowLeft':
				if (open) toggle(activeId, false)
				else focus(parentOf(props.tree, activeId))
				break
			case 'Enter':
			case ' ':
				props.onSelect(activeId)
				break
			default:
				return
		}
		event.preventDefault()
	}

	function renderNodes(nodes: Array<ProfileTreeNode>) {
		return nodes.map((node) => {
			const id = node.profile.id
			const hasChildren = node.children.length > 0
			const open = hasChildren && !collapsed.has(id)
			const inactive = node.profile.status !== 'active'
			const tokenCount = tokensForProfile(props.tokens, id).filter(
				(token) => token.status === 'active',
			).length
			return (
				<li
					key={id}
					ref={(element) => {
						if (element) refs.current.set(id, element)
						else refs.current.delete(id)
					}}
					role="treeitem"
					aria-level={node.level}
					aria-selected={props.selectedId === id}
					aria-expanded={hasChildren ? open : undefined}
					aria-label={`${node.profile.name}, ${profileStatusLabel(node.profile.status)}, level ${node.profile.depth}`}
					tabIndex={activeId === id ? 0 : -1}
					data-profile-id={id}
					data-profile-status={node.profile.status}
					onFocus={(event) => {
						if (event.target === event.currentTarget) setFocusedId(id)
					}}
					onClick={(event) => {
						event.stopPropagation()
						setFocusedId(id)
						props.onSelect(id)
					}}
					className={treeItemClass}
				>
					<div
						{...css(rowCss(props.selectedId === id, inactive))}
						data-parent-inactive={
							node.profile.status === 'parent_inactive' ? '' : undefined
						}
					>
						{hasChildren ? (
							<span
								aria-hidden="true"
								className={toggleClass}
								onClick={(event) => {
									event.stopPropagation()
									toggle(id)
								}}
							>
								{open ? '▾' : '▸'}
							</span>
						) : (
							<span aria-hidden="true" className={toggleClass}>
								•
							</span>
						)}
						<span
							{...css({
								'--font-weight': typography.fontWeight.semibold,
								'--text-decoration':
									node.profile.status === 'revoked' ? 'line-through' : 'none',
								'--min-width': '0',
								'--overflow': 'hidden',
								'--text-overflow': 'ellipsis',
							})}
						>
							{node.profile.name}
						</span>
						<ProfileStatusBadge status={node.profile.status} />
						<span className={rowMetaClass}>
							{props.showOwner && node.profile.actingHandle
								? `@${node.profile.actingHandle} · `
								: ''}
							L{node.profile.depth}
							{tokenCount
								? ` · ${tokenCount} token${tokenCount === 1 ? '' : 's'}`
								: ''}
							{node.detached ? ' · parent hidden' : ''}
						</span>
					</div>
					{hasChildren && open ? (
						<ul role="group" className={groupClass}>
							{renderNodes(node.children)}
						</ul>
					) : null}
				</li>
			)
		})
	}

	return (
		<ul
			role="tree"
			aria-label="Agent profiles hierarchy"
			data-testid="profiles-tree"
			onKeyDown={onKeyDown}
			{...css(treeCss)}
		>
			{renderNodes(props.tree)}
		</ul>
	)
}

function toLocalInput(iso: string | null) {
	if (!iso) return ''
	const date = new Date(iso)
	if (Number.isNaN(date.getTime())) return ''
	const offset = date.getTimezoneOffset() * 60_000
	return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

function fromLocalInput(value: string) {
	const date = new Date(value)
	return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function failureText(result: MutationResult) {
	if (result.ok) return null
	return result.error === 'profile_expiry_extension'
		? `${result.message} (profile_expiry_extension)`
		: result.message
}

function ProfileDetail(props: {
	node: ProfileTreeNode
	payload: EnabledData
	tokens?: Array<ProfileTokenItem>
	retryTokens?: () => void
	onAddSubProfile: () => void
}) {
	const { node, payload } = props
	const profile = node.profile
	const viewer = payload.viewer
	const refresh = useRefreshProfilesPage()
	const block = subProfileBlock(profile, viewer)
	const tokens = props.tokens && tokensForProfile(props.tokens, profile.id)
	const editable = canEditProfile(profile, viewer)
	const [grantFormOpen, setGrantFormOpen] = useState(false)
	const parent = profile.parentProfileId
		? (payload.profiles.find((entry) => entry.id === profile.parentProfileId) ??
			null)
		: null
	const rootOptions = useProfileGrantOptions(
		payload.orgSlug,
		!profile.parentProfileId &&
			((editable && grantFormOpen) ||
				profile.grants.some((grant) => !grant.label)),
	)
	const grantOptions = profile.parentProfileId
		? parent
			? subProfileGrantOptions(parent, payload.profiles)
			: []
		: (rootOptions.data ?? [])
	const parentLimit =
		profile.chain.length > 1
			? (payload.profiles
					.filter((entry) =>
						profile.chain.slice(0, -1).some((link) => link.id === entry.id),
					)
					.map((entry) => entry.expiresAt)
					.filter((value): value is string => Boolean(value))
					.sort()[0] ?? null)
			: null

	return (
		<AccountManagementPanel ariaLabel={`Profile ${profile.name}`}>
			<div
				data-testid="profile-detail"
				{...css({ '--display': 'grid', '--gap': spacing.md })}
			>
				<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
					<nav aria-label="Parent chain" {...css(chainCss)}>
						{profile.chain.map((link, index) => (
							<span key={link.id}>
								{index > 0 ? <span aria-hidden="true"> › </span> : null}
								<span
									aria-current={link.id === profile.id ? 'true' : undefined}
									{...css({
										'--font-weight':
											link.id === profile.id
												? typography.fontWeight.semibold
												: undefined,
									})}
								>
									{link.name}
								</span>
							</span>
						))}
					</nav>
					<div
						{...css({
							'--display': 'flex',
							'--gap': spacing.sm,
							'--align-items': 'center',
							'--flex-wrap': 'wrap',
						})}
					>
						<h2
							{...css({ '--margin': 0, '--font-size': typography.fontSize.lg })}
						>
							{profile.name}
						</h2>
						<ProfileStatusBadge status={profile.status} />
					</div>
					<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
						{profileStatusExplanation(profile.status)}
					</p>
				</div>
				<MetadataGrid
					items={[
						{
							label: 'Own expiry',
							value: (
								<TimestampValue value={profile.expiresAt} fallback="Never" />
							),
						},
						{
							label: 'Effective expiry (with parents)',
							value: (
								<TimestampValue
									value={profile.effectiveExpiresAt}
									fallback="Never"
								/>
							),
						},
						{
							label: 'Level',
							value: `${profile.depth} of ${profileTreeMaxDepth}`,
						},
						{
							label: 'Acts for',
							value: profile.actingHandle
								? `@${profile.actingHandle}`
								: 'A member',
						},
						{
							label: 'Created',
							value: <TimestampValue value={profile.createdAt} />,
						},
						{
							label: 'Profile id',
							value: <IdValue value={profile.id} label="profile id" />,
						},
					]}
				/>
				<GrantsList
					orgSlug={payload.orgSlug}
					grants={profile.grants}
					options={grantOptions}
					onRemoved={editable ? refresh : null}
				/>
				{editable ? (
					<Button
						type="button"
						variant="secondary"
						aria-expanded={grantFormOpen}
						onClick={() => setGrantFormOpen(!grantFormOpen)}
					>
						{grantFormOpen ? 'Close grant form' : 'Give access'}
					</Button>
				) : null}
				{editable &&
				grantFormOpen &&
				(profile.parentProfileId || rootOptions.isSuccess) ? (
					<AddProfileGrantForm
						orgSlug={payload.orgSlug}
						profile={profile}
						parentName={parent?.name ?? null}
						options={grantOptions}
						onDone={refresh}
					/>
				) : editable && grantFormOpen && rootOptions.isError ? (
					<Button onClick={() => void rootOptions.refetch()}>
						Retry loading grant options
					</Button>
				) : editable && grantFormOpen ? (
					<p role="status">Loading grant options…</p>
				) : null}
				<div {...css(accountActionsCss)}>
					{block === null ? (
						<Button
							type="button"
							variant="secondary"
							onClick={props.onAddSubProfile}
						>
							Add sub-profile
						</Button>
					) : null}
					{canRevokeProfile(profile, viewer) ? (
						<RevokeProfileButton
							orgSlug={payload.orgSlug}
							profile={profile}
							descendants={descendantCount(node)}
							onDone={refresh}
						/>
					) : null}
				</div>
				{block && block !== 'inactive' && profile.status === 'active' ? (
					<p {...css(fieldDescriptionCss)}>{subProfileBlockMessage(block)}</p>
				) : null}
				{editable ? (
					<ShortenExpiryForm
						orgSlug={payload.orgSlug}
						profile={profile}
						parentLimit={parentLimit}
						onDone={refresh}
					/>
				) : profile.actingUserId !== viewer.userId ? (
					<p {...css(fieldDescriptionCss)}>
						Owners can revoke this profile but not edit it.
					</p>
				) : null}
				{profile.actingUserId === viewer.userId ? (
					<ProfileTokens
						orgSlug={payload.orgSlug}
						profile={profile}
						tokens={tokens}
						retryTokens={props.retryTokens}
						onChange={refresh}
					/>
				) : null}
			</div>
		</AccountManagementPanel>
	)
}

function grantResourceLabel(type: string) {
	return type === 'execution_context'
		? 'Execution context'
		: type[0]?.toUpperCase() + type.slice(1)
}

function grantOptionKey(grant: { resourceType: string; resourceId: string }) {
	return `${grant.resourceType}:${grant.resourceId}`
}

function GrantsList(props: {
	orgSlug: string
	grants: ProfileItem['grants']
	options: ReadonlyArray<ProfileGrantOption>
	/** Set when the viewer can remove grants. */
	onRemoved: (() => Promise<unknown>) | null
}) {
	const [message, setMessage] = useState<string | null>(null)
	const [pending, setPending] = useState<string | null>(null)
	const labels = new Map(
		props.options.map((option) => [grantOptionKey(option), option.label]),
	)
	const removable = props.onRemoved !== null

	async function remove(grantId: string) {
		setPending(grantId)
		setMessage(null)
		try {
			const result = (await revokeProfileGrant({
				data: { orgSlug: props.orgSlug, grantId },
			})) as MutationResult
			setMessage(failureText(result))
			if (result.ok) await props.onRemoved?.()
		} catch (error) {
			setMessage(thrownText(error))
		} finally {
			setPending(null)
		}
	}

	return (
		<section
			aria-label="Grants"
			{...css({ '--display': 'grid', '--gap': spacing.sm })}
		>
			<h3 className={subheadClass}>What it can reach</h3>
			{props.grants.length === 0 ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					No grants. Requests as this profile reach only what is shared with it
					directly, such as packages shared with the profile on their
					Collaborators tab.
				</p>
			) : (
				<Table>
					<thead>
						<tr>
							<th scope="col">Resource</th>
							<th scope="col">Type</th>
							<th scope="col">Permissions</th>
							{removable ? (
								<th scope="col">
									<span {...css(visuallyHiddenCss)}>Actions</span>
								</th>
							) : null}
						</tr>
					</thead>
					<tbody>
						{props.grants.map((grant) => {
							const label =
								grant.label ?? labels.get(grantOptionKey(grant)) ?? null
							return (
								<tr key={grantOptionKey(grant)}>
									<td>
										{grant.href ? (
											<TextLink href={grant.href}>
												{label ?? grant.resourceId}
											</TextLink>
										) : (
											(label ?? <code>{grant.resourceId}</code>)
										)}
									</td>
									<td>{grantResourceLabel(grant.resourceType)}</td>
									<td>
										<span
											{...css({
												'--display': 'flex',
												'--flex-wrap': 'wrap',
												'--gap': spacing.xs,
											})}
										>
											{grant.permissions.map((permission) => (
												<code key={permission} className={chipClass}>
													{permission}
												</code>
											))}
										</span>
									</td>
									{removable ? (
										<td>
											{grant.grantId ? (
												<Button
													type="button"
													variant="danger"
													disabled={pending !== null}
													aria-label={`Remove ${label ?? grant.resourceId}`}
													onClick={() => void remove(grant.grantId!)}
												>
													{pending === grant.grantId ? 'Removing…' : 'Remove'}
												</Button>
											) : null}
										</td>
									) : null}
								</tr>
							)
						})}
					</tbody>
				</Table>
			)}
			{message ? (
				<AccountManagementMessage tone="error">
					{message}
				</AccountManagementMessage>
			) : null}
		</section>
	)
}

function AddProfileGrantForm(props: {
	orgSlug: string
	profile: ProfileItem
	parentName: string | null
	options: ReadonlyArray<ProfileGrantOption>
	onDone: () => Promise<unknown>
}) {
	const [selected, setSelected] = useState('')
	const [picked, setPicked] = useState<Set<string>>(() => new Set())
	const [message, setMessage] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	const option =
		props.options.find((entry) => grantOptionKey(entry) === selected) ?? null
	const held = new Map(
		props.profile.grants.map((grant) => [
			grantOptionKey(grant),
			grant.permissions,
		]),
	)

	function choose(key: string) {
		setSelected(key)
		setPicked(new Set(held.get(key) ?? []))
		setMessage(null)
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (!option) return setMessage('Pick a resource to grant.')
		const permissions = option.permissions.filter((permission) =>
			picked.has(permission),
		)
		if (permissions.length === 0)
			return setMessage('Pick at least one permission.')
		setPending(true)
		setMessage(null)
		try {
			const result = (await grantProfileAccess({
				data: {
					orgSlug: props.orgSlug,
					profileId: props.profile.id,
					grant: {
						resourceType: option.resourceType,
						resourceId: option.resourceId,
						permissions,
					},
				},
			})) as MutationResult
			if (!result.ok) return setMessage(failureText(result))
			setSelected('')
			setPicked(new Set())
			await props.onDone()
		} catch (error) {
			setMessage(thrownText(error))
		} finally {
			setPending(false)
		}
	}

	return (
		<form
			onSubmit={submit}
			noValidate
			data-testid="profile-add-grant"
			{...css({ '--display': 'grid', '--gap': spacing.sm })}
		>
			<h3 className={subheadClass}>Give access</h3>
			{props.options.length === 0 ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					{props.parentName
						? `${props.parentName} holds no grants, so this sub-profile cannot get any.`
						: 'Nothing you can grant yet.'}
				</p>
			) : (
				<>
					<Field
						label="Resource"
						description={
							props.parentName
								? `Only grants every parent profile still holds are offered. A new grant replaces this profile’s grant on that resource.`
								: 'A package, credential, or org-level permission you hold. A new grant replaces this profile’s grant on that resource.'
						}
					>
						<Select
							value={selected}
							onChange={(event) => choose(event.target.value)}
						>
							<option value="">Choose a resource</option>
							{props.options.map((entry) => (
								<option
									key={grantOptionKey(entry)}
									value={grantOptionKey(entry)}
								>
									{entry.resourceType === 'org'
										? entry.label
										: `${entry.label} (${grantResourceLabel(entry.resourceType)})`}
								</option>
							))}
						</Select>
					</Field>
					{option ? (
						<fieldset className={fieldsetClass}>
							<legend {...css(fieldLabelCss)}>Permissions</legend>
							<span
								{...css({
									'--display': 'flex',
									'--flex-wrap': 'wrap',
									'--gap': `${spacing.xs} ${spacing.md}`,
								})}
							>
								{option.permissions.map((permission) => (
									<label key={permission} className={checkLabelClass}>
										<Checkbox
											checked={picked.has(permission)}
											onChange={(event) =>
												setPicked((current) => {
													const next = new Set(current)
													if (event.target.checked) next.add(permission)
													else next.delete(permission)
													return next
												})
											}
										/>
										{permission === 'secret:read_local' ? (
											'read locally'
										) : (
											<code>{permission}</code>
										)}
									</label>
								))}
							</span>
							<span {...css(fieldDescriptionCss)}>
								Kody refuses any permission you do not hold on that resource.
							</span>
						</fieldset>
					) : null}
					<div {...css(accountActionsCss)}>
						<Button
							type="submit"
							disabled={pending || !option}
							variant="secondary"
						>
							{pending ? 'Granting…' : 'Grant access'}
						</Button>
					</div>
				</>
			)}
			{message ? (
				<AccountManagementMessage tone="error">
					{message}
				</AccountManagementMessage>
			) : null}
		</form>
	)
}

function ShortenExpiryForm(props: {
	orgSlug: string
	profile: ProfileItem
	parentLimit: string | null
	onDone: () => Promise<unknown>
}) {
	const [value, setValue] = useState(toLocalInput(props.profile.expiresAt))
	const [message, setMessage] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	const max = props.profile.effectiveExpiresAt

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const next = fromLocalInput(value)
		if (!next) return setMessage('Pick a valid date and time.')
		const problem = expiryChangeProblem({
			current: props.profile.effectiveExpiresAt,
			parentLimit: props.parentLimit,
			next,
		})
		if (problem) return setMessage(problem)
		setPending(true)
		try {
			const result = (await shortenProfileExpiry({
				data: {
					orgSlug: props.orgSlug,
					profileId: props.profile.id,
					expiresAt: next,
				},
			})) as MutationResult
			setMessage(failureText(result))
			if (result.ok) await props.onDone()
		} catch (error) {
			setMessage(thrownText(error))
		} finally {
			setPending(false)
		}
	}

	return (
		<form
			onSubmit={submit}
			noValidate
			{...css({ '--display': 'grid', '--gap': spacing.sm })}
		>
			<h3 className={subheadClass}>Expiry</h3>
			<Field
				label="Stops working at"
				description={
					<>
						Expiry only moves earlier. A later time, or clearing it, is refused
						with <code>profile_expiry_extension</code>; create a new profile for
						more time.
					</>
				}
			>
				<Input
					type="datetime-local"
					value={value}
					max={toLocalInput(max) || undefined}
					onChange={(event) => setValue(event.target.value)}
				/>
			</Field>
			<div {...css(accountActionsCss)}>
				<Button type="submit" disabled={pending} variant="secondary">
					{pending ? 'Saving…' : 'Shorten expiry'}
				</Button>
			</div>
			{message ? (
				<AccountManagementMessage tone="error">
					{message}
				</AccountManagementMessage>
			) : null}
		</form>
	)
}

function RevokeProfileButton(props: {
	orgSlug: string
	profile: ProfileItem
	descendants: number
	onDone: () => Promise<unknown>
}) {
	const [open, setOpen] = useState(false)
	const [message, setMessage] = useState<string | null>(null)
	const [pending, setPending] = useState(false)

	async function confirm() {
		setPending(true)
		try {
			const result = (await revokeProfile({
				data: { orgSlug: props.orgSlug, profileId: props.profile.id },
			})) as MutationResult
			setMessage(failureText(result))
			if (result.ok) {
				setOpen(false)
				await props.onDone()
			}
		} catch (error) {
			setMessage(thrownText(error))
		} finally {
			setPending(false)
		}
	}

	return (
		<>
			<Button type="button" variant="danger" onClick={() => setOpen(true)}>
				Revoke
			</Button>
			<Dialog
				open={open}
				onClose={() => setOpen(false)}
				role="alertdialog"
				title={`Revoke ${props.profile.name}?`}
			>
				<p {...css({ '--margin': 0 })}>
					Revoking is final and cannot be undone. Requests and tokens acting as
					this profile stop working right away
					{props.descendants
						? `, and so do its ${props.descendants} sub-profile${props.descendants === 1 ? '' : 's'}`
						: ', and so would any sub-profile below it'}
					.
				</p>
				{message ? (
					<AccountManagementMessage tone="error">
						{message}
					</AccountManagementMessage>
				) : null}
				<DialogActions>
					<Button
						type="button"
						disabled={pending}
						variant="danger"
						onClick={() => void confirm()}
					>
						{pending ? 'Revoking…' : 'Revoke for good'}
					</Button>
					<Button
						type="button"
						variant="secondary"
						onClick={() => setOpen(false)}
					>
						Cancel
					</Button>
				</DialogActions>
			</Dialog>
		</>
	)
}

const defaultTokenScopes = ['org:read', 'org:execute']

function ProfileTokens(props: {
	orgSlug: string
	profile: ProfileItem
	tokens?: Array<ProfileTokenItem>
	retryTokens?: () => void
	onChange: () => Promise<unknown>
}) {
	const { profile } = props
	const scopeChoices = useMemo(
		() =>
			[
				...new Set([
					...defaultTokenScopes,
					...profile.grants.flatMap((grant) => grant.permissions),
				]),
			].sort(),
		[profile.grants],
	)
	const [name, setName] = useState(profile.name)
	const [lifetime, setLifetime] = useState<'short' | 'long'>('short')
	const [scopes, setScopes] = useState<Set<string>>(() => new Set(scopeChoices))
	const [secret, setSecret] = useState<string | null>(null)
	const [message, setMessage] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	async function mint(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (!scopes.size) return setMessage('Pick at least one scope.')
		setPending(true)
		setMessage(null)
		try {
			const result = (await createProfileToken({
				data: {
					orgSlug: props.orgSlug,
					profileId: profile.id,
					name: name.trim() || profile.name,
					scopes: [...scopes],
					lifetime,
				},
			})) as MutationResult
			if (result.ok && typeof result.token === 'string') {
				setSecret(result.token)
				await props.onChange()
			} else setMessage(failureText(result))
		} catch (error) {
			setMessage(thrownText(error))
		} finally {
			setPending(false)
		}
	}

	async function revoke(tokenId: string) {
		try {
			const result = (await revokeProfileToken({
				data: { orgSlug: props.orgSlug, tokenId },
			})) as MutationResult
			setMessage(failureText(result))
			if (result.ok) await props.onChange()
		} catch (error) {
			setMessage(thrownText(error))
		}
	}

	return (
		<section
			aria-label="Profile tokens"
			{...css({ '--display': 'grid', '--gap': spacing.sm })}
		>
			<h3 className={subheadClass}>Tokens</h3>
			{props.tokens === undefined ? (
				props.retryTokens ? (
					<Button onClick={props.retryTokens}>Retry loading tokens</Button>
				) : (
					<p role="status">Loading tokens…</p>
				)
			) : props.tokens.length === 0 ? (
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					No tokens act as this profile yet.
				</p>
			) : (
				<Table data-testid="profile-tokens">
					<thead>
						<tr>
							<th scope="col">Name</th>
							<th scope="col">Status</th>
							<th scope="col">Expires</th>
							<th scope="col">
								<span
									{...css({
										'--position': 'absolute',
										'--width': '1px',
										'--height': '1px',
										'--overflow': 'hidden',
										'--clip': 'rect(0 0 0 0)',
									})}
								>
									Actions
								</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{props.tokens.map((token) => (
							<tr key={token.id}>
								<td>{token.name}</td>
								<td>{token.status}</td>
								<td>
									<TimestampValue
										value={token.status === 'active' ? token.expiresAt : null}
									/>
								</td>
								<td>
									{token.status === 'active' ? (
										<Button
											type="button"
											variant="danger"
											onClick={() => void revoke(token.id)}
											aria-label={`Revoke token ${token.name}`}
										>
											Revoke
										</Button>
									) : null}
								</td>
							</tr>
						))}
					</tbody>
				</Table>
			)}
			{secret ? (
				<div
					role="status"
					{...css(secretCss)}
					data-testid="profile-token-secret"
				>
					<strong>Copy this token now. Kody will not show it again.</strong>
					<code {...css({ '--overflow-wrap': 'anywhere' })}>{secret}</code>
					<div {...css(accountActionsCss)}>
						<CopyTextButton
							value={secret}
							variant="secondary"
							idleLabel="Copy token"
						/>
						<Button
							type="button"
							variant="secondary"
							onClick={() => setSecret(null)}
						>
							Done
						</Button>
					</div>
				</div>
			) : profile.status === 'active' ? (
				<form
					onSubmit={mint}
					noValidate
					{...css({ '--display': 'grid', '--gap': spacing.sm })}
				>
					<Field label="Token name">
						<Input
							value={name}
							maxLength={100}
							onChange={(event) => setName(event.target.value)}
						/>
					</Field>
					<Field
						label="Lifetime"
						description="Never outlives the profile chain’s expiry."
					>
						<Select
							value={lifetime}
							onChange={(event) =>
								setLifetime(event.target.value === 'long' ? 'long' : 'short')
							}
						>
							<option value="short">Short: 1 hour idle, 24 hours max</option>
							<option value="long">Long: 14 days idle, 3 months max</option>
						</Select>
					</Field>
					<fieldset className={fieldsetClass}>
						<legend {...css(fieldLabelCss)}>Scopes</legend>
						{scopeChoices.map((scope) => (
							<label key={scope} className={checkLabelClass}>
								<Checkbox
									checked={scopes.has(scope)}
									onChange={(event) =>
										setScopes((current) => {
											const next = new Set(current)
											if (event.target.checked) next.add(scope)
											else next.delete(scope)
											return next
										})
									}
								/>
								<code>{scope}</code>
							</label>
						))}
					</fieldset>
					<div {...css(accountActionsCss)}>
						<Button type="submit" disabled={pending} variant="secondary">
							{pending ? 'Creating…' : 'Create profile token'}
						</Button>
					</div>
				</form>
			) : null}
			{message ? (
				<AccountManagementMessage tone="error">
					{message}
				</AccountManagementMessage>
			) : null}
		</section>
	)
}

function thrownText(error: unknown) {
	return error instanceof Error && error.message
		? error.message
		: 'Something went wrong.'
}

function CreateProfilePanel(props: {
	orgSlug: string
	parent: ProfileItem | null
	grantOptions: Array<ProfileGrantOption>
	onCancel: () => void
	onCreated: (id: string | null) => void
}) {
	const { parent } = props
	const refresh = useRefreshProfilesPage()
	const [name, setName] = useState('')
	const [expiry, setExpiry] = useState('')
	const [picked, setPicked] = useState<Map<string, Set<string>>>(
		() => new Map(),
	)
	const [message, setMessage] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	const limit = parent?.effectiveExpiresAt ?? null

	function keyOf(option: ProfileGrantOption) {
		return `${option.resourceType}:${option.resourceId}`
	}
	function togglePermission(
		option: ProfileGrantOption,
		permission: string,
		on: boolean,
	) {
		setPicked((current) => {
			const next = new Map(current)
			const set = new Set(next.get(keyOf(option)) ?? [])
			if (on) set.add(permission)
			else set.delete(permission)
			if (set.size) next.set(keyOf(option), set)
			else next.delete(keyOf(option))
			return next
		})
	}

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const trimmed = name.trim()
		if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(trimmed))
			return setMessage(
				'Use lowercase letters, digits, and dashes, starting with a letter or digit.',
			)
		let expiresAt: string | null = null
		if (expiry) {
			expiresAt = fromLocalInput(expiry)
			const problem = expiresAt
				? expiryChangeProblem({
						current: null,
						parentLimit: limit,
						next: expiresAt,
					})
				: 'Pick a valid date and time.'
			if (problem) return setMessage(problem)
		}
		const grants = props.grantOptions.flatMap((option) => {
			const permissions = [...(picked.get(keyOf(option)) ?? [])]
			return permissions.length
				? [
						{
							resourceType: option.resourceType,
							resourceId: option.resourceId,
							permissions,
						},
					]
				: []
		})
		setPending(true)
		setMessage(null)
		try {
			const result = (await createProfile({
				data: {
					orgSlug: props.orgSlug,
					name: trimmed,
					parentProfileId: parent?.id ?? null,
					expiresAt,
					grants,
				},
			})) as MutationResult
			if (!result.ok) return setMessage(failureText(result))
			props.onCreated(
				typeof result.profileId === 'string' ? result.profileId : null,
			)
			await refresh()
		} catch (error) {
			setMessage(thrownText(error))
		} finally {
			setPending(false)
		}
	}

	return (
		<AccountManagementPanel
			asForm
			onSubmit={submit}
			title={parent ? `New sub-profile under ${parent.name}` : 'New profile'}
			description={
				parent
					? `It sits at level ${parent.depth + 1} of ${profileTreeMaxDepth} and can only hold what ${parent.chain.map((link) => link.name).join(' › ')} holds.`
					: 'A top-level profile for one agent or bot. Each grant must be one you hold now.'
			}
		>
			<div
				data-testid="profile-create"
				{...css({ '--display': 'grid', '--gap': spacing.md })}
			>
				<Field
					label="Name"
					description="Lowercase letters, digits, and dashes. Unique among your profiles under the same parent."
				>
					<Input
						name="name"
						required
						autoFocus
						value={name}
						maxLength={63}
						placeholder="release-bot"
						onChange={(event) => setName(event.target.value.toLowerCase())}
					/>
				</Field>
				<Field
					label="Expires (optional)"
					description={
						<>
							{limit
								? 'Leave empty to inherit the parent chain’s expiry. It can never be later than that.'
								: 'Leave empty for no expiry. You can shorten it later, never extend it.'}
						</>
					}
				>
					<Input
						type="datetime-local"
						value={expiry}
						max={toLocalInput(limit) || undefined}
						onChange={(event) => setExpiry(event.target.value)}
					/>
				</Field>
				<fieldset className={fieldsetClass}>
					<legend {...css(fieldLabelCss)}>Grants</legend>
					{props.grantOptions.length === 0 ? (
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							{parent
								? `${parent.name} holds no grants, so this sub-profile cannot hold any either.`
								: 'Nothing to grant yet. You can still create the profile and share packages with it later.'}
						</p>
					) : (
						props.grantOptions.map((option) => (
							<div key={keyOf(option)} className={grantOptionClass}>
								<span
									{...css({ '--font-weight': typography.fontWeight.semibold })}
								>
									{option.label}{' '}
									<span
										{...css({
											'--color': colors.textMuted,
											'--font-weight': 'normal',
										})}
									>
										{grantResourceLabel(option.resourceType)}
									</span>
								</span>
								<span
									{...css({
										'--display': 'flex',
										'--flex-wrap': 'wrap',
										'--gap': `${spacing.xs} ${spacing.md}`,
									})}
								>
									{option.permissions.map((permission) => (
										<label key={permission} className={checkLabelClass}>
											<Checkbox
												checked={
													picked.get(keyOf(option))?.has(permission) ?? false
												}
												onChange={(event) =>
													togglePermission(
														option,
														permission,
														event.target.checked,
													)
												}
											/>
											{permission === 'secret:read_local' ? (
												'read locally'
											) : (
												<code>{permission}</code>
											)}
										</label>
									))}
								</span>
							</div>
						))
					)}
					<span {...css(fieldDescriptionCss)}>
						{parent
							? 'Only grants every parent still holds are offered. Kody checks again when you save.'
							: 'Kody refuses any permission you do not hold on that resource.'}
					</span>
				</fieldset>
				{message ? (
					<AccountManagementMessage tone="error">
						{message}
					</AccountManagementMessage>
				) : null}
				<div {...css(accountActionsCss)}>
					<Button type="submit" disabled={pending} variant="primary">
						{pending
							? 'Creating…'
							: parent
								? 'Create sub-profile'
								: 'Create profile'}
					</Button>
					<Button type="button" variant="secondary" onClick={props.onCancel}>
						Cancel
					</Button>
				</div>
			</div>
		</AccountManagementPanel>
	)
}

function AgentHints(props: {
	orgSlug: string
	personalOrg: boolean
	profileId?: string
}) {
	const hints = profileAgentHints(props)
	return (
		<details {...css(hintsCss)} data-testid="profiles-agent-hints">
			<summary
				{...css({
					'--cursor': 'pointer',
					'--font-weight': typography.fontWeight.semibold,
				})}
			>
				Do this from an agent (MCP or CLI)
			</summary>
			<p
				{...css({
					'--margin': `${spacing.sm} 0 0`,
					'--color': colors.textMuted,
				})}
			>
				Every action here is the same capability agents call. Through Kody MCP{' '}
				<code>execute</code>:
			</p>
			<pre className={preClass}>{hints.mcp.join('\n')}</pre>
			<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
				Or with <code>npx @kodycodes/cli</code>:
			</p>
			<pre className={preClass}>{hints.cli.join('\n')}</pre>
		</details>
	)
}

const layoutCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.lg,
	'--grid-template-columns': 'repeat(auto-fit, minmax(min(22rem, 100%), 1fr))',
	'--align-items': 'start',
}

const [, segmentedCss] = css.compose({
	includes: [controlCorners],
	'--display': 'inline-flex',
	'--gap': 'var(--space_xs)',
	'--padding': 'var(--space_xs)',
	'--border': '1px solid var(--color_border)',
	'--width': 'fit-content',
})()

const segment = css.compose({
	includes: [compactCorners],
	'--padding': 'var(--space_xs) var(--space_md)',
	'--text-decoration': 'none',
	'--font-size': 'var(--size_sm)',
	variants: {
		active: {
			true: {
				'--color': 'var(--color_on-primary)',
				'--background-color': 'var(--color_primary)',
			},
			false: {
				'--color': 'var(--color_text)',
				'--background-color': 'transparent',
			},
		},
	},
})

function segmentProps(active: boolean) {
	const [className, style] = segment({ active })
	return { className, style }
}

const treeCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.xs,
}

const [groupClass] = css.compose({
	'--list-style': 'none',
	'--margin': 'var(--space_xs) 0 0 var(--space_md)',
	'--padding': '0 0 0 var(--space_md)',
	'--border-inline-start': '1px solid var(--color_border)',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()

const [treeItemClass] = css.compose({
	'--position': 'relative',
	'--outline': 'none',
	'--{ul[role="group"]>&::before}_content': '""',
	'--{ul[role="group"]>&::before}_position': 'absolute',
	'--{ul[role="group"]>&::before}_inset-inline-start': '-0.9rem',
	'--{ul[role="group"]>&::before}_top': '1.05rem',
	'--{ul[role="group"]>&::before}_width': '0.8rem',
	'--{ul[role="group"]>&::before}_border-top': '1px solid var(--color_border)',
	'--{&:focus-visible>div}_outline': '2px solid var(--color_primary)',
	'--{&:focus-visible>div}_outline-offset': '1px',
})()

function rowCss(selected: boolean, inactive: boolean): TokenamiProperties {
	return {
		'--display': 'flex',
		'--align-items': 'center',
		'--gap': spacing.sm,
		'--min-height': '2.1rem',
		'--padding': `${spacing.xs} ${spacing.sm}`,
		'--border-radius': radius.md,
		'--cursor': 'pointer',
		'--border': `1px solid ${selected ? colors.primary : 'transparent'}`,
		'--background-color': selected ? colors.primarySoftest : 'transparent',
		'--opacity': inactive ? 0.72 : 1,
		'--{&[data-parent-inactive]}_border-style': 'dashed',
		'--{&[data-parent-inactive]}_border-color': selected
			? colors.primary
			: colors.border,
		'--hover_background-color': colors.primarySoftest,
	}
}

const [toggleClass] = css.compose({
	'--width': '1rem',
	'--flex-shrink': 0,
	'--text-align': 'center',
	'--color': 'var(--color_text-muted)',
})()

const [rowMetaClass] = css.compose({
	'--margin-inline-start': 'auto',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_xs)',
	'--white-space': 'nowrap',
})()

const chainCss: TokenamiProperties = {
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
}

const [subheadClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_base)',
})()

const [chipClass] = css.compose({
	'--font-size': 'var(--size_xs)',
	'--padding': '0.05rem var(--space_xs)',
	'--border-radius': 'var(--radius_sm)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
})()

const [fieldsetClass] = css.compose({
	'--border': '1px solid var(--color_border)',
	'--border-radius': 'var(--radius_md)',
	'--padding': 'var(--space_sm) var(--space_md)',
	'--margin': 0,
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
})()

const [grantOptionClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--padding-bottom': 'var(--space_sm)',
	'--border-bottom': '1px solid var(--color_border-subtle)',
})()

const [checkLabelClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_xs)',
	'--font-size': 'var(--size_sm)',
})()

const secretCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.warning}`,
	'--background-color': `color-mix(in srgb, ${colors.warning} 10%, transparent)`,
}

const hintsCss: TokenamiProperties = {
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.md,
	'--padding': `${spacing.md} ${spacing.md}`,
	'--display': 'grid',
	'--gap': spacing.sm,
}

const [preClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_sm) var(--space_md)',
	'--border-radius': 'var(--radius_sm)',
	'--background-color': 'var(--color_background)',
	'--border': '1px solid var(--color_border)',
	'--overflow-x': 'auto',
	'--font-size': 'var(--size_xs)',
})()
