/** @jsxImportSource @emotion/react */
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import {
	fromDatetimeLocalValue,
	toDatetimeLocalValue,
} from '@kody-internal/shared/secret-expires-at.ts'
import type { CSSObject } from '@emotion/react'
import { useCallback, useRef, useId } from 'react'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { colors, mq, spacing, typography } from '#universal/styles/tokens.ts'
import { accountDisclosureCss } from './account-management-components.tsx'
import { fieldCss, fieldLabelCss } from '#universal/styles/style-primitives.ts'
import type { FillPlacementDraft } from '#universal/credential-fill-placement.ts'
import { CredentialFillPlacementFields } from './credential-fill-placement-fields.tsx'
import { Input, Textarea } from '../components/input.tsx'

type SecretEditorFieldsProps = {
	autoFocusKey?: string
	description: string
	onDescriptionChange: (value: string) => void
	expiresAt: string
	onExpiresAtChange: (value: string) => void
	value: string
	valueRequired: boolean
	onValueChange: (value: string) => void
	showSecretValue: boolean
	onToggleShowSecretValue: () => void
	allowedHosts: Array<string>
	onUpdateAllowedHost: (index: number, value: string) => void
	onAddAllowedHost: () => void
	onRemoveAllowedHost: (index: number) => void
	fillPlacement: FillPlacementDraft
	onFillPlacementChange: (value: FillPlacementDraft) => void
	valuePlaceholder?: string
	allowedHostsListName?: string
}

function focusSecretValueInput(root: Element) {
	const input = root.querySelector('input[data-field="secret-value"]')
	if (!(input instanceof HTMLInputElement)) return false
	input.focus({ preventScroll: true })
	input.scrollIntoView({ block: 'center', inline: 'nearest' })
	return true
}

export function SecretEditorFields(props: SecretEditorFieldsProps) {
	const valueId = useId()
	const valueField = useRef<HTMLDivElement>(null)
	const autoFocusKey = props.autoFocusKey ?? ''
	const valueFieldRef = useCallback(
		(node: HTMLDivElement | null) => {
			valueField.current = node
			if (node && autoFocusKey) focusSecretValueInput(node)
		},
		[autoFocusKey],
	)

	return (
		<>
			<Field label="Description">
				<Textarea
					value={props.description}
					rows={3}
					placeholder="What this secret is used for"
					onInput={(event) => {
						props.onDescriptionChange(event.currentTarget.value)
					}}
				/>
			</Field>

			<CredentialFillPlacementFields
				draft={props.fillPlacement}
				onChange={props.onFillPlacementChange}
			/>

			<label css={fieldCss}>
				<span css={fieldLabelCss}>Expires</span>
				<Input
					type="datetime-local"
					value={toDatetimeLocalValue(props.expiresAt || null)}
					onInput={(event) => {
						try {
							props.onExpiresAtChange(
								fromDatetimeLocalValue(event.currentTarget.value),
							)
						} catch {
							props.onExpiresAtChange('')
						}
					}}
				/>
				<p css={{ margin: 0, color: colors.textMuted }}>
					Optional. Leave this empty and Kody keeps the secret until you delete
					it. This is Kody’s cutoff, separate from the provider’s own
					expiration.
				</p>
			</label>

			<div css={fieldCss}>
				<label htmlFor={valueId} css={fieldLabelCss}>
					Secret value
				</label>
				<div
					ref={valueFieldRef}
					css={{
						position: 'relative',
						display: 'flex',
						alignItems: 'center',
					}}
				>
					{props.showSecretValue ? (
						<Input
							type="text"
							required={props.valueRequired}
							autoFocus={Boolean(autoFocusKey)}
							id={valueId}
							data-field="secret-value"
							{...passwordManagerIgnoreProps}
							value={props.value}
							placeholder={props.valuePlaceholder ?? 'Enter the secret value'}
							onInput={(event) => {
								props.onValueChange(event.currentTarget.value)
							}}
							css={{
								paddingRight: `calc(${spacing['2xl']} + ${spacing.lg})`,
							}}
						/>
					) : (
						<Input
							type="password"
							required={props.valueRequired}
							autoFocus={Boolean(autoFocusKey)}
							id={valueId}
							data-field="secret-value"
							{...passwordManagerIgnoreProps}
							value={props.value}
							placeholder={props.valuePlaceholder ?? 'Enter the secret value'}
							onInput={(event) => {
								props.onValueChange(event.currentTarget.value)
							}}
							css={{
								paddingRight: `calc(${spacing['2xl']} + ${spacing.lg})`,
							}}
						/>
					)}
					<Button
						variant="ghost"
						size="xs"
						type="button"
						aria-label={
							props.showSecretValue ? 'Hide secret value' : 'Show secret value'
						}
						title={
							props.showSecretValue ? 'Hide secret value' : 'Show secret value'
						}
						onClick={() => props.onToggleShowSecretValue()}
						css={iconButtonCss}
					>
						{props.showSecretValue ? 'Hide' : 'Show'}
					</Button>
				</div>
			</div>

			<details css={advancedDetailsCss} data-testid="secret-editor-advanced">
				<summary>Advanced details</summary>
				<div css={{ display: 'grid', gap: spacing.lg }}>
					<div css={{ display: 'grid', gap: spacing.sm }}>
						<div css={{ display: 'grid', gap: spacing.xs }}>
							<span css={fieldLabelCss}>Where this secret can be sent</span>
							<p css={{ margin: 0, color: colors.textMuted }}>
								Leave this empty to ask before Kody sends this secret to a site.
								Self-authored packages do not skip host approval.
							</p>
						</div>
						<div
							data-repeat-list={props.allowedHostsListName}
							css={{ display: 'grid', gap: spacing.sm }}
						>
							{props.allowedHosts.map((host, index) => (
								<div key={index} css={repeatedRowCss}>
									<Input
										type="text"
										value={typeof host === 'string' ? host : ''}
										placeholder="api.example.com"
										onInput={(event) => {
											props.onUpdateAllowedHost(
												index,
												event.currentTarget.value,
											)
										}}
									/>

									<Button
										type="button"
										onClick={() => props.onRemoveAllowedHost(index)}
										variant="secondary"
									>
										Remove
									</Button>
								</div>
							))}
						</div>
						<div>
							<Button
								type="button"
								onClick={() => props.onAddAllowedHost()}
								variant="secondary"
							>
								Add host
							</Button>
						</div>
					</div>
				</div>
			</details>
		</>
	)
}

const advancedDetailsCss: CSSObject = {
	...accountDisclosureCss,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const iconButtonCss: CSSObject = {
	position: 'absolute' as const,
	right: spacing.sm,
	insetBlock: 0,
	marginBlock: 'auto',
	height: 'fit-content',
	width: '3.5rem',
}

const repeatedRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	gap: spacing.sm,
	[mq.mobile]: {
		gridTemplateColumns: '1fr',
	},
}
