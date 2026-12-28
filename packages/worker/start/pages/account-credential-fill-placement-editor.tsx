/** @jsxImportSource @emotion/react */

import { useCredentialFragment } from './credential-presentation.tsx'
import { Button } from '../components/button.tsx'
import { css } from '@emotion/react'
import { useState, type FormEvent } from 'react'
import {
	defaultFillPlacementDraft,
	type FillPlacementDraft,
	fillPlacementDraftFromView,
	fillPlacementViewFromDraft,
	formatFillPlacementSummary,
	type CredentialFillPlacementView,
} from '#universal/credential-fill-placement.ts'
import { fillPlacementAnchor } from '#universal/credential-placement-approval.ts'
import { saveCredentialPlacement } from '#start/server/credential-placement'
import { useCredentialMutation } from '../credential-mutation.ts'
import { CredentialFillPlacementFields } from './credential-fill-placement-fields.tsx'
import { accountActionsCss } from './account-management-components.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	noTemporaryChange,
	temporaryChangeExpiresAt,
	type TemporaryGrantView,
} from '#universal/temporary-change.ts'
import {
	ReservedMessage,
	TemporaryChangeField,
	TemporaryGrantsNote,
} from './temporary-change-field.tsx'

type Props = {
	credentialId: string
	placement: CredentialFillPlacementView | null
	orgSlug: string
	/** Keys can take a change that expires. */
	allowExpiration?: boolean
	temporaryGrants?: ReadonlyArray<TemporaryGrantView>
}

const summaryCss = css({
	margin: 0,
	fontFamily: 'monospace',
	fontSize: typography.fontSize.sm,
	overflowWrap: 'anywhere',
	color: colors.text,
})

export function CredentialFillPlacementEditor(props: Props) {
	const anchored = useCredentialFragment() === fillPlacementAnchor
	const [editingState, setEditing] = useState<boolean | null>(null)
	const [draftState, setDraft] = useState<FillPlacementDraft | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [expiration, setExpiration] = useState(noTemporaryChange)
	const [saved, setSaved] = useState<{
		placement: CredentialFillPlacementView | null
		from: CredentialFillPlacementView | null
	} | null>(null)
	// The saved value only covers the gap until fresh data arrives. Once it
	// does, drop it, so a placement that later expires back is shown as stored.
	const stale =
		saved !== null &&
		JSON.stringify(saved.from) !== JSON.stringify(props.placement)
	if (stale) setSaved(null)
	const placement = saved && !stale ? saved.placement : props.placement
	const editing = editingState ?? anchored
	const draft =
		draftState ??
		(editing
			? fillPlacementDraftFromView(placement)
			: defaultFillPlacementDraft())
	const mutation = useCredentialMutation(
		{ orgSlug: props.orgSlug },
		(next: {
			placement: CredentialFillPlacementView | null
			expiresAt: string | null
		}) =>
			saveCredentialPlacement({
				data: {
					orgSlug: props.orgSlug,
					credentialId: props.credentialId,
					placement: next.placement,
					expiresAt: next.expiresAt,
				},
			}),
	)
	const saving = mutation.isPending
	function startEditing() {
		setEditing(true)
		setDraft(fillPlacementDraftFromView(placement))
		setExpiration(noTemporaryChange)
		setError(null)
	}
	function cancel() {
		setEditing(false)
		setError(null)
	}
	async function onSave(event: FormEvent) {
		event.preventDefault()
		setError(null)
		try {
			const next = fillPlacementViewFromDraft(draft)
			if (
				next === null &&
				!(draft.headers && draft.query && draft.path && draft.body)
			) {
				setError('Choose at least one request part.')
				return
			}
			const result = await mutation.mutateAsync({
				placement: next,
				expiresAt: props.allowExpiration
					? temporaryChangeExpiresAt(expiration)
					: null,
			})
			setSaved({ placement: result.placement, from: props.placement })
			setEditing(false)
		} catch (caught) {
			setError(
				caught instanceof Error ? caught.message : 'Unable to save placement.',
			)
		}
	}
	if (!editing) {
		return (
			<div css={css({ display: 'grid', gap: spacing.sm })}>
				<code css={summaryCss}>{formatFillPlacementSummary(placement)}</code>
				<TemporaryGrantsNote
					grants={props.temporaryGrants}
					dimension="placement"
				/>
				<div css={accountActionsCss}>
					<Button
						type="button"
						size="sm"
						variant="secondary"
						onClick={startEditing}
					>
						Edit fill placement
					</Button>
				</div>
			</div>
		)
	}
	return (
		<form
			onSubmit={(event) => {
				void onSave(event)
			}}
			css={css({ display: 'grid', gap: spacing.sm })}
		>
			<CredentialFillPlacementFields
				draft={draft}
				onChange={setDraft}
				disabled={saving}
				hideLegend
			/>
			{props.allowExpiration ? (
				<TemporaryChangeField
					draft={expiration}
					onChange={setExpiration}
					disabled={saving}
					subject="request parts"
				/>
			) : null}
			<ReservedMessage error={error} />
			<div css={accountActionsCss}>
				<Button
					type="submit"
					disabled={saving}
					variant="primary"
					pending={saving}
					pendingLabel="Saving…"
				>
					Save
				</Button>
				<Button
					type="button"
					disabled={saving}
					variant="secondary"
					onClick={cancel}
				>
					Cancel
				</Button>
			</div>
		</form>
	)
}
