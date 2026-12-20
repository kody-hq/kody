import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { buildHumanApprovalErrorAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import type { AccountSecretsLoaderData } from '#universal/loader-data.ts'

import {
	type ApprovalAction,
	type ApprovalView,
	allowHostsButtonLabel,
	allowPackagesButtonLabel,
	approvalRejectedHosts,
	approvalRequestedHosts,
	getScopeLabel,
} from '#client/routes/account-approval-shared.ts'
import { relocateAccountHref } from '#universal/org-pages.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	cardCss,
	getAccentCalloutCss,
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { accountDisclosureCss } from './account-management-components.tsx'

export function renderSecretApprovalCard(props: {
	approvalCard: ApprovalView
	packagesById: ReadonlyMap<string, { kodyId: string; name: string }>
	disabled: boolean
	onSubmit: (action: ApprovalAction) => void
}) {
	const { approvalCard, packagesById, disabled, onSubmit } = props
	const hosts = approvalHosts(approvalCard)
	const rejectedHosts = approvalRejectedHosts(approvalCard)
	const requestedPackageMetadata = approvalCard.requestedPackageId
		? packagesById.get(approvalCard.requestedPackageId)
		: null
	return (
		<section
			{...css({
				'--display': 'grid',
				'--gap': spacing.md,
				'--padding': spacing.lg,
				'--border-radius': radius.lg,
				'--border': `1px solid ${colors.primary}`,
				'--background-color': colors.primarySoftest,
			})}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2
					{...css({
						'--margin': 0,
						'--font-size': typography.fontSize.lg,
						'--font-weight': typography.fontWeight.semibold,
						'--color': colors.text,
					})}
				>
					{approvalCard.requestedPackageId
						? 'Allow package access'
						: 'Allow access'}
				</h2>
				{approvalCard.requestedPackageId ? (
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							Allow package{' '}
							<strong {...css({ '--color': colors.text })}>
								{requestedPackageMetadata?.kodyId ?? 'Unknown package'}
							</strong>{' '}
							{approvalCard.names.length > 1 ? (
								<>
									to use these {approvalCard.names.length} secrets from the{' '}
									{getScopeLabel(approvalCard.scope)} scope.
								</>
							) : (
								<>
									to use secret <code>{approvalCard.name}</code> from the{' '}
									{getScopeLabel(approvalCard.scope)} scope.
								</>
							)}
						</p>
						<code {...css({ '--color': colors.textMuted })}>
							{approvalCard.requestedPackageId}
						</code>
						{approvalCard.names.length > 1 ? (
							<ul
								{...css({
									'--margin': 0,
									'--padding-left': spacing.lg,
									'--display': 'grid',
									'--gap': spacing.xs,
								})}
							>
								{approvalCard.names.map((secretName) => (
									<li key={secretName}>
										<code>{secretName}</code>
									</li>
								))}
							</ul>
						) : null}
					</div>
				) : (
					<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							{hosts.length > 1
								? 'Let Kody use this secret at these hosts.'
								: hosts.length === 1
									? 'Let Kody use this connection at '
									: 'This approval link did not include a valid host.'}
							{hosts.length === 1 ? (
								<strong {...css({ '--color': colors.text })}>{hosts[0]}</strong>
							) : null}
							{hosts.length === 1 ? '.' : null}
						</p>
						{hosts.length > 1 ? (
							<ul
								{...css({
									'--margin': 0,
									'--padding-left': spacing.lg,
									'--display': 'grid',
									'--gap': spacing.xs,
								})}
							>
								{hosts.map((host) => (
									<li key={host}>
										<strong {...css({ '--color': colors.text })}>{host}</strong>
									</li>
								))}
							</ul>
						) : null}
						{rejectedHosts.length > 0 ? (
							<div
								{...css(getAccentCalloutCss({ accentColor: colors.danger }))}
								data-testid="secret-approval-rejected-hosts"
							>
								<span
									{...css({ '--color': colors.danger, '--font-weight': 600 })}
								>
									{rejectedHosts.length === 1
										? 'This host is not valid'
										: `${rejectedHosts.length} hosts are not valid`}
								</span>
								<ul
									{...css({
										'--margin': 0,
										'--padding-left': spacing.lg,
										'--display': 'grid',
										'--gap': spacing.xs,
									})}
								>
									{rejectedHosts.map((entry) => (
										<li key={entry.host}>
											<strong {...css({ '--color': colors.text })}>
												{entry.host}
											</strong>
											<span {...css({ '--color': colors.textMuted })}>
												: {entry.message}
											</span>
										</li>
									))}
								</ul>
							</div>
						) : null}
					</div>
				)}
				{approvalCard.requestedPackageId ? (
					approvalCard.names.length > 1 ? null : (
						<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							<span {...css({ '--color': colors.textMuted })}>
								Current allowed packages:
							</span>
							{approvalCard.currentAllowedPackages.length > 0 ? (
								<ul
									{...css({
										'--margin': 0,
										'--padding-left': spacing.lg,
										'--display': 'grid',
										'--gap': spacing.xs,
									})}
								>
									{approvalCard.currentAllowedPackages.map((packageId) => {
										const metadata = packagesById.get(packageId)
										return (
											<li key={packageId}>
												<span className={secretPackageIdentityClass}>
													<strong>
														{metadata?.kodyId ?? 'Unknown package'}
													</strong>
													<code>{packageId}</code>
												</span>
											</li>
										)
									})}
								</ul>
							) : (
								<span {...css({ '--color': colors.textMuted })}>None</span>
							)}
						</div>
					)
				) : (
					<details
						{...secretApprovalAdvancedProps}
						data-testid="secret-approval-advanced"
					>
						<summary>Advanced details</summary>
						<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
							Secret <code>{approvalCard.name}</code>
							{approvalCard.currentAllowedHosts.length > 0
								? ` · already allowed: ${approvalCard.currentAllowedHosts.join(', ')}`
								: ''}
						</p>
					</details>
				)}
			</div>
			<div
				{...css({
					'--display': 'flex',
					'--gap': spacing.sm,
					'--flex-wrap': 'wrap',
				})}
			>
				{approvalCard.requestedPackageId || hosts.length > 0 ? (
					<Button
						type="button"
						disabled={disabled}
						onClick={() => onSubmit('approve')}
						variant="primary"
					>
						{approvalCard.requestedPackageId
							? allowPackagesButtonLabel(approvalCard.names.length)
							: allowHostsButtonLabel(hosts.length, rejectedHosts.length)}
					</Button>
				) : null}
				<Button
					type="button"
					disabled={disabled}
					onClick={() => onSubmit('reject')}
					variant="secondary"
				>
					Reject
				</Button>
			</div>
		</section>
	)
}

function approvalHosts(approvalCard: ApprovalView) {
	return approvalRequestedHosts(approvalCard)
}

export function renderAlreadyAddedNotice(items: Array<string>) {
	return (
		<section
			role="status"
			{...css({
				'--display': 'grid',
				'--gap': spacing.sm,
				'--padding': spacing.lg,
				'--border-radius': radius.lg,
				'--border': `1px solid ${colors.primary}`,
				'--background-color': colors.primarySoftest,
			})}
		>
			<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
				<h2
					{...css({
						'--margin': 0,
						'--font-size': typography.fontSize.lg,
						'--font-weight': typography.fontWeight.semibold,
						'--color': colors.text,
					})}
				>
					Already added
				</h2>
				<p {...css({ '--margin': 0, '--color': colors.textMuted })}>
					This request is already complete for this secret.
				</p>
			</div>
			<ul
				{...css({
					'--margin': 0,
					'--padding-left': spacing.lg,
					'--color': colors.textMuted,
					'--display': 'grid',
					'--gap': spacing.xs,
				})}
			>
				{items.map((item) => (
					<li key={item}>{item}</li>
				))}
			</ul>
		</section>
	)
}

const [secretPackageIdentityClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--{&_code}_color': 'var(--color_text-muted)',
	'--{&_code}_overflow-wrap': 'anywhere',
})()

const secretApprovalAdvancedProps = css(accountDisclosureCss, {
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
})

const packageApprovalPageProps = css(stackedPageCss, {
	'--max-width': '32rem',
	'--margin': '0 auto',
})

const packageApprovalHeaderProps = css(pageHeaderCss, {
	'--justify-items': 'center',
	'--text-align': 'center',
})

export function isPackageSecretApprovalAlreadyGranted(input: {
	secrets: AccountSecretsLoaderData['secrets']
	approval: ApprovalView
}) {
	const packageId = input.approval.requestedPackageId?.trim()
	if (!packageId || input.approval.names.length === 0) return false
	return input.approval.names.every((name) =>
		input.secrets.some(
			(item) =>
				item.name === name &&
				item.scope === input.approval.scope &&
				item.allowedPackages.includes(packageId),
		),
	)
}

export function readPackageSecretApprovalView(input: {
	completed: ApprovalAction | null
	alreadyGranted: boolean
}) {
	const fullyAllowed = input.completed === 'approve' || input.alreadyGranted
	return {
		fullyAllowed,
		showBackToSecrets: fullyAllowed || input.completed === 'reject',
	}
}

export function renderPackageSecretApprovalPage(props: {
	currentHref: string
	orgSlug: string | null
	approval: ApprovalView | null
	approvalError: string | null
	packagesById: ReadonlyMap<string, { kodyId: string; name: string }>
	completed: ApprovalAction | null
	alreadyGranted: boolean
	submittingAction: ApprovalAction | null
	message: string | null
	onSubmit: (action: ApprovalAction) => void
}) {
	const {
		approval,
		approvalError,
		packagesById,
		completed,
		alreadyGranted,
		submittingAction,
		message,
		onSubmit,
	} = props
	const view = readPackageSecretApprovalView({
		completed,
		alreadyGranted,
	})
	const names = approval?.names.length
		? approval.names
		: approval?.name
			? [approval.name]
			: []
	const packageId = approval?.requestedPackageId ?? null
	const packageLabel = packageId
		? (packagesById.get(packageId)?.kodyId ?? packageId)
		: null

	return (
		<section
			{...packageApprovalPageProps}
			data-testid="account-secrets-package-approval"
		>
			<header {...packageApprovalHeaderProps}>
				<span {...css(pageEyebrowCss)}>Allow secret packages</span>
				<h1 {...css(pageTitleCss)}>
					{view.fullyAllowed
						? 'Access allowed'
						: completed === 'reject'
							? 'Request rejected'
							: 'Allow this package to use these secrets'}
				</h1>
				<p {...css(pageDescriptionCss)}>
					{view.fullyAllowed
						? 'This package can use the saved secrets below.'
						: completed === 'reject'
							? 'No package grant was added. You can allow later from this same link.'
							: approval
								? 'Kody only grants a user secret to a package you allow. Agents cannot do this for you.'
								: 'Open an approval link from Kody to allow a saved package to use a secret.'}
				</p>
			</header>

			{approvalError ? (
				<section
					{...css(cardCss, { '--border': `1px solid ${colors.danger}` })}
					data-testid="account-secrets-package-approval-error"
				>
					<p {...css({ '--margin': 0, '--color': colors.danger })}>
						{approvalError}
					</p>
					<ErrorAgentPromptButton
						prompt={buildHumanApprovalErrorAgentPrompt({
							activity:
								'Allowing a package to use saved secrets from an approval link.',
							errorMessage: approvalError,
							ids: {
								packageKodyId: packageLabel,
								path: '/account/secrets/approve',
								orgSlug: props.orgSlug,
							},
						})}
					/>
				</section>
			) : null}

			{message ? (
				<>
					<p {...css({ '--margin': 0, '--color': colors.danger })}>{message}</p>
					{approvalError ? null : (
						<ErrorAgentPromptButton
							prompt={buildHumanApprovalErrorAgentPrompt({
								activity:
									'Allowing a package to use saved secrets from an approval link.',
								errorMessage: message,
								ids: {
									packageKodyId: packageLabel,
									path: '/account/secrets/approve',
									orgSlug: props.orgSlug,
								},
							})}
						/>
					)}
				</>
			) : null}

			{approval && packageId ? (
				<section
					{...css(cardCss)}
					data-testid="account-secrets-package-approval-card"
				>
					<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
						<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							<span {...css({ '--color': colors.textMuted })}>
								{names.length === 1 ? 'Secret' : 'Secrets'}
							</span>
							<ul
								{...css({
									'--margin': 0,
									'--padding-left': spacing.lg,
									'--display': 'grid',
									'--gap': spacing.xs,
								})}
							>
								{names.map((name) => (
									<li key={name}>
										<code>{name}</code>
									</li>
								))}
							</ul>
						</div>
						<div {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							<span {...css({ '--color': colors.textMuted })}>Package</span>
							<strong {...css({ '--color': colors.text })}>
								{packageLabel}
							</strong>
						</div>
					</div>
					{view.showBackToSecrets ? (
						<Button
							href={relocateAccountHref('/account/secrets', props.currentHref)}
							variant="secondary"
							size="md"
						>
							Back to secrets
						</Button>
					) : (
						<div
							{...css({
								'--display': 'flex',
								'--gap': spacing.sm,
								'--flex-wrap': 'wrap',
							})}
						>
							{completed !== 'approve' ? (
								<Button
									type="button"
									disabled={submittingAction != null}
									onClick={() => {
										onSubmit('approve')
									}}
									variant="primary"
									size="md"
									data-testid="allow-secret-package"
								>
									{submittingAction === 'approve'
										? 'Allowing access…'
										: allowPackagesButtonLabel(names.length)}
								</Button>
							) : null}
							<Button
								type="button"
								disabled={submittingAction != null}
								onClick={() => {
									onSubmit('reject')
								}}
								variant="secondary"
								size="md"
							>
								Reject
							</Button>
						</div>
					)}
				</section>
			) : null}
		</section>
	)
}
