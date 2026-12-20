import { css, type TokenamiProperties } from '@tokenami/css'
import { normalizeAllowedHosts } from '#universal/allowed-hosts.ts'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import {
	fromDatetimeLocalValue,
	toDatetimeLocalValue,
} from '@kody-internal/shared/secret-expires-at.ts'

import { useCallback, useRef, useId } from 'react'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { accountDisclosureCss } from './account-management-components.tsx'
import {
	fieldCss,
	fieldErrorCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import type { FillPlacementDraft } from '#universal/credential-fill-placement.ts'
import { CredentialFillPlacementFields } from './credential-fill-placement-fields.tsx'
import { Input, Textarea } from '../components/input.tsx'

function allowedHostFieldLabel(index: number, compact = false) {
	return `Allowed ${compact ? 'site' : 'host'} ${index + 1}`
}
type SecretEditorFieldsProps = {
	sitesBoundToValue: boolean
	compact?: boolean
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
	const placement = (
		<CredentialFillPlacementFields
			draft={props.fillPlacement}
			onChange={props.onFillPlacementChange}
		/>
	)

	const valueId = useId()
	const hostsBaseId = useId()
	const hostsDescriptionId = `${hostsBaseId}-description`
	const valueField = useRef<HTMLDivElement>(null)
	const pendingFocusRef = useRef<number | null>(null)
	const autoFocusKey = props.autoFocusKey ?? ''
	const valueFieldRef = useCallback(
		(node: HTMLDivElement | null) => {
			valueField.current = node
			if (node && autoFocusKey) focusSecretValueInput(node)
		},
		[autoFocusKey],
	)
	// When the last entry is removed the parent may leave one blank row.
	// Use the rendered rows and focus the nearest remaining control.
	const hostsSectionRef = useCallback(
		(node: HTMLDivElement | null) => {
			const index = pendingFocusRef.current
			if (!node || index === null) return
			pendingFocusRef.current = null
			const inputs = node.querySelectorAll<HTMLInputElement>(
				'input[data-allowed-host-input]',
			)
			const target =
				inputs[Math.min(index, props.allowedHosts.length - 1)] ??
				node.querySelector<HTMLButtonElement>('button[data-allowed-host-add]')
			target?.focus()
		},
		[props.allowedHosts],
	)

	return (
		<>
			<Field label="Description">
				<Textarea
					value={props.description}
					rows={props.compact ? 2 : 3}
					{...css(props.compact && { '--min-height': 'auto' })}
					placeholder="What this secret is used for"
					onInput={(event) => {
						props.onDescriptionChange(event.currentTarget.value)
					}}
				/>
			</Field>

			{props.compact ? null : placement}
			<Field
				label="Expires (optional)"
				description="Kody stops using this secret then. The service may expire it sooner."
			>
				<Input
					type="datetime-local"
					{...css({ '--width': 'fit-content', '--justify-self': 'start' })}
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
			</Field>

			<div {...css(fieldCss)}>
				<label htmlFor={valueId} {...css(fieldLabelCss)}>
					Secret value
				</label>
				<div
					ref={valueFieldRef}
					{...css({
						'--position': 'relative',
						'--display': 'flex',
						'--align-items': 'center',
					})}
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
							{...css({
								'--padding-right': `calc(${spacing['2xl']} + ${spacing.lg})`,
							})}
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
							{...css({
								'--padding-right': `calc(${spacing['2xl']} + ${spacing.lg})`,
							})}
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
						{...css(iconButtonCss)}
					>
						{props.showSecretValue ? 'Hide' : 'Show'}
					</Button>
				</div>
			</div>

			<details {...advancedDetailsProps} data-testid="secret-editor-advanced">
				<summary>
					{props.compact && !props.sitesBoundToValue
						? 'Allowed sites and advanced settings'
						: 'Advanced details'}
				</summary>
				<div {...css({ '--display': 'grid', '--gap': spacing.lg })}>
					{props.sitesBoundToValue ? (
						<p {...css({ '--margin': 0 })}>
							To change sites, use Add credential and replace this credential
							with the same name. You’ll need to enter its value again.
						</p>
					) : (
						<div
							ref={hostsSectionRef}
							{...css({ '--display': 'grid', '--gap': spacing.sm })}
						>
							<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
								<span {...css(fieldLabelCss)}>
									Where this secret can be sent
								</span>
								<p
									id={hostsDescriptionId}
									{...css({ '--margin': 0, '--color': colors.textMuted })}
								>
									Enter only sites you trust, one address at a time. Leave this
									empty to require approval first.
								</p>
							</div>
							<div
								data-repeat-list={props.allowedHostsListName}
								{...css({ '--display': 'grid', '--gap': spacing.sm })}
							>
								{props.allowedHosts.map((host, index) => {
									const hostValue = typeof host === 'string' ? host : ''
									const inputId = `${hostsBaseId}-host-${index}`
									const normalized = normalizeAllowedHosts([hostValue])[0]
									const error =
										hostValue.trim() && (!normalized || /\s/.test(normalized))
											? 'Enter one host per row, without spaces.'
											: null
									const label = allowedHostFieldLabel(index, props.compact)
									const errorId = error ? `${inputId}-error` : undefined
									const describedBy = [hostsDescriptionId, errorId]
										.filter(Boolean)
										.join(' ')
									return (
										<div key={index} {...css(fieldCss)}>
											<label htmlFor={inputId} {...css(fieldLabelCss)}>
												{label}
											</label>
											<div className={repeatedRowClass}>
												<Input
													id={inputId}
													data-allowed-host-input=""
													type="text"
													value={hostValue}
													placeholder="api.example.com"
													aria-describedby={describedBy}
													aria-invalid={error ? true : undefined}
													onInput={(event) => {
														props.onUpdateAllowedHost(
															index,
															event.currentTarget.value,
														)
													}}
												/>

												<Button
													type="button"
													aria-label={`Remove ${label.toLowerCase()}`}
													onClick={() => {
														pendingFocusRef.current = index
														props.onRemoveAllowedHost(index)
													}}
													variant="secondary"
												>
													Remove
												</Button>
											</div>
											{error ? (
												<p id={errorId} {...css(fieldErrorCss)}>
													{error}
												</p>
											) : null}
										</div>
									)
								})}
							</div>
							<div>
								<Button
									data-allowed-host-add=""
									type="button"
									onClick={() => {
										pendingFocusRef.current = props.allowedHosts.length
										props.onAddAllowedHost()
									}}
									variant="secondary"
								>
									{props.compact ? 'Add site' : 'Add host'}
								</Button>
							</div>
						</div>
					)}
					{props.compact ? placement : null}
				</div>
			</details>
		</>
	)
}

const advancedDetailsProps = css(accountDisclosureCss, {
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
})

const iconButtonCss: TokenamiProperties = {
	'--position': 'absolute',
	'--right': spacing.sm,
	'--inset-block': '0',
	'--margin-block': 'auto',
	'--height': 'fit-content',
	'--width': '3.5rem',
}

const [repeatedRowClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--gap': 'var(--space_sm)',
	'--mobile_grid-template-columns': '1fr',
})()
