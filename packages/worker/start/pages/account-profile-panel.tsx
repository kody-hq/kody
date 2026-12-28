/** @jsxImportSource @emotion/react */
import { Badge } from '../components/badge.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { stackCss } from '../components/layout.tsx'
import type { FormEvent } from 'react'
import {
	handlePermanentNote,
	handleUrlPreview,
} from '@kody-internal/shared/handle-permanence.ts'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { PasswordRevealInput } from '../components/password-reveal-input.tsx'
import type { ProfileVisibility } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { UserAvatar } from '../components/user-avatar.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	hoverMq,
	visuallyHiddenCss,
	fieldCss,
	fieldLabelCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import {
	AccountManagementPanel,
	accountDisclosureCss,
} from './account-management-components.tsx'
import { Input, Textarea } from '../components/input.tsx'
import { Radio } from '../components/choice-controls.tsx'
export type AccountProfilePanelProps = {
	email: string
	emailVerified: boolean
	username: string
	draftDisplayName: string
	draftBio: string
	draftProfileVisibility: ProfileVisibility
	draftEmail: string
	emailChangePassword: string
	avatarUrl: string | null
	avatarStatus: 'idle' | 'editing' | 'uploading' | 'removing'
	isSaving: boolean
	isSendingEmailChange: boolean
	profileUnchanged: boolean
	normalizedDraftEmail: string
	emailChangeMessage: string | null
	emailChangeTone: 'error' | 'info'
	emailChangeOpen: boolean
	canRequestDeletedAccountRelease: boolean
	isSendingDeletedAccountRelease: boolean
	onDeletedAccountRelease: () => void
	onProfileSubmit: (event: FormEvent<HTMLFormElement>) => void
	onEmailChangeSubmit: (event: FormEvent<HTMLFormElement>) => void
	onAvatarSelected: (event: FormEvent<HTMLElement>) => void
	onRemoveAvatar: () => void
	onDraftDisplayNameChange: (value: string) => void
	onDraftBioChange: (value: string) => void
	onDraftProfileVisibilityChange: (value: ProfileVisibility) => void
	onDraftEmailInput: (event: FormEvent<HTMLInputElement>) => void
	onEmailChangeToggle: (event: FormEvent<HTMLDetailsElement>) => void
	onEmailChangePasswordInput: (event: FormEvent<HTMLInputElement>) => void
}
export function AccountProfilePanel(props: AccountProfilePanelProps) {
	const {
		email,
		emailVerified,
		username,
		draftDisplayName,
		draftBio,
		draftProfileVisibility,
		draftEmail,
		emailChangePassword,
		avatarUrl,
		avatarStatus,
		isSaving,
		isSendingEmailChange,
		profileUnchanged,
		normalizedDraftEmail,
		emailChangeMessage,
		emailChangeTone,
		emailChangeOpen,
		canRequestDeletedAccountRelease,
		isSendingDeletedAccountRelease,
		onDeletedAccountRelease,
		onProfileSubmit,
		onEmailChangeSubmit,
		onAvatarSelected,
		onRemoveAvatar,
		onDraftDisplayNameChange,
		onDraftBioChange,
		onDraftProfileVisibilityChange,
		onDraftEmailInput,
		onEmailChangeToggle,
		onEmailChangePasswordInput,
	} = props
	return (
		<AccountManagementPanel
			title="Profile details"
			description="How you appear on your public profile."
		>
			<form
				css={{ display: 'grid', gap: spacing.md, maxWidth: '34rem' }}
				onSubmit={onProfileSubmit}
			>
				<div css={identityCss}>
					<div data-testid="account-avatar" css={{ display: 'contents' }}>
						<label
							css={{
								...avatarEditCss,
								cursor:
									avatarStatus !== 'idle' || isSaving
										? 'not-allowed'
										: 'pointer',
								opacity: avatarStatus !== 'idle' || isSaving ? 0.7 : 1,
							}}
						>
							<UserAvatar
								displayName={draftDisplayName || username}
								avatarUrl={avatarUrl}
								size={accountAvatarSize}
								testId="account-avatar-image"
							/>
							<input
								type="file"
								name="avatar"
								accept="image/*,.heic,.heif"
								disabled={avatarStatus !== 'idle' || isSaving}
								data-testid="account-avatar-file"
								css={visuallyHiddenCss}
								onChange={(event) => {
									void onAvatarSelected(event)
								}}
							/>
							<span data-avatar-edit-affordance css={avatarEditAffordanceCss}>
								{avatarEditIcon()}
							</span>
							<span css={visuallyHiddenCss}>Change avatar</span>
						</label>
					</div>
					<div css={stackCss('xs')}>
						<p
							id="account-username"
							data-testid="account-username"
							aria-describedby="account-username-note"
							css={usernameValueCss}
						>
							{handleUrlPreview(username)}
						</p>
						<p css={identityMetaCss}>
							<span css={visuallyHiddenCss}>Email: </span>
							{email}
							{emailVerified ? (
								<Badge tone="accent">verified</Badge>
							) : (
								' (unverified)'
							)}
						</p>
						<p css={identityMetaCss}>
							<TextLink tone="muted" href={routes.profile.href({ username })}>
								View public profile
							</TextLink>
							{avatarUrl ? (
								<Button
									type="button"
									size="xs"
									disabled={avatarStatus !== 'idle' || isSaving}
									variant="ghost"
									onClick={() => {
										void onRemoveAvatar()
									}}
									pending={avatarStatus === 'removing'}
									pendingLabel="Removing..."
								>
									Remove avatar
								</Button>
							) : null}
						</p>
						<p id="account-username-note" css={identityMetaCss}>
							{handlePermanentNote}
						</p>
					</div>
				</div>
				<Field label="Display name">
					<Input
						type="text"
						name="displayName"
						maxLength={50}
						autoComplete="nickname"
						value={draftDisplayName}
						onInput={(event) => {
							onDraftDisplayNameChange(
								(event.currentTarget as HTMLInputElement).value,
							)
						}}
					/>
				</Field>
				<Field label="Bio">
					<Textarea
						name="bio"
						maxLength={500}
						rows={3}
						value={draftBio}
						onInput={(event) => {
							onDraftBioChange(
								(event.currentTarget as HTMLTextAreaElement).value,
							)
						}}
					/>
				</Field>
				<fieldset
					css={[{ margin: 0, padding: 0, border: 'none' }, stackCss('xs')]}
				>
					<legend
						css={[fieldLabelCss, { padding: 0, marginBlockEnd: spacing.sm }]}
					>
						Profile visibility
					</legend>
					<label
						css={{
							display: 'flex',
							gap: spacing.sm,
							alignItems: 'center',
						}}
					>
						<Radio
							name="profileVisibility"
							value="public"
							checked={draftProfileVisibility === 'public'}
							onChange={() => {
								onDraftProfileVisibilityChange('public')
							}}
						/>
						<span>Public</span>
					</label>
					<label
						css={{
							display: 'flex',
							gap: spacing.sm,
							alignItems: 'center',
						}}
					>
						<Radio
							name="profileVisibility"
							value="private"
							checked={draftProfileVisibility === 'private'}
							onChange={() => {
								onDraftProfileVisibilityChange('private')
							}}
						/>
						<span>Private</span>
					</label>
					<p css={fieldDescriptionCss}>
						Private hides your profile, public package list, and activity from
						others.
					</p>
				</fieldset>
				<div>
					<Button
						type="submit"
						disabled={isSaving || profileUnchanged}
						variant="primary"
						pending={isSaving}
						pendingLabel="Saving..."
					>
						Save profile
					</Button>
				</div>
			</form>
			{emailVerified ? (
				<details
					open={emailChangeOpen ? true : undefined}
					data-testid="account-change-email"
					css={accountDisclosureCss}
					onToggle={onEmailChangeToggle}
				>
					<summary>Change email</summary>
					<form
						{...passwordManagerIgnoreProps}
						css={{
							display: 'grid',
							gap: spacing.md,
							maxWidth: '26rem',
						}}
						onSubmit={onEmailChangeSubmit}
					>
						<p css={fieldDescriptionCss}>
							Enter your current password. We will send a verification link to
							the new address before changing your account email.
						</p>
						<p css={fieldDescriptionCss}>
							After you switch, your current verified address stays tied to this
							account and cannot open a second account unless you release it
							from Former addresses.
						</p>
						<Field label="New email">
							<Input
								type="email"
								name="email"
								id="account-new-email"
								data-testid="account-new-email"
								required
								autoComplete="off"
								value={draftEmail}
								onInput={onDraftEmailInput}
							/>
						</Field>
						<div css={fieldCss}>
							<label
								htmlFor="account-email-change-password"
								css={fieldLabelCss}
							>
								Current password
							</label>
							<PasswordRevealInput
								id="account-email-change-password"
								name="password"
								data-field-ring
								required
								{...passwordManagerIgnoreProps}
								value={emailChangePassword}
								onInput={onEmailChangePasswordInput}
							/>
						</div>
						<div>
							<Button
								type="submit"
								disabled={
									isSendingEmailChange ||
									normalizedDraftEmail === email.trim().toLowerCase()
								}
								variant="secondary"
								pending={isSendingEmailChange}
								pendingLabel="Sending..."
							>
								Send verification link
							</Button>
						</div>
						{emailChangeMessage ? (
							<p
								role="status"
								css={{
									color:
										emailChangeTone === 'error' ? colors.error : colors.text,
									margin: 0,
								}}
							>
								{emailChangeMessage}
							</p>
						) : null}
						{emailChangeMessage && canRequestDeletedAccountRelease ? (
							<div>
								<Button
									data-testid="account-change-email-release-button"
									type="button"
									variant="secondary"
									size="sm"
									disabled={isSendingDeletedAccountRelease}
									onClick={onDeletedAccountRelease}
								>
									{isSendingDeletedAccountRelease
										? 'Sending...'
										: 'Send release email'}
								</Button>
							</div>
						) : null}
					</form>
				</details>
			) : (
				<p css={fieldDescriptionCss}>
					Verify your current email address before changing it.
				</p>
			)}
		</AccountManagementPanel>
	)
}
const accountAvatarSize = 88
const identityCss = {
	display: 'grid',
	gridTemplateColumns: `${accountAvatarSize}px minmax(0, 1fr)`,
	alignItems: 'center',
	gap: spacing.lg,
	paddingBlockEnd: spacing.sm,
	'@media (max-width: 340px)': {
		gridTemplateColumns: 'minmax(0, 1fr)',
		justifyItems: 'start',
	},
}
const identityMetaCss = {
	margin: 0,
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}
const avatarEditCss = {
	position: 'relative' as const,
	display: 'inline-block',
	width: `${accountAvatarSize}px`,
	height: `${accountAvatarSize}px`,
	borderRadius: radius.full,
	[hoverMq]: {
		'& [data-avatar-edit-affordance]': {
			opacity: 0,
		},
		'&:hover [data-avatar-edit-affordance], &:focus-within [data-avatar-edit-affordance]':
			{
				opacity: 1,
			},
	},
}
const avatarEditAffordanceCss = {
	position: 'absolute' as const,
	right: '0.15rem',
	bottom: '0.15rem',
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	width: '2.25rem',
	height: '2.25rem',
	borderRadius: radius.full,
	backgroundColor: colors.surface,
	color: colors.text,
	border: `1px solid ${colors.border}`,
	boxShadow: shadows.md,
	opacity: 1,
	pointerEvents: 'none' as const,
}
function avatarEditIcon() {
	return renderIcon('edit', { size: '16' })
}
const usernameValueCss = {
	margin: 0,
	fontFamily: typography.fontFamilyMono,
	color: colors.text,
}
