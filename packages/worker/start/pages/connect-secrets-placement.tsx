import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { approveSecretAccess } from '#start/server/account-mutations'
import { approveCredentialPlacementRequest } from '#start/server/credential-placement'
import { connectSecretsHrefInput } from '../connect-input.ts'
import { connectSecretsQuery } from '../connect-approval-queries.ts'
import { usePageInvalidation } from '../page-invalidation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { buildHumanApprovalErrorAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import type { AccountSecretsLoaderData } from '#universal/loader-data.ts'
import { formatFillPlacementSummary } from '#universal/credential-fill-placement.ts'
import {
	type CredentialPlacementApprovalView,
	formatPlacementApprovalParts,
	type PlacementApprovalPart,
} from '#universal/credential-placement-approval.ts'
import {
	approvalRejectedHosts,
	approvalRequestedHosts,
} from '#client/routes/account-approval-shared.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import {
	cardCss,
	getAccentCalloutCss,
	pageDescriptionCss,
	pageEyebrowCss,
	pageHeaderCss,
	pageTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import {
	ConnectSecretsOrg,
	connectSecretsCredentialsHref,
} from './connect-secrets-org.tsx'

const pageProps = css(stackedPageCss, {
	'--max-width': '32rem',
	'--margin': '0 auto',
})

const headerProps = css(pageHeaderCss, {
	'--justify-items': 'center',
	'--text-align': 'center',
})

const [sectionClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()
const [labelClass] = css.compose({
	'--color': 'var(--color_text-muted)',
})()
const [listClass] = css.compose({
	'--margin': 0,
	'--padding-left': 'var(--space_lg)',
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
})()
const [rowClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'baseline',
	'--column-gap': 'var(--space_sm)',
	'--row-gap': 'var(--space_xs)',
})()
const [statusClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()
const [summaryClass] = css.compose({
	'--font-family': 'monospace',
	'--font-size': 'var(--size_sm)',
	'--overflow-wrap': 'anywhere',
})()
const warningCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.warning}`,
	'--background': `color-mix(in srgb, ${colors.warning} 10%, transparent)`,
	'--color': colors.warningText,
}

type Step = 'approve' | 'reject'

const mutationResources = [
	'loadSecretsPage',
	'loadOnboarding',
	'loadAccountPage',
] as const

function pendingHostsOf(data: AccountSecretsLoaderData) {
	const approval = data.approval
	if (!approval) return []
	const hosts = approvalRequestedHosts(approval)
	const named = approval.names.length > 0 ? approval.names : [approval.name]
	return hosts.filter((host) =>
		named.some((name) => {
			const secret = data.secrets.find(
				(item) => item.name === name && item.scope === approval.scope,
			)
			return secret != null && !secret.allowedHosts.includes(host)
		}),
	)
}

function pendingPartsOf(view: CredentialPlacementApprovalView) {
	const pending = new Set<PlacementApprovalPart>()
	for (const credential of view.credentials) {
		for (const part of credential.pendingParts) pending.add(part)
	}
	return view.parts.filter((part) => pending.has(part))
}

/**
 * `/connect/secrets?placement=`: the owner allows a credential to be filled
 * into the query, URL path, or body (and any requested hosts) in one click.
 */
export function ConnectSecretsPlacementApproval({
	data,
	href,
}: {
	data: AccountSecretsLoaderData
	href: string
}) {
	const invalidatePages = usePageInvalidation(mutationResources)
	const queryClient = useQueryClient()
	const { actorKey } = useRouteContext({ from: '__root__' })
	const capture = useSubmitterScope()
	const [message, setMessage] = useState<string | null>(null)
	const [completed, setCompleted] = useState<Step | null>(null)
	const view = data.placementApproval ?? null
	const pageInput = connectSecretsHrefInput(href)
	const orgSlug = pageInput.orgSlug
	const refresh = async () => {
		const queryKey = connectSecretsQuery(actorKey, pageInput).queryKey
		await queryClient.cancelQueries({ queryKey, exact: true })
		await Promise.all([
			queryClient.invalidateQueries({ queryKey, exact: true }),
			invalidatePages(),
		])
	}
	const approveHosts = useMutation({
		mutationFn: approveSecretAccess,
		gcTime: 0,
		retry: false,
	})
	const approvePlacement = useMutation({
		mutationFn: approveCredentialPlacementRequest,
		gcTime: 0,
		retry: false,
	})
	const submitting = approveHosts.isPending || approvePlacement.isPending

	const parts = view?.parts ?? []
	const partsLabel = formatPlacementApprovalParts(parts)
	const pendingParts = view ? pendingPartsOf(view) : []
	const pendingHosts = pendingHostsOf(data)
	const requestedHosts = data.approval
		? approvalRequestedHosts(data.approval)
		: []
	const rejectedHosts = data.approval
		? approvalRejectedHosts(data.approval)
		: []
	const credentials = view?.credentials ?? []
	const missingNames = view?.missingNames ?? []
	const elsewhereNames = new Set(
		data.approvalOtherOrgs?.flatMap((org) => org.names) ?? [],
	)
	const unsavedNames = missingNames.filter((name) => !elsewhereNames.has(name))
	const nothingPending =
		credentials.length > 0 &&
		pendingParts.length === 0 &&
		pendingHosts.length === 0
	// Allowed only once the re-read request shows nothing left to approve.
	const done =
		nothingPending &&
		missingNames.length === 0 &&
		rejectedHosts.length === 0 &&
		!data.approvalError
	const partlyDone =
		!done &&
		nothingPending &&
		(missingNames.length > 0 ||
			rejectedHosts.length > 0 ||
			Boolean(data.approvalError))
	const unconfirmed =
		completed === 'approve' && credentials.length > 0 && !nothingPending
			? 'Kody could not confirm this approval was saved. Try again.'
			: null
	const error = data.placementApprovalError ?? data.approvalError ?? unconfirmed
	const canApprove =
		!done &&
		completed !== 'reject' &&
		credentials.length > 0 &&
		(pendingParts.length > 0 || pendingHosts.length > 0)
	const single = credentials.length === 1 ? credentials[0] : null

	async function approve() {
		if (submitting || !view) return
		const isCurrent = capture()
		setMessage(null)
		try {
			// Placement first: it needs Write on each credential, so a refusal
			// stops before any host is allowed.
			const names = credentials
				.filter((credential) => credential.pendingParts.length > 0)
				.map((credential) => credential.name)
			if (names.length > 0) {
				await approvePlacement.mutateAsync({
					data: {
						orgSlug,
						names,
						parts: view.parts,
						credentialId: pageInput.placementCredentialId,
						...(pageInput.approval.scope === 'package'
							? {
									target: {
										scope: 'package',
										storagePackageId: pageInput.approval.storagePackageId,
									},
								}
							: {}),
					},
				})
			}
			if (pendingHosts.length > 0) {
				await approveHosts.mutateAsync({
					data: { orgSlug, refresh: pageInput },
				})
			}
			await refresh()
			if (isCurrent()) setCompleted('approve')
		} catch (caught) {
			if (isCurrent())
				setMessage(
					caught instanceof Error
						? caught.message
						: 'Unable to approve this request.',
				)
			await refresh()
		}
	}

	const title = done
		? 'Placement allowed'
		: partlyDone
			? 'Some of this request could not be allowed'
			: completed === 'reject'
				? 'Request declined'
				: single
					? `Allow ${single.name} in the request ${partsLabel}`
					: credentials.length > 1
						? `Allow these credentials in the request ${partsLabel}`
						: 'Allow credential placement'
	const description = partlyDone
		? 'Everything valid was allowed. Credentials that are not saved and hosts that are not valid were left out; fix those, then open the approval link again.'
		: done
			? `Kody can fill ${single ? single.name : 'these credentials'} into the request ${partsLabel} on requests to ${single ? 'its' : 'their'} allowed hosts.`
			: completed === 'reject'
				? 'Nothing changed. You can approve later from this same link.'
				: credentials.length > 0
					? `An agent asked to let Kody fill ${single ? 'this credential' : 'these credentials'} into the request ${partsLabel}. Kody keeps headers only until you approve here.`
					: 'Open a placement approval link from Kody to allow a credential in the query, URL path, or body.'

	return (
		<section {...pageProps} data-testid="connect-secrets-placement">
			<header {...headerProps}>
				<span {...css(pageEyebrowCss)}>Credential placement</span>
				<h1 {...css(pageTitleCss, { '--overflow-wrap': 'anywhere' })}>
					{title}
				</h1>
				<p {...css(pageDescriptionCss)}>{description}</p>
			</header>

			{completed ? null : <ConnectSecretsOrg data={data} href={href} />}

			{message || (error && !data.approvalOtherOrgs?.length) ? (
				<section
					{...css(cardCss, { '--border': `1px solid ${colors.danger}` })}
					data-testid="connect-secrets-placement-error"
				>
					<p {...css({ '--margin': 0, '--color': colors.danger })}>
						{message ?? error}
					</p>
					<ErrorAgentPromptButton
						prompt={buildHumanApprovalErrorAgentPrompt({
							activity:
								'Allowing a credential placement from a /connect/secrets approval link.',
							errorMessage: message ?? error ?? '',
							ids: { path: '/connect/secrets', orgSlug },
						})}
					/>
				</section>
			) : null}

			{view && (credentials.length > 0 || missingNames.length > 0) ? (
				<section {...css(cardCss)} data-testid="connect-secrets-placement-card">
					<div {...css({ '--display': 'grid', '--gap': spacing.md })}>
						{credentials.length > 0 ? (
							<div className={sectionClass}>
								<span className={labelClass}>
									{credentials.length === 1 ? 'Credential' : 'Credentials'}
								</span>
								<ul className={listClass}>
									{credentials.map((credential) => (
										<li key={credential.name}>
											<div className={rowClass}>
												<code {...css({ '--overflow-wrap': 'anywhere' })}>
													{credential.name}
												</code>
											</div>
											<div className={statusClass}>
												{credential.pendingParts.length === 0 || done ? (
													<>
														Fills{' '}
														<span className={summaryClass}>
															{formatFillPlacementSummary(
																done && credential.placementAfter
																	? credential.placementAfter
																	: credential.placement,
															)}
														</span>
													</>
												) : (
													<>
														Now{' '}
														<span className={summaryClass}>
															{formatFillPlacementSummary(credential.placement)}
														</span>
														{' → after approval '}
														<span className={summaryClass}>
															{formatFillPlacementSummary(
																credential.placementAfter,
															)}
														</span>
													</>
												)}
											</div>
										</li>
									))}
								</ul>
							</div>
						) : null}

						<div className={sectionClass}>
							<span className={labelClass}>Request part</span>
							<ul className={listClass}>
								{parts.map((part) => (
									<li key={part}>
										<strong {...css({ '--color': colors.text })}>
											{formatPlacementApprovalParts([part])}
										</strong>
									</li>
								))}
							</ul>
						</div>

						{requestedHosts.length > 0 ? (
							<div className={sectionClass}>
								<span className={labelClass}>
									{requestedHosts.length === 1 ? 'Host' : 'Hosts'}
								</span>
								<ul className={listClass}>
									{requestedHosts.map((host) => (
										<li key={host}>
											<div className={rowClass}>
												<strong
													{...css({
														'--color': colors.text,
														'--overflow-wrap': 'anywhere',
													})}
												>
													{host}
												</strong>
												<span className={statusClass}>
													{pendingHosts.includes(host) && !done
														? 'Will be allowed'
														: 'Allowed'}
												</span>
											</div>
										</li>
									))}
								</ul>
							</div>
						) : null}

						{rejectedHosts.length > 0 ? (
							<div
								{...css(getAccentCalloutCss({ accentColor: colors.danger }))}
								data-testid="connect-secrets-placement-rejected-hosts"
							>
								<span
									{...css({ '--color': colors.danger, '--font-weight': 600 })}
								>
									{rejectedHosts.length === 1
										? 'This host is not valid'
										: `${rejectedHosts.length} hosts are not valid`}
								</span>
								<ul className={listClass}>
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

						{unsavedNames.length > 0 ? (
							<div
								{...css(getAccentCalloutCss({ accentColor: colors.danger }))}
								data-testid="connect-secrets-placement-missing"
							>
								<span
									{...css({ '--color': colors.danger, '--font-weight': 600 })}
								>
									{unsavedNames.length === 1
										? 'No saved credential with this name'
										: 'No saved credentials with these names'}
								</span>
								<ul className={listClass}>
									{unsavedNames.map((name) => (
										<li key={name}>
											<code>{name}</code>
										</li>
									))}
								</ul>
								<span {...css({ '--color': colors.textMuted })}>
									Save the credential first, then open this link again.
								</span>
							</div>
						) : null}

						{canApprove &&
						(pendingParts.length > 0 || pendingHosts.length > 0) ? (
							<div
								{...css(warningCss)}
								role="note"
								data-testid="connect-secrets-placement-warning"
							>
								<strong>The host may store this value</strong>
								<span>
									A value sent in the query, URL path, or body can end up in the
									host&apos;s access logs or saved records. Allow it only when
									the host needs the credential there. Approving is your opt-in
									for this credential; agents can&apos;t approve it for you.
								</span>
							</div>
						) : null}
					</div>

					{canApprove ? (
						<div
							{...css({
								'--display': 'flex',
								'--gap': spacing.sm,
								'--flex-wrap': 'wrap',
							})}
						>
							<Button
								type="button"
								disabled={submitting}
								onClick={() => {
									void approve()
								}}
								variant="primary"
								size="md"
								data-testid="connect-secrets-placement-approve"
							>
								{submitting
									? 'Allowing…'
									: approveLabel({
											parts: pendingParts,
											hostCount: pendingHosts.length,
										})}
							</Button>
							<Button
								type="button"
								disabled={submitting}
								onClick={() => {
									setMessage(null)
									setCompleted('reject')
								}}
								variant="secondary"
								size="md"
							>
								Decline
							</Button>
						</div>
					) : (
						<Button
							href={connectSecretsCredentialsHref(data)}
							variant="secondary"
							size="md"
						>
							Back to credentials
						</Button>
					)}
				</section>
			) : null}
		</section>
	)
}

function approveLabel(input: {
	parts: ReadonlyArray<PlacementApprovalPart>
	hostCount: number
}) {
	const parts = formatPlacementApprovalParts(input.parts)
	if (input.hostCount === 0) return `Allow ${parts}`
	if (input.parts.length === 0)
		return input.hostCount === 1
			? 'Allow host'
			: `Allow ${input.hostCount} hosts`
	return input.hostCount === 1
		? `Allow host and ${parts}`
		: `Allow ${input.hostCount} hosts and ${parts}`
}
