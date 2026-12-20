import { css } from '@tokenami/css'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import type { FormEvent } from 'react'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import type { AccountSecretListItem } from '#universal/loader-data.ts'
import { Combobox, type ComboboxOption } from '../components/combobox.tsx'
import { AllowedPackagesPicker } from '../components/allowed-packages-picker.tsx'
import { Section } from '../components/layout.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { SecretEditorFields } from './secret-editor-fields.tsx'
import {
	accountDisclosureCss,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'
import { recordBodyCss } from './record-table.tsx'
import {
	type EditorState,
	type SecretScope,
	formatRelativeTtl,
} from './account-secrets-shared.ts'
import { Input, Select } from '../components/input.tsx'

export type SecretEditorProps = {
	isCreating: boolean
	selectedSecret: AccountSecretListItem | null
	editorState: EditorState
	setEditorState: (next: EditorState) => void
	packageOptions: Array<{ id: string }>
	packageSelectOptions: Array<ComboboxOption>
	canCreatePackageSecrets: boolean
	isMutating: boolean
	saveState: 'idle' | 'saving' | 'deleting' | 'disconnecting'
	showSecretValue: boolean
	revealedValue: string | null
	onValueChange: (value: string) => void
	onToggleShowSecretValue: () => void
	secretValueAutofocusKey: string
	deleteArmed: boolean
	onDeleteArm: () => void
	onDeleteReset: () => void
	disconnectArmed: boolean
	onDisconnectArm: () => void
	onDisconnectReset: () => void
	disconnected: boolean
	onSave: (event: FormEvent<HTMLFormElement>) => void
	onDelete: () => void
	onDisconnect: () => void
	updateAllowedHost: (index: number, value: string) => void
	addAllowedHost: () => void
	removeAllowedHost: (index: number) => void
	setAllowedPackages: (packageIds: Array<string>) => void
	/** Inline editors close without saving. */
	onCancel?: () => void
}

export function SecretEditor(props: SecretEditorProps) {
	const {
		isCreating,
		selectedSecret,
		editorState,
		setEditorState,
		packageOptions,
		packageSelectOptions,
		canCreatePackageSecrets,
		isMutating,
		saveState,
		showSecretValue,
		revealedValue,
		onValueChange,
		onToggleShowSecretValue,
		secretValueAutofocusKey,
		deleteArmed,
		onDeleteArm,
		onDeleteReset,
		disconnectArmed,
		onDisconnectArm,
		onDisconnectReset,
		disconnected,
		onSave,
		onDelete,
		onDisconnect,
		updateAllowedHost,
		addAllowedHost,
		removeAllowedHost,
		setAllowedPackages,
		onCancel,
	} = props
	const removalActions = editorState.currentId ? (
		<>
			{disconnected ? null : (
				<Button
					type="button"
					disabled={isMutating}
					aria-label={
						disconnectArmed
							? `Confirm disconnect secret "${editorState.name}"`
							: `Disconnect secret "${editorState.name}"`
					}
					title={
						disconnectArmed
							? `Click again to clear the value for "${editorState.name}" and keep the record`
							: `Clear the value for "${editorState.name}" but keep the record and placement. Distinct from Delete.`
					}
					variant="secondary"
					onBlur={onDisconnectReset}
					onClick={() => {
						if (disconnectArmed) {
							onDisconnectReset()
							onDisconnect()
						} else onDisconnectArm()
					}}
				>
					{saveState === 'disconnecting'
						? 'Disconnecting...'
						: disconnectArmed
							? 'Confirm disconnect'
							: 'Disconnect'}
				</Button>
			)}
			<Button
				type="button"
				disabled={isMutating}
				aria-label={
					deleteArmed
						? `Confirm delete secret "${editorState.name}"`
						: `Delete secret "${editorState.name}"`
				}
				title={
					deleteArmed
						? `Click again to permanently delete "${editorState.name}"`
						: `Permanently delete "${editorState.name}" and every record of it, including placement. Distinct from Disconnect.`
				}
				variant="danger"
				onBlur={onDeleteReset}
				onClick={() => {
					if (deleteArmed) {
						onDeleteReset()
						onDelete()
					} else onDeleteArm()
				}}
			>
				{saveState === 'deleting'
					? 'Deleting...'
					: deleteArmed
						? 'Confirm delete'
						: 'Delete'}
			</Button>
		</>
	) : null
	const storageAndAccess = (
		<>
			{' '}
			<Field label={onCancel ? 'Where to save it' : 'Scope'}>
				<Select
					value={editorState.scope}
					onChange={(event) => {
						const scope = event.currentTarget.value as SecretScope
						setEditorState({
							...editorState,
							scope,
							packageId:
								scope === 'package'
									? editorState.packageId || packageOptions[0]?.id || ''
									: '',
						})
					}}
				>
					<option value="user">{onCancel ? 'Account' : 'User'}</option>
					{canCreatePackageSecrets ? (
						<option value="package">Package</option>
					) : null}
				</Select>
			</Field>
			{editorState.scope === 'package' ? (
				<Combobox
					key={`secret-editor-package:${editorState.packageId}`}
					id="secret-editor-package"
					label="Package"
					placeholder="Choose a package"
					value={editorState.packageId}
					options={packageSelectOptions}
					onChange={(packageId) => {
						setEditorState({
							...editorState,
							packageId,
						})
					}}
				/>
			) : null}
			{editorState.scope === 'user' ? (
				<Section
					title="Access"
					description="By default, packages you created or adopted can use this secret. Selecting packages blocks all others and allows the selected packages to change or delete it."
				>
					<AllowedPackagesPicker
						id="secret-allowed-package"
						defaultAccessLabel="Use default access"
						options={packageSelectOptions}
						selected={editorState.allowedPackages}
						unknownLabel="Unknown package"
						emptyText="Choose packages to limit access. An empty list restores default access."
						noOptionsText="This org has no packages yet."
						onChange={setAllowedPackages}
					/>
				</Section>
			) : null}
		</>
	)
	return (
		<form
			aria-busy={isMutating}
			method="post"
			{...passwordManagerIgnoreProps}
			onSubmit={onSave}
			{...css(
				recordBodyCss,
				onCancel && {
					'--width': '100%',
					'--max-width': '36rem',
					'--grid-template-columns': 'minmax(0, 1fr)',
					'--padding': 0,
					'--gap': spacing.sm,
				},
			)}
		>
			{!onCancel ? (
				<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
					<h2
						{...css({
							'--margin': 0,
							'--font-size': typography.fontSize.lg,
							'--font-weight': typography.fontWeight.semibold,
							'--color': colors.text,
						})}
					>
						{isCreating ? 'New secret' : selectedSecret?.name}
					</h2>
					<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
						{isCreating
							? 'Create a new user or package secret.'
							: disconnected
								? 'Disconnected. Placement and other metadata remain. Save a value to reconnect into this same record.'
								: 'Update the secret value and metadata for this entry.'}
					</p>
				</div>
			) : null}
			<Field
				label="Name"
				description={
					selectedSecret &&
					!isCreating &&
					editorState.name.trim() !== selectedSecret.name &&
					editorState.scope === selectedSecret.scope
						? 'Renaming keeps access and history. Update anything that looks up this secret by its old name.'
						: undefined
				}
			>
				<Input
					type="text"
					required
					value={editorState.name}
					placeholder="api-token"
					onInput={(event) => {
						setEditorState({
							...editorState,
							name: event.currentTarget.value,
						})
					}}
				/>
			</Field>

			<SecretEditorFields
				sitesBoundToValue={selectedSecret?.sitesBoundToValue === true}
				autoFocusKey={secretValueAutofocusKey}
				compact={Boolean(onCancel)}
				description={editorState.description}
				onDescriptionChange={(description) => {
					setEditorState({
						...editorState,
						description,
					})
				}}
				expiresAt={editorState.expiresAt}
				onExpiresAtChange={(expiresAt) => {
					setEditorState({
						...editorState,
						expiresAt,
					})
				}}
				value={editorState.value || revealedValue || ''}
				valueRequired={!selectedSecret || selectedSecret.disconnected}
				valuePlaceholder={
					selectedSecret && !selectedSecret.disconnected
						? 'Leave blank to keep the stored value'
						: undefined
				}
				onValueChange={onValueChange}
				showSecretValue={showSecretValue}
				onToggleShowSecretValue={onToggleShowSecretValue}
				allowedHosts={editorState.allowedHosts}
				onUpdateAllowedHost={updateAllowedHost}
				onAddAllowedHost={addAllowedHost}
				onRemoveAllowedHost={removeAllowedHost}
				fillPlacement={editorState.fillPlacement}
				onFillPlacementChange={(fillPlacement) => {
					setEditorState({
						...editorState,
						fillPlacement,
					})
				}}
				allowedHostsListName="allowed-hosts"
			/>

			{onCancel ? (
				<details
					{...css(accountDisclosureCss, {
						'--font-size': typography.fontSize.sm,
					})}
				>
					<summary>Storage and package access</summary>
					<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
						{storageAndAccess}
					</div>
				</details>
			) : (
				storageAndAccess
			)}
			{selectedSecret && !onCancel ? (
				<MetadataGrid
					items={[
						{
							label: 'Created',
							value: <TimestampValue value={selectedSecret.createdAt} />,
						},
						{
							label: 'Updated',
							value: <TimestampValue value={selectedSecret.updatedAt} />,
						},
						{
							label: 'Expiry',
							value: formatRelativeTtl(selectedSecret.ttlMs),
						},
					]}
				/>
			) : null}

			<div
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
				})}
			>
				<Button
					type="submit"
					disabled={
						isMutating ||
						(editorState.scope === 'package' && !editorState.packageId)
					}
					variant="primary"
				>
					{saveState === 'saving' ? 'Saving...' : 'Save'}
				</Button>
				{onCancel ? (
					<Button
						type="button"
						disabled={isMutating}
						variant="secondary"
						onClick={onCancel}
					>
						Cancel
					</Button>
				) : null}
				{!onCancel ? removalActions : null}
			</div>
			{onCancel && removalActions ? (
				<details
					{...css(accountDisclosureCss, {
						'--font-size': typography.fontSize.sm,
					})}
				>
					<summary>Disconnect or delete</summary>
					<p>
						Disconnecting clears the saved value and keeps your settings.
						Deleting permanently removes this credential and its settings.
					</p>
					<div
						{...css({
							'--display': 'flex',
							'--flex-wrap': 'wrap',
							'--gap': spacing.sm,
						})}
					>
						{removalActions}
					</div>
				</details>
			) : null}
		</form>
	)
}
