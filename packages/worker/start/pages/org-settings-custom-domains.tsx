import { css, type TokenamiProperties } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import {
	addOrganizationDomain,
	syncOrganizationDomain,
	deleteOrganizationDomain,
} from '#start/server/org-settings-mutations'

import { useCallback, useState } from 'react'
import { orgDomainMutationOptions } from './org-domain-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import {
	useMutation,
	useQueryClient,
	type QueryKey,
} from '@tanstack/react-query'
import type { OrgSettingsCustomDomainsView } from '#universal/loader-data.ts'
import { orgBillingPath } from '#universal/org-pages.ts'
import {
	AccountManagementPanel,
	AccountManagementMessage,
	accountActionsCss,
} from './account-management-components.tsx'
import { fieldDescriptionCss } from '#universal/styles/style-primitives.ts'
import {
	CustomDomainRecords,
	CustomDomainStatusBadge,
} from '../components/custom-domain-status.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Input, Select } from '../components/input.tsx'

export function OrgSettingsCustomDomains({
	domains,
	slug,
	queryKey,
}: {
	domains: OrgSettingsCustomDomainsView
	slug: string
	queryKey: QueryKey
}) {
	const client = useQueryClient()
	const capture = useSubmitterScope()
	const [notice, setNotice] = useState<{
		text: string
		tone: 'info' | 'error'
	} | null>(null)
	const noticeRef = useCallback(
		(node: HTMLDivElement | null) => {
			if (node && notice) node.scrollIntoView({ block: 'nearest' })
		},
		[notice],
	)
	const [hostname, setHostname] = useState('')
	const [bindingKind, setBindingKind] = useState<'org' | 'app'>('org')
	const [packageId, setPackageId] = useState('')
	const [sslMethod, setSslMethod] = useState<'http' | 'txt'>('txt')
	const add = useMutation(
		orgDomainMutationOptions(client, queryKey, addOrganizationDomain),
	)
	const sync = useMutation(
		orgDomainMutationOptions(client, queryKey, syncOrganizationDomain),
	)
	const remove = useMutation(
		orgDomainMutationOptions(client, queryKey, deleteOrganizationDomain),
	)
	const isPending = add.isPending || sync.isPending || remove.isPending
	async function submit(
		run: () => Promise<unknown>,
		message: string,
		onSuccess?: () => void,
	) {
		const isCurrent = capture()
		setNotice(null)
		try {
			await run()
			if (!isCurrent()) return
			onSuccess?.()
			setNotice({ text: message, tone: 'info' })
		} catch (error) {
			if (isCurrent())
				setNotice({
					text:
						error instanceof Error
							? error.message
							: 'Unable to update custom domains.',
					tone: 'error',
				})
		}
	}
	return (
		<AccountManagementPanel title="Custom domains">
			<p {...css(fieldDescriptionCss)}>
				Add a hostname you own (not under Kody&apos;s own domains), then publish
				the DNS records shown for it at your DNS provider, set to DNS only. Kody
				checks pending domains every few minutes and emails org owners when one
				goes live. Sync checks right away.{' '}
				<TextLink reloadDocument href="/docs/package-app-custom-domains">
					Setup guide
				</TextLink>
			</p>
			{domains.hostnames.length ? (
				<ul data-testid="org-custom-hostnames" {...css(hostnameListCss)}>
					{domains.hostnames.map((row) => {
						const active = row.status.state === 'active'
						return (
							<li key={row.id} className={hostnameRowClass}>
								<div className={hostnameMetaClass}>
									<div className={hostnameHeadClass}>
										<strong className={handleValueClass}>{row.hostname}</strong>
										<CustomDomainStatusBadge status={row.status} />
									</div>
									<span className={identityDetailClass}>
										{row.bindingKind === 'app'
											? 'One app at /'
											: 'Private apps at /packages/…'}
									</span>
									{row.status.reason ? (
										<span className={identityDetailClass}>
											{row.status.reason}
										</span>
									) : null}
									{active ? null : (
										<div
											data-testid={`org-custom-hostname-verification-${row.id}`}
										>
											<CustomDomainRecords records={row.setupRecords} />
										</div>
									)}
								</div>
								<div className={hostnameActionsClass}>
									<Button
										type="button"
										variant="secondary"
										disabled={isPending}
										onClick={() =>
											void submit(
												() =>
													sync.mutateAsync({
														orgSlug: slug,
														id: row.id,
													}),
												'Custom domain status refreshed from Cloudflare.',
											)
										}
									>
										{sync.isPending && sync.variables.id === row.id
											? 'Syncing…'
											: 'Sync'}
									</Button>
									<Button
										type="button"
										variant="secondary"
										disabled={isPending}
										onClick={() =>
											void submit(
												() =>
													remove.mutateAsync({
														orgSlug: slug,
														id: row.id,
													}),
												'Custom domain removed.',
											)
										}
									>
										{remove.isPending && remove.variables.id === row.id
											? 'Removing…'
											: 'Remove'}
									</Button>
								</div>
							</li>
						)
					})}
				</ul>
			) : (
				<p {...css(mutedCopyCss)}>No custom domains yet.</p>
			)}
			{!domains.canAdd ? (
				<p
					data-testid="org-custom-domains-paid-only"
					{...css(fieldDescriptionCss)}
				>
					Custom domains need a paid plan.{' '}
					<TextLink reloadDocument href={orgBillingPath(slug)}>
						See plans
					</TextLink>
				</p>
			) : null}
			{domains.canAdd ? (
				<form
					{...css(formCss)}
					onSubmit={(event) => {
						event.preventDefault()
						if (isPending) return
						void submit(
							() =>
								add.mutateAsync({
									orgSlug: slug,
									hostname,
									bindingKind,
									packageId: bindingKind === 'app' ? packageId : undefined,
									sslMethod,
								}),
							'Custom domain added. Publish the DNS records shown for it (DNS only). Kody checks automatically and emails org owners when it goes live.',
							() => {
								setHostname('')
								setPackageId('')
							},
						)
					}}
				>
					<Field label="Hostname">
						<Input
							required
							value={hostname}
							placeholder="apps.example.com"
							onChange={(event) => setHostname(event.currentTarget.value)}
						/>
					</Field>
					<Field label="Binding">
						<Select
							value={bindingKind}
							onChange={(event) =>
								setBindingKind(
									event.currentTarget.value === 'app' ? 'app' : 'org',
								)
							}
						>
							<option value="org">Org (private apps at /packages/…)</option>
							<option value="app">App (one app at /)</option>
						</Select>
					</Field>
					{bindingKind === 'app' ? (
						<Field label="Package id">
							<Input
								required
								value={packageId}
								onChange={(event) => setPackageId(event.currentTarget.value)}
							/>
						</Field>
					) : null}
					<Field label="SSL method">
						<Select
							value={sslMethod}
							onChange={(event) =>
								setSslMethod(
									event.currentTarget.value === 'http' ? 'http' : 'txt',
								)
							}
						>
							<option value="txt">TXT (pre-validate)</option>
							<option value="http">HTTP</option>
						</Select>
					</Field>
					<div {...css(accountActionsCss)}>
						<Button type="submit" variant="primary" disabled={isPending}>
							{add.isPending ? 'Adding…' : 'Add domain'}
						</Button>
					</div>
				</form>
			) : null}
			{notice ? (
				<div ref={noticeRef}>
					<AccountManagementMessage tone={notice.tone}>
						{notice.text}
					</AccountManagementMessage>
				</div>
			) : null}
		</AccountManagementPanel>
	)
}

const mutedCopyCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
}

const formCss: TokenamiProperties = { '--display': 'grid', '--gap': spacing.lg }

const [handleValueClass] = css.compose({
	'--margin': 0,
	'--font-family': 'var(--font_mono)',
	'--color': 'var(--color_text)',
})()

const [identityDetailClass] = css.compose({
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
})()

const hostnameListCss: TokenamiProperties = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.md,
}

const [hostnameRowClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--padding-bottom': 'var(--space_md)',
	'--border-bottom': '1px solid var(--color_border)',
	'--last-child_border-bottom': 'none',
	'--last-child_padding-bottom': 0,
})()

const [hostnameMetaClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
})()

const [hostnameActionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
})()

const [hostnameHeadClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()
