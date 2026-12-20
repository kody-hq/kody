import { css } from '@tokenami/css'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { useState, type FormEvent } from 'react'
import { parkInviteHandoff, useInviteHandoff } from '../use-invite-handoff.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { TextLink } from '../components/text-link.tsx'
import { DetailParts } from '../components/detail-parts.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import {
	AccountManagementPanel,
	accountActionsCss,
	accountDisclosureCss,
} from './account-management-components.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	type PackageCollaboratorInviteCreated,
	type PackageCollaboratorInviteView,
	type PackageCollaboratorPermission,
	type PackageCollaboratorPreset,
	type PackageCollaboratorsChange,
	type PackageCollaboratorsView,
	type PackageCollaboratorsWriteResult,
	packageCollaboratorInvitePresetExplanation,
	packageCollaboratorInviteeLabel,
	packageCollaboratorPresetLabel,
	packageCollaboratorPresets,
} from '#universal/package-collaborators.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	AdvancedPermissionsField,
	formCss,
	iconWellCss,
	listCss,
	mutedCopyCss,
	rowActionsCss,
	rowCss,
	rowDetailCss,
	rowNameCss,
	rowTextCss,
	presetOrPermissions,
} from './package-collaborators-parts.tsx'
import { Input } from '../components/input.tsx'
import { Radio } from '../components/choice-controls.tsx'

type PostChange = (
	key: string,
	change: PackageCollaboratorsChange,
	success: string,
	onSaved?: (result: PackageCollaboratorsWriteResult) => void,
) => Promise<PackageCollaboratorsWriteResult | null>

/**
 * One-time invite messages stay local to the submitted actor and package
 * (`handoffKey`), including an invite that settles after navigating away.
 */
export function PackageCollaboratorInvites({
	view,
	busyKey,
	postChange,
	handoffKey,
}: {
	view: PackageCollaboratorsView
	busyKey: string | null
	postChange: PostChange
	handoffKey: string
}) {
	const [invitee, setInvitee] = useState('')
	const [preset, setPreset] = useState<PackageCollaboratorPreset>('use')
	const [permissions, setPermissions] = useState<
		Array<PackageCollaboratorPermission>
	>([])
	const [created, setCreated] =
		useInviteHandoff<PackageCollaboratorInviteCreated>(view.invites, handoffKey)
	const [confirmed, setConfirmed] = useState<string | null>(null)
	const busy = busyKey !== null
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		// Failed attempts must preserve the previous unrecoverable handoff.
		const result = await postChange(
			'invite',
			{
				intent: 'invite',
				invitee: invitee.trim(),
				...presetOrPermissions(preset, permissions),
			},
			'Invite created.',
			(saved) => {
				if (saved.invite) parkInviteHandoff(handoffKey, saved.invite)
			},
		)
		if (result?.invite) {
			setInvitee('')
			setPreset('use')
			setPermissions([])
			setCreated(result.invite)
		}
	}
	async function revoke(invite: PackageCollaboratorInviteView) {
		if (confirmed !== invite.id) {
			setConfirmed(invite.id)
			return
		}
		const result = await postChange(
			`revoke-invite:${invite.id}`,
			{ intent: 'revoke-invite', inviteId: invite.id },
			`Revoked the invite for ${packageCollaboratorInviteeLabel(invite)}.`,
		)
		if (result) {
			setConfirmed(null)
			setCreated((current) => (current?.id === invite.id ? null : current))
		}
	}
	return (
		<>
			<AccountManagementPanel
				title="Invite a collaborator"
				description="Share this one package with someone outside your account. They get only this package, not your other packages or your credentials. Runs they start count toward your usage."
			>
				<form
					data-testid="package-collaborators-invite"
					{...css(formCss)}
					onSubmit={(event) => void submit(event)}
				>
					<Field
						label="Email or username"
						description="They need a Kody account with this email or username to accept."
					>
						<Input
							value={invitee}
							required
							autoComplete="off"
							placeholder="jesse@example.com or @jesse"
							onChange={(event) => setInvitee(event.currentTarget.value)}
						/>
					</Field>
					<fieldset {...css(fieldsetCss)}>
						<legend {...css(legendCss)}>What they can do</legend>
						{packageCollaboratorPresets.map((option) => (
							<label
								key={option}
								{...css(
									option === preset ? presetCardCheckedCss : presetCardCss,
								)}
							>
								<Radio
									name="package-invite-preset"
									value={option}
									checked={option === preset}
									{...css(presetRadioCss)}
									onChange={() => setPreset(option)}
								/>
								<span {...css({ '--display': 'grid', '--gap': spacing.xs })}>
									<span {...css({ '--font-weight': 650 })}>
										{packageCollaboratorPresetLabel(option)}
									</span>
									<span {...css(rowDetailCss)}>
										{packageCollaboratorInvitePresetExplanation(option)}
									</span>
								</span>
							</label>
						))}
					</fieldset>
					<AdvancedPermissionsField
						value={permissions}
						onChange={setPermissions}
						disabled={busy}
						testId="package-collaborators-advanced-invite"
					/>
					<div {...css(accountActionsCss)}>
						<Button
							type="submit"
							disabled={busy || !invitee.trim()}
							variant="primary"
						>
							{renderIcon('mail', { size: '1.05rem' })}
							{busyKey === 'invite' ? 'Creating…' : 'Create invite'}
						</Button>
					</div>
				</form>
				{created ? (
					<div
						data-testid="package-collaborators-invite-ready"
						{...css(handoffCss)}
					>
						<p {...css({ '--margin': 0, '--font-weight': 650 })}>
							Invite ready for {created.inviteeLabel}
						</p>
						<p {...css(mutedCopyCss)}>
							Send this message to them. They paste it into their own agent
							connected to Kody to accept{' '}
							{created.preset
								? packageCollaboratorPresetLabel(created.preset).toLowerCase()
								: 'custom'}{' '}
							access. It is shown only once and expires{' '}
							{formatTimestampDate(created.expiresAt)}.
						</p>
						<div {...css(accountActionsCss)}>
							<CopyTextButton
								value={created.prompt}
								idleLabel="Copy invite message"
								variant="pill"
								size="sm"
							/>
						</div>
						<details {...css(accountDisclosureCss)}>
							<summary>Details</summary>
							<pre
								{...css(promptCss)}
								data-testid="package-collaborators-prompt"
							>
								{created.prompt}
							</pre>
						</details>
					</div>
				) : null}
				<aside
					data-testid="package-collaborators-team-callout"
					aria-label="Team organizations"
					{...css(calloutCss)}
				>
					<span aria-hidden="true" {...css(iconWellCss)}>
						{renderIcon('users', { size: '1.25rem' })}
					</span>
					<div {...css(calloutBodyCss)}>
						<p {...css({ '--margin': 0, '--font-weight': 650 })}>
							Working with a group?
						</p>
						<p {...calloutCopyProps}>
							A team organization gives you members, teams, and seats, so you
							share packages with everyone at once instead of one invite at a
							time.
						</p>
						<div {...calloutActionsProps}>
							<Button
								href={routes.accountOrganizationsNew.href()}
								variant="secondary"
								{...css(calloutButtonCss)}
							>
								{renderIcon('plus', { size: '1.05rem' })}Create a team
								organization
							</Button>
							<TextLink href={routes.docDetail.href({ slug: 'organizations' })}>
								Learn more
							</TextLink>
						</div>
					</div>
				</aside>
			</AccountManagementPanel>
			{view.invites.length ? (
				<AccountManagementPanel
					title="Pending invites"
					description="Invites that have not been accepted yet. Revoke one to stop it from working."
				>
					<ul {...css(listCss)} data-testid="package-collaborator-invites">
						{view.invites.map((invite) => (
							<li
								key={invite.id}
								data-testid="package-collaborator-invite"
								{...css(rowCss)}
							>
								<span aria-hidden="true" {...css(iconWellCss)}>
									{renderIcon('mail', { size: '1.25rem' })}
								</span>
								<span {...css(rowTextCss)}>
									<span {...css(rowNameCss)}>
										{packageCollaboratorInviteeLabel(invite)}
									</span>
									<span {...css(rowDetailCss)}>
										<DetailParts
											parts={[
												invite.preset
													? packageCollaboratorPresetLabel(invite.preset)
													: 'Custom access',
												<>Expires {formatTimestampDate(invite.expiresAt)}</>,
											]}
										/>
									</span>
								</span>
								<span {...css(rowActionsCss)}>
									<Button
										type="button"
										disabled={busy}
										variant="danger"
										onClick={() => void revoke(invite)}
									>
										{renderIcon('close', { size: '1.05rem' })}
										{confirmed === invite.id ? 'Confirm revoke' : 'Revoke'}
									</Button>
								</span>
							</li>
						))}
					</ul>
				</AccountManagementPanel>
			) : null}
		</>
	)
}

const fieldsetCss = {
	'--margin': 0,
	'--padding': 0,
	'--border': 'none',
	'--display': 'grid',
	'--gap': spacing.sm,
	'--min-width': '0',
}

const legendCss = {
	'--padding': 0,
	'--margin-bottom': spacing.xs,
	'--font-weight': 600,
}

const presetCardCss = {
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': spacing.sm,
	'--padding': `${spacing.md} ${spacing.md}`,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--cursor': 'pointer',
	'--min-width': '0',
}

const presetCardCheckedCss = css(presetCardCss, {
	'--border-color': colors.primary,
}).style

const presetRadioCss = {
	'--margin-top': spacing.xs,
	'--flex-shrink': 0,
	'--accent-color': colors.primary,
}

const handoffCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.md,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.background,
}

const promptCss = {
	'--margin': 0,
	'--padding': spacing.md,
	'--border-radius': radius.card,
	'--background-color': colors.surface,
	'--color': colors.text,
	'--font-size': typography.fontSize.sm,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
}

const calloutCss = {
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': spacing.md,
	'--padding': spacing.md,
	'--border-radius': radius.card,
	'--border': `1.5px dashed ${colors.border}`,
	'--box-sizing': 'border-box',
	'--min-width': '0',
	'--max-width': '100%',
	'--mobile_flex-direction': 'column',
	'--mobile_align-items': 'stretch',
	'--mobile_gap': spacing.sm,
}

const calloutBodyCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--min-width': '0',
	'--flex': '1 1 auto',
	'--max-width': '100%',
}

const calloutCopyProps = css(mutedCopyCss, {
	'--overflow-wrap': 'anywhere',
	'--max-width': '100%',
})

const calloutActionsProps = css(accountActionsCss, {
	'--min-width': '0',
	'--max-width': '100%',
})

const calloutButtonCss = {
	'--max-width': '100%',
	'--box-sizing': 'border-box',
	'--white-space': 'normal',
	'--height': 'auto',
	'--text-align': 'center',
}
