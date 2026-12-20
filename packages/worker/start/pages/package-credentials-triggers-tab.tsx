import { css } from '@tokenami/css'
import { Table } from '../components/table.tsx'
import { Switch } from '../components/choice-controls.tsx'
import { Button } from '../components/button.tsx'
import { AutomationExecutionSettings } from '../components/automation-execution-settings.tsx'
import { useState, type ReactNode } from 'react'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Input, Select } from '../components/input.tsx'
import {
	canEditTrigger,
	triggerMappingRows,
} from '#client/routes/package-credentials-editing.ts'
import {
	AccountManagementPanel,
	accountDisclosureCss,
} from './account-management-components.tsx'
import {
	type CredentialMappingTarget,
	type NarrowedEmailSender,
	type PackageTriggerInstanceView,
	type PackageTriggerView,
	buildCredentialApprovalHref,
	normalizeNarrowedEmailSenderValue,
} from '#universal/credential-contracts.ts'
import {
	canToggleTriggerEnablement,
	describeTrigger,
	emailSenderRuleLabel,
	triggerEnablementStateLabel,
	triggerStateLabel,
	withheldTriggerMappingsNote,
} from '#universal/package-credentials-page.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	type PackageTabContext,
	mutedCss,
	renderEffective,
	renderIncomplete,
	renderMappingCell,
	renderStatus,
	rowCss,
	tabLedeCss,
} from './package-credentials-tabs.tsx'

function renderTriggerMappings(
	context: PackageTabContext,
	trigger: PackageTriggerView,
	instance: PackageTriggerInstanceView | null,
	options: {
		createInstance?: boolean
		pending?: NonNullable<PackageTriggerView['pendingWebhooks']>[number]
	} = {},
) {
	const withheld = withheldTriggerMappingsNote(trigger)
	if (withheld && !options.pending) return <p {...css(mutedCss)}>{withheld}</p>
	if (trigger.trigger.kind === 'webhook' && trigger.instanceId === null) {
		return (
			<p {...css(mutedCss)}>
				{context.view.package.canManage
					? 'This webhook has no URL yet. Once someone mints it from Settings, its runs use their default mappings.'
					: 'This webhook has no URL yet. Once someone who manages this package mints it, its runs use their default mappings.'}
			</p>
		)
	}
	const editable =
		Boolean(context.renderMappingCell) &&
		(options.pending
			? true
			: options.createInstance
				? canEditTrigger(trigger)
				: instance
					? instance.canEdit
					: canEditTrigger(trigger))
	// A brand-new instance has no overrides yet, do not show the primary
	// instance's stored picks as if they already applied.
	const mappingSource = options.createInstance
		? []
		: (options.pending?.mappings ?? instance?.mappings ?? trigger.mappings)
	const rows =
		editable && !options.pending
			? triggerMappingRows(context.view, {
					...trigger,
					mappings: mappingSource,
				})
			: mappingSource.flatMap((mapping) => {
					const need = context.view.needs.find(
						(candidate) => candidate.key === mapping.needKey,
					)
					return need ? [{ need, mapping }] : []
				})
	if (rows.length === 0) {
		return (
			<p {...css(mutedCss)}>
				Runs of this trigger use the package’s default mappings.
			</p>
		)
	}
	const mappingTarget: CredentialMappingTarget = {
		type: 'trigger',
		trigger:
			options.pending || instance?.endpointId
				? {
						...trigger.trigger,
						endpointId:
							options.pending?.endpointId ?? instance?.endpointId ?? undefined,
					}
				: trigger.trigger,
		...(instance ? { enablementId: instance.enablement.id } : {}),
		...(options.createInstance ? { createInstance: true } : {}),
	}
	return (
		<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
			{editable &&
			!options.pending &&
			trigger.canEdit &&
			(options.createInstance || (!instance && trigger.enablement === null)) ? (
				<p
					data-testid="package-trigger-will-enable"
					{...css({ '--margin': 0, '--color': colors.warningText })}
				>
					{options.createInstance
						? 'Saving a credential choice here turns on another instance for you.'
						: 'This trigger is off. Saving a credential choice here turns it on for you.'}
				</p>
			) : null}
			<div {...css({ '--overflow-x': 'auto' })}>
				<Table>
					<thead>
						<tr>
							<th scope="col">Need</th>
							<th scope="col">This trigger</th>
							<th scope="col">Runs use</th>
							<th scope="col">Status</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ need, mapping }) => (
							<tr key={need.key}>
								<td>
									<strong>{need.key}</strong>
								</td>
								<td>
									{renderMappingCell(context, {
										target: mappingTarget,
										need,
										stored: mapping?.override ?? null,
										inheritLabel: 'Inherits your default',
										editable: editable && need.supplier !== 'publisher',
										trigger,
									})}
								</td>
								<td>
									{mapping ? (
										renderEffective(context.orgSlug, mapping.effective)
									) : (
										<span {...css(mutedCss)}>Your default, once on</span>
									)}
								</td>
								<td>{mapping ? renderStatus(mapping.effective) : null}</td>
							</tr>
						))}
					</tbody>
				</Table>
			</div>
		</div>
	)
}

function renderEnablementSwitch(input: {
	context: PackageTabContext
	trigger: PackageTriggerView
	checked: boolean
	enablementId?: string
	label: string
	disabled?: boolean
}) {
	const setEnablement = input.context.setTriggerEnablement
	if (!setEnablement || input.disabled) {
		return <span {...css(mutedCss)}>{input.label}</span>
	}
	const busyKey =
		input.enablementId ??
		`${input.trigger.trigger.kind}:${input.trigger.trigger.name}`
	const busy = input.context.enablementBusyKey === busyKey
	return (
		<Switch
			checked={input.checked}
			aria-label={`${input.label}: ${describeTrigger(input.trigger.trigger)}`}
			data-testid={`package-trigger-switch-${input.trigger.trigger.kind}-${input.trigger.trigger.name}${input.enablementId ? `-${input.enablementId}` : ''}`}
			disabled={busy || Boolean(input.context.enablementBusyKey)}
			onCheckedChange={(checked) => {
				setEnablement({
					trigger: input.trigger.trigger,
					state: checked ? 'on' : 'off',
					...(input.enablementId ? { enablementId: input.enablementId } : {}),
				})
			}}
		/>
	)
}

function renderInstanceCard(
	context: PackageTabContext,
	trigger: PackageTriggerView,
	instance: PackageTriggerInstanceView,
	index: number,
	total: number,
) {
	const stateLabel = triggerEnablementStateLabel(instance.enablement)
	const canToggle =
		Boolean(context.setTriggerEnablement) &&
		canToggleTriggerEnablement(trigger) &&
		instance.canEdit &&
		instance.enablement.enabledByYou
	return (
		<div
			key={instance.enablement.id}
			data-testid={`package-trigger-instance-${instance.enablement.id}`}
			{...css({
				'--display': 'grid',
				'--gap': spacing.sm,
				'--padding-top': index === 0 ? 0 : spacing.sm,
				'--border-top':
					index === 0 ? 'none' : `1px solid ${colors.borderSubtle}`,
			})}
		>
			<div
				{...css(rowCss, {
					'--justify-content': 'space-between',
					'--align-items': 'center',
				})}
			>
				<div
					{...css({
						'--display': 'grid',
						'--gap': spacing.xs,
						'--min-width': '0',
					})}
				>
					{total > 1 ? (
						<p
							{...css({
								'--margin': 0,
								'--font-weight': typography.fontWeight.semibold,
							})}
						>
							{instance.instanceLabel?.trim()
								? instance.instanceLabel.trim()
								: `Instance ${index + 1}`}
						</p>
					) : instance.instanceLabel?.trim() ? (
						<p
							{...css({
								'--margin': 0,
								'--font-weight': typography.fontWeight.semibold,
							})}
						>
							{instance.instanceLabel.trim()}
						</p>
					) : null}
					<span {...css(mutedCss)}>{stateLabel}</span>
				</div>
				{canToggle ? (
					renderEnablementSwitch({
						context,
						trigger,
						checked: instance.enablement.state !== 'off',
						enablementId: instance.enablement.id,
						label: instance.enablement.state === 'off' ? 'Off' : 'On',
					})
				) : total > 1 ? (
					<span {...css(mutedCss)}>{stateLabel}</span>
				) : null}
			</div>
			{instance.enablement.emailSender ? (
				<p
					{...css(mutedCss, { '--margin': 0 })}
					data-testid={`package-trigger-sender-${instance.enablement.id}`}
				>
					{emailSenderRuleLabel(instance.enablement.emailSender)}
				</p>
			) : null}
			{instance.enablement.emailSender?.narrowable &&
			instance.canEdit &&
			context.setTriggerEnablement ? (
				<NarrowEmailSenderForm
					enablementId={instance.enablement.id}
					busy={Boolean(context.enablementBusyKey)}
					onNarrow={(narrowTo) =>
						context.setTriggerEnablement?.({
							trigger: trigger.trigger,
							state: 'on',
							enablementId: instance.enablement.id,
							narrowTo,
						})
					}
				/>
			) : null}
			{renderTriggerMappings(context, trigger, instance)}
			<details {...css(accountDisclosureCss)}>
				<summary>Details</summary>
				<p {...css(mutedCss, { '--font-family': typography.fontFamilyMono })}>
					Enablement id: {instance.enablement.id}
				</p>
			</details>
		</div>
	)
}

export function renderTriggersTab(context: PackageTabContext): ReactNode {
	const { view } = context
	if (view.triggers.length === 0) {
		return (
			<AccountManagementPanel>
				<p {...css(mutedCss)}>
					This package declares no schedules, subscriptions, or webhooks.
				</p>
			</AccountManagementPanel>
		)
	}
	return (
		<>
			{renderIncomplete(context, 'triggers')}
			<p {...css(tabLedeCss)}>
				Each trigger runs as the person who turned it on. A trigger can map its
				own credentials; any need it leaves alone uses that person’s default
				mapping. You can turn on more than one instance of a schedule or
				subscription with different credentials.
			</p>
			{context.enablementError ? (
				<p
					role="alert"
					data-testid="package-trigger-enablement-error"
					{...css({ '--margin': 0, '--color': colors.danger })}
				>
					{context.enablementError}
				</p>
			) : null}
			{view.triggers.map((trigger, index) => {
				const id = `package-trigger-${trigger.trigger.kind}-${trigger.trigger.name}`
				// Trigger names may hold spaces; aria-labelledby splits on them.
				const titleId = `package-trigger-title-${index}`
				const instances = trigger.instances
				const canToggle = canToggleTriggerEnablement(trigger)
				const webhookNeedsApprove =
					trigger.trigger.kind === 'webhook' &&
					trigger.instanceId !== null &&
					trigger.enablement === null &&
					!trigger.hasApprovedOffEnablement &&
					trigger.canEdit
				const approveHref = webhookNeedsApprove
					? buildCredentialApprovalHref({
							username: context.username,
							kodyId: context.kodyId,
							changes: [],
							enable: [
								{
									...trigger.trigger,
									...(trigger.instanceId
										? { endpointId: trigger.instanceId }
										: {}),
								},
							],
						})
					: null
				return (
					<AccountManagementPanel
						key={id}
						headingId={titleId}
						testId={id}
						title={describeTrigger(trigger.trigger)}
						actions={
							instances.length === 0 ? (
								canToggle ? (
									renderEnablementSwitch({
										context,
										trigger,
										checked: false,
										label: 'Off',
									})
								) : approveHref ? (
									<TextLink href={approveHref}>Approve to turn on</TextLink>
								) : (
									<span {...css(mutedCss)}>{triggerStateLabel(trigger)}</span>
								)
							) : instances.length > 1 ? (
								<span {...css(mutedCss)}>{instances.length} instances</span>
							) : null
						}
					>
						{instances.length === 0
							? renderTriggerMappings(context, trigger, null)
							: instances.map((instance, instanceIndex) =>
									renderInstanceCard(
										context,
										trigger,
										instance,
										instanceIndex,
										instances.length,
									),
								)}
						{trigger.pendingWebhooks?.map((pending) => (
							<div
								key={pending.endpointId}
								{...css({ '--display': 'grid', '--gap': spacing.sm })}
							>
								<h3>{pending.instanceLabel ?? 'Webhook URL'}</h3>
								<p {...css(mutedCss)}>
									Saving Keys here leaves this URL off until you approve it.
								</p>
								{renderTriggerMappings(context, trigger, null, { pending })}
								<TextLink
									href={buildCredentialApprovalHref({
										username: context.username,
										kodyId: context.kodyId,
										changes: [],
										enable: [
											{ ...trigger.trigger, endpointId: pending.endpointId },
										],
									})}
								>
									Approve this URL
								</TextLink>
							</div>
						))}
						{trigger.canAddInstance && instances.length > 0 ? (
							<details
								{...css(accountDisclosureCss, {
									'--padding-top': spacing.sm,
									'--border-top': `1px solid ${colors.borderSubtle}`,
								})}
								data-testid={`package-trigger-add-instance-${trigger.trigger.kind}-${trigger.trigger.name}`}
							>
								<summary>Add another instance</summary>
								<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
									{trigger.trigger.kind === 'webhook' ? (
										<TextLink
											href={`/@${context.username}/${context.kodyId}/settings#webhooks`}
										>
											Mint another labeled URL in Settings
										</TextLink>
									) : (
										<>
											<p {...css(mutedCss)}>
												Adds another live copy that uses your default
												credentials. Then change that instance’s credential
												mapping on its card (saving one need at a time never
												mints a second copy).
											</p>
											<Button
												type="button"
												disabled={Boolean(context.enablementBusyKey)}
												variant="secondary"
												onClick={() => {
													context.setTriggerEnablement?.({
														trigger: trigger.trigger,
														state: 'on',
														createInstance: true,
													})
												}}
											>
												Add another instance
											</Button>
										</>
									)}
								</div>
							</details>
						) : null}
						{trigger.canEdit &&
						(trigger.trigger.kind === 'subscription' ||
							trigger.trigger.kind === 'webhook') ? (
							<AutomationExecutionSettings
								orgSlug={context.orgSlug}
								target={{
									kind: trigger.trigger.kind,
									packageId: context.kodyId,
									name: trigger.trigger.name,
								}}
							/>
						) : null}
					</AccountManagementPanel>
				)
			})}
		</>
	)
}

function NarrowEmailSenderForm(props: {
	enablementId: string
	busy: boolean
	onNarrow: (sender: NarrowedEmailSender) => void
}) {
	const [error, setError] = useState<string | null>(null)
	return (
		<form
			noValidate
			data-testid={`package-trigger-narrow-${props.enablementId}`}
			{...css({
				'--display': 'grid',
				'--gap': spacing.sm,
				'--justify-items': 'start',
			})}
			onSubmit={(event) => {
				event.preventDefault()
				const form = event.currentTarget
				if (!(form instanceof HTMLFormElement)) return
				const fields = new FormData(form)
				const kind =
					fields.get('senderKind') === 'domain' ? 'domain' : 'address'
				const raw = fields.get('senderValue')
				const value = normalizeNarrowedEmailSenderValue(
					kind,
					typeof raw === 'string' ? raw : '',
				)
				if (!value) {
					setError(
						kind === 'domain'
							? 'Enter a bare domain, like example.com.'
							: 'Enter an email address, like person@example.com.',
					)
					return
				}
				setError(null)
				props.onNarrow({ kind, value })
			}}
		>
			<p {...css({ '--margin': 0 })}>
				This rule came from your earlier inbox setup. You can limit it to one
				address or one domain. This rule then stops running for mail from anyone
				else.
			</p>
			<div {...css(rowCss, { '--align-items': 'end' })}>
				<Field label="Limit to">
					<Select name="senderKind" defaultValue="address">
						<option value="address">One address</option>
						<option value="domain">One domain</option>
					</Select>
				</Field>
				<Field label="Address or domain">
					<Input
						name="senderValue"
						autoComplete="off"
						placeholder="person@example.com"
						aria-invalid={error ? true : undefined}
					/>
				</Field>
				<Button type="submit" variant="secondary" disabled={props.busy}>
					Limit senders
				</Button>
			</div>
			{error ? (
				<p role="alert" {...css({ '--margin': 0, '--color': colors.danger })}>
					{error}
				</p>
			) : null}
		</form>
	)
}
