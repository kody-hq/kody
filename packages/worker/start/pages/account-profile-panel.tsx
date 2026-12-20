import { css } from '@tokenami/css'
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
			description="Your username is permanent. Display name, bio, avatar, and visibility control your public profile at your @handle."
		>
			<form
				{...css({
					'--display': 'grid',
					'--gap': spacing.md,
					'--max-width': '34rem',
				})}
				onSubmit={onProfileSubmit}
			>
				<div {...css(avatarSectionCss)} data-testid="account-avatar">
					<label
						{...css(avatarEditCss, {
							'--cursor':
								avatarStatus !== 'idle' || isSaving ? 'not-allowed' : 'pointer',
							'--opacity': avatarStatus !== 'idle' || isSaving ? 0.7 : 1,
						})}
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
							{...css(visuallyHiddenCss)}
							onChange={(event) => {
								void onAvatarSelected(event)
							}}
						/>
						<span data-avatar-edit-affordance {...css(avatarEditAffordanceCss)}>
							{avatarEditIcon()}
						</span>
						<span {...css(visuallyHiddenCss)}>Change avatar</span>
					</label>
					{avatarUrl ? (
						<Button
							type="button"
							disabled={avatarStatus !== 'idle' || isSaving}
							variant="secondary"
							onClick={() => {
								void onRemoveAvatar()
							}}
						>
							{avatarStatus === 'removing' ? 'Removing...' : 'Remove avatar'}
						</Button>
					) : null}
				</div>
				<div {...css(fieldCss)}>
					<span {...css(fieldLabelCss)}>Username</span>
					<p
						id="account-username"
						data-testid="account-username"
						aria-describedby="account-username-note"
						{...css(usernameValueCss)}
					>
						{handleUrlPreview(username)}
					</p>
					<p id="account-username-note" {...css(fieldDescriptionCss)}>
						{handlePermanentNote} Change your display name below to change how
						you appear.
					</p>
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
					{...css(
						{ '--margin': 0, '--padding': 0, '--border': 'none' },
						stackCss('xs'),
					)}
				>
					<legend {...css(fieldLabelCss, { '--margin-block-end': spacing.sm })}>
						Profile visibility
					</legend>
					<label
						{...css({
							'--display': 'flex',
							'--gap': spacing.sm,
							'--align-items': 'center',
						})}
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
						{...css({
							'--display': 'flex',
							'--gap': spacing.sm,
							'--align-items': 'center',
						})}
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
					<p {...css(fieldDescriptionCss)}>
						Private hides your profile, public package list, and activity from
						others.
					</p>
				</fieldset>
				<p {...css(fieldDescriptionCss)}>
					Email: {email}
					{emailVerified ? (
						<Badge tone="accent" {...css({ '--margin-left': spacing.xs })}>
							verified
						</Badge>
					) : (
						' (unverified)'
					)}
				</p>
				<p {...css({ '--margin': 0 })}>
					<TextLink tone="muted" href={routes.profile.href({ username })}>
						View public profile
					</TextLink>
				</p>
				<div>
					<Button
						type="submit"
						disabled={isSaving || profileUnchanged}
						variant="primary"
					>
						{isSaving ? 'Saving...' : 'Save profile'}
					</Button>
				</div>
			</form>
			{emailVerified ? (
				<details
					open={emailChangeOpen ? true : undefined}
					data-testid="account-change-email"
					{...css(accountDisclosureCss)}
					onToggle={onEmailChangeToggle}
				>
					<summary>Change email</summary>
					<form
						{...passwordManagerIgnoreProps}
						{...css({
							'--display': 'grid',
							'--gap': spacing.md,
							'--max-width': '26rem',
						})}
						onSubmit={onEmailChangeSubmit}
					>
						<p {...css(fieldDescriptionCss)}>
							Enter your current password. We will send a verification link to
							the new address before changing your account email.
						</p>
						<p {...css(fieldDescriptionCss)}>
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
						<div {...css(fieldCss)}>
							<label
								htmlFor="account-email-change-password"
								{...css(fieldLabelCss)}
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
							>
								{isSendingEmailChange ? 'Sending...' : 'Send verification link'}
							</Button>
						</div>
						{emailChangeMessage ? (
							<p
								role="status"
								{...css({
									'--color':
										emailChangeTone === 'error' ? colors.error : colors.text,
									'--margin': 0,
								})}
							>
								{emailChangeMessage}
							</p>
						) : null}
					</form>
				</details>
			) : (
				<p {...css(fieldDescriptionCss)}>
					Verify your current email address before changing it.
				</p>
			)}
		</AccountManagementPanel>
	)
}
const accountAvatarSize = 128
const avatarSectionCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--justify-items': 'start',
}
const avatarEditCss = {
	'--position': 'relative',
	'--display': 'inline-block',
	'--width': `${accountAvatarSize}px`,
	'--height': `${accountAvatarSize}px`,
	'--border-radius': radius.full,
	'--fine-pointer_{&_[data-avatar-edit-affordance]}_opacity': 0,
	'--fine-pointer_{&:hover_[data-avatar-edit-affordance],&:focus-within_[data-avatar-edit-affordance]}_opacity': 1,
}
const avatarEditAffordanceCss = {
	'--position': 'absolute',
	'--right': '0.15rem',
	'--bottom': '0.15rem',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '2.25rem',
	'--height': '2.25rem',
	'--border-radius': radius.full,
	'--background-color': colors.surface,
	'--color': colors.text,
	'--border': `1px solid ${colors.border}`,
	'--box-shadow': shadows.md,
	'--opacity': 1,
	'--pointer-events': 'none',
}
function avatarEditIcon() {
	return renderIcon('edit', { size: '16' })
}
const usernameValueCss = {
	'--margin': 0,
	'--font-family': typography.fontFamilyMono,
	'--color': colors.text,
}
