/** @jsxImportSource @emotion/react */
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import type { ContextAction } from '../components/context-menu-surface.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import {
	emailMessageViewLabel,
	emailMessageViewValues,
	type EmailClassification,
} from '#universal/email-message-view.ts'

export function EmailTriageBadges({
	classification,
	classificationReason,
	archivedAt,
}: {
	classification: EmailClassification
	classificationReason: string | null
	archivedAt: string | null
}) {
	return (
		<>
			{classification === 'quarantined' ? (
				<Badge title={classificationReason ?? 'Quarantined'} tone="danger">
					Quarantined
				</Badge>
			) : null}
			{classification === 'spam' ? (
				<Badge title={classificationReason ?? 'Spam'} tone="danger">
					Spam
				</Badge>
			) : null}
			{archivedAt ? (
				<Badge title={`Archived ${archivedAt}`}>Archived</Badge>
			) : null}
		</>
	)
}

export const emailViewOptions = emailMessageViewValues.map((view) => (
	<option key={view} value={view}>
		{emailMessageViewLabel(view)}
	</option>
))

export type EmailTriage = {
	classification?: EmailClassification
	archived?: boolean
}

export function triageNotice(input: EmailTriage) {
	if (input.classification === 'spam') return 'Marked as spam.'
	if (input.classification === 'accepted') return 'Marked as not spam.'
	if (input.classification === 'quarantined') return 'Quarantined.'
	return input.archived ? 'Archived.' : 'Unarchived.'
}

/** One toast per message, so a newer action can retire an older Undo. */
export function triageToastId(messageId: string) {
	return `email-triage:${messageId}`
}

/** The row menu for one listed message. Only received mail can be triaged. */
export function emailRowActions(input: {
	message: {
		direction: string
		classification: EmailClassification
		archived_at: string | null
	}
	disabled: boolean
	triage: (next: EmailTriage, undo: EmailTriage) => void | Promise<void>
	requestDelete: () => void
}): Array<ContextAction> {
	const { disabled, triage } = input
	const { classification } = input.message
	const archived = Boolean(input.message.archived_at)
	const actions: Array<ContextAction> = []
	if (input.message.direction === 'inbound') {
		actions.push({
			id: 'archive',
			label: archived ? 'Unarchive' : 'Archive',
			disabled,
			run: () => triage({ archived: !archived }, { archived }),
		})
		if (classification !== 'accepted')
			actions.push({
				id: 'not-spam',
				label: 'Not spam',
				disabled,
				run: () => triage({ classification: 'accepted' }, { classification }),
			})
		if (classification !== 'spam')
			actions.push({
				id: 'spam',
				label: 'Mark as spam',
				disabled,
				run: () => triage({ classification: 'spam' }, { classification }),
			})
	}
	actions.push({
		id: 'delete',
		label: 'Delete…',
		danger: true,
		disabled,
		run: input.requestDelete,
	})
	return actions
}

export type EmailDeleteRequest = { id: string; subject: string }

export function EmailDeleteDialog({
	request,
	disabled,
	onClose,
	onDelete,
}: {
	request: EmailDeleteRequest | null
	disabled: boolean
	onClose: () => void
	onDelete: (messageId: string) => void
}) {
	return (
		<Dialog
			open={request !== null}
			onClose={onClose}
			role="alertdialog"
			title="Delete this message?"
			description={`"${request?.subject ?? ''}" will be permanently deleted.`}
		>
			<DialogActions>
				<Button type="button" variant="secondary" onClick={onClose}>
					Cancel
				</Button>
				<Button
					type="button"
					variant="danger"
					disabled={disabled}
					onClick={() => {
						if (request) onDelete(request.id)
					}}
				>
					Delete
				</Button>
			</DialogActions>
		</Dialog>
	)
}
