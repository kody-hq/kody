import { css } from '@tokenami/css'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import {
	addAdminReservedUsernames,
	removeAdminReservedUsernames,
} from '#start/server/admin-mutations'
import type { AdminReservedUsernamesLoaderData } from '#universal/loader-data.ts'
import { cardCss, descriptionCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AdminPageHeader,
	IdValue,
} from './account-management-components.tsx'
import { Input, Textarea } from '../components/input.tsx'
type ActionState = 'idle' | 'adding' | 'removing'
const builtInPreviewCount = 60

export function AdminReservedUsernamesPage(props: {
	payload: AdminReservedUsernamesLoaderData
	currentHref: string
}) {
	const { builtIn, added, removed, conflicts } = props.payload
	const captureSubmitter = useSubmitterScope()
	const invalidate = usePageInvalidation(['loadAdminReservedUsernames'])
	const addMutation = useMutation({
		gcTime: 0,
		mutationFn: addAdminReservedUsernames,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const removeMutation = useMutation({
		gcTime: 0,
		mutationFn: removeAdminReservedUsernames,
		onMutate: () => invalidate,
		onSettled: (_data, _error, _input, reconcile) => reconcile?.(),
	})
	const [builtInQuery, setBuiltInQuery] = useState('')
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const actionState: ActionState = addMutation.isPending
		? 'adding'
		: removeMutation.isPending
			? 'removing'
			: 'idle'

	async function submitAdminAction(
		submit: () => Promise<unknown>,
		nextState: 'adding' | 'removing',
	) {
		if (actionState !== 'idle') return false
		const isCurrent = captureSubmitter()
		setFeedback(createUiFeedback(null, 'info'))
		try {
			await submit()
			if (!isCurrent()) return false
			setFeedback(
				createUiFeedback(
					nextState === 'adding'
						? 'Reserved usernames updated.'
						: 'Reserved username removed.',
					'info',
				),
			)
			return true
		} catch (error) {
			if (!isCurrent()) return false
			setFeedback(
				createUiFeedback(
					error instanceof Error
						? error.message
						: 'Unable to update reserved usernames.',
					'error',
				),
			)
			return false
		}
	}
	async function handleAddSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (!(event.currentTarget instanceof HTMLFormElement)) return
		const form = event.currentTarget
		const formData = new FormData(form)
		const saved = await submitAdminAction(
			() =>
				addMutation.mutateAsync({
					data: {
						usernames: [String(formData.get('usernames') ?? '')],
					},
				}),
			'adding',
		)
		if (saved) form.reset()
	}
	const currentHref = props.currentHref
	const pending = false
	const status: string = 'ready'
	const isMutating = actionState !== 'idle'
	const [showAllBuiltIn, setShowAllBuiltIn] = useState(false)
	const normalizedQuery = builtInQuery.trim().toLowerCase()
	const matchingBuiltIn = normalizedQuery
		? builtIn.filter((name) => name.includes(normalizedQuery))
		: builtIn
	const visibleBuiltIn = showAllBuiltIn
		? matchingBuiltIn
		: matchingBuiltIn.slice(0, builtInPreviewCount)
	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={pending}
		>
			<AdminPageHeader
				title="Reserved usernames"
				description="Usernames become {username}.kody.run subdomains and {username}@ mail locals. Built-in names stay locked unless explicitly unreserved; system-email locals and kody-prefixed names cannot be unreserved."
				currentHref={currentHref}
			/>
			{status === 'loading' ? (
				<LoadingIndicator label="Loading reserved usernames…" />
			) : null}
			{message ? (
				<AccountManagementMessage tone={messageTone}>
					{message}
				</AccountManagementMessage>
			) : null}
			<AccountManagementPanel
				title="Add reserved names"
				description="Enter one or more DNS-safe labels, separated by commas or new lines."
				asForm
				onSubmit={handleAddSubmit}
			>
				<Field label="Usernames">
					<Textarea
						name="usernames"
						rows={4}
						placeholder="autodiscover, mta-sts"
						disabled={isMutating}
					/>
				</Field>
				<Button
					type="submit"
					disabled={isMutating}
					variant="primary"
					{...css({ '--justify-self': 'start' })}
				>
					{actionState === 'adding' ? 'Adding…' : 'Add'}
				</Button>
			</AccountManagementPanel>
			<section {...css(cardCss)}>
				<h2
					{...css({
						'--font-size': typography.fontSize.lg,
						'--font-weight': typography.fontWeight.semibold,
						'--margin': 0,
					})}
				>
					Conflicts
				</h2>
				<p {...css(descriptionCss)}>
					Registered accounts whose username is in the effective reserved set.
					Resolve these in production before expanding the built-in list.
				</p>
				{status === 'ready' && conflicts.length === 0 ? (
					<p {...css({ '--color': colors.textMuted, '--margin': 0 })}>
						No registered usernames collide with the effective reserved set.
					</p>
				) : null}
				<div
					{...css({
						'--display': 'grid',
						'--grid-template-columns': 'minmax(0, 1fr)',
						'--gap': spacing.sm,
					})}
				>
					{conflicts.map((conflict) => (
						<div
							key={conflict.stableUserId}
							{...css({
								'--display': 'flex',
								'--justify-content': 'space-between',
								'--gap': spacing.md,
								'--flex-wrap': 'wrap',
								'--min-width': '0',
								'--{&>*}_min-width': '0',
								'--{&>*}_max-width': '100%',
							})}
						>
							<strong>{conflict.username}</strong>
							<IdValue value={conflict.stableUserId} label="stable user id" />
						</div>
					))}
				</div>
			</section>
			<section {...css(cardCss)}>
				<h2
					{...css({
						'--font-size': typography.fontSize.lg,
						'--font-weight': typography.fontWeight.semibold,
						'--margin': 0,
					})}
				>
					Custom additions
				</h2>
				<p {...css(descriptionCss)}>
					Runtime names stored in platform KV. Removing one makes it available
					again.
				</p>
				{status === 'ready' && added.length === 0 ? (
					<p {...css({ '--color': colors.textMuted, '--margin': 0 })}>
						No custom reserved usernames.
					</p>
				) : null}
				<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					{added.map((username) => (
						<div
							key={username}
							{...css({
								'--display': 'flex',
								'--justify-content': 'space-between',
								'--align-items': 'center',
								'--gap': spacing.md,
							})}
						>
							<code>{username}</code>
							<Button
								type="button"
								disabled={isMutating}
								onClick={() =>
									void submitAdminAction(
										() =>
											removeMutation.mutateAsync({
												data: {
													usernames: [username],
												},
											}),
										'removing',
									)
								}
								variant="secondary"
							>
								{actionState === 'removing' ? 'Removing…' : 'Remove'}
							</Button>
						</div>
					))}
				</div>
			</section>
			<section {...css(cardCss)}>
				<h2
					{...css({
						'--font-size': typography.fontSize.lg,
						'--font-weight': typography.fontWeight.semibold,
						'--margin': 0,
					})}
				>
					Unreserved built-ins
				</h2>
				<p {...css(descriptionCss)}>
					Built-in names that operators have explicitly made available. Restore
					puts them back on the reserved list.
				</p>
				{status === 'ready' && removed.length === 0 ? (
					<p {...css({ '--color': colors.textMuted, '--margin': 0 })}>
						No built-in names are currently unreserved.
					</p>
				) : null}
				<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					{removed.map((username) => (
						<div
							key={username}
							{...css({
								'--display': 'flex',
								'--justify-content': 'space-between',
								'--align-items': 'center',
								'--gap': spacing.md,
							})}
						>
							<code>{username}</code>
							<Button
								type="button"
								disabled={isMutating}
								onClick={() =>
									void submitAdminAction(
										() =>
											addMutation.mutateAsync({
												data: {
													usernames: [username],
												},
											}),
										'adding',
									)
								}
								variant="primary"
							>
								Restore
							</Button>
						</div>
					))}
				</div>
			</section>
			<section {...css(cardCss)}>
				<h2
					{...css({
						'--font-size': typography.fontSize.lg,
						'--font-weight': typography.fontWeight.semibold,
						'--margin': 0,
					})}
				>
					Built-in names
				</h2>
				<p {...css(descriptionCss)}>
					Code-defined denylist. Search to filter. These stay reserved unless
					moved to Unreserved built-ins.
				</p>
				<Field label="Search">
					<Input
						type="text"
						role="searchbox"
						inputMode="search"
						autoComplete="off"
						placeholder="autodiscover"
						onInput={(event) => {
							if (!(event.currentTarget instanceof HTMLInputElement)) return
							setBuiltInQuery(event.currentTarget.value)
						}}
					/>
				</Field>
				<p {...css({ '--color': colors.textMuted, '--margin': 0 })}>
					{matchingBuiltIn.length} of {builtIn.length} names
				</p>
				<ul
					{...css({
						'--display': 'grid',
						'--grid-template-columns': 'repeat(4, minmax(0, 1fr))',
						'--gap': spacing.sm,
						'--list-style': 'none',
						'--margin': 0,
						'--padding': 0,
						'--between-640-1024_grid-template-columns':
							'repeat(2, minmax(0, 1fr))',
						'--mobile_grid-template-columns': 'minmax(0, 1fr)',
					})}
				>
					{visibleBuiltIn.map((username) => (
						<li key={username}>
							<code>{username}</code>
						</li>
					))}
				</ul>
				{matchingBuiltIn.length > builtInPreviewCount ? (
					<div>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							aria-expanded={showAllBuiltIn}
							onClick={() => setShowAllBuiltIn((value) => !value)}
						>
							{showAllBuiltIn
								? 'Show fewer'
								: `Show all (${matchingBuiltIn.length})`}
						</Button>
					</div>
				) : null}
			</section>
		</AccountManagementShell>
	)
}
