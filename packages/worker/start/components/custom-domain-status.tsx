import { css, type TokenamiProperties } from '@tokenami/css'
import { Table } from './table.tsx'
import { Badge } from './badge.tsx'
import { TextLink } from './text-link.tsx'

import type {
	PackageAppCustomDomainRecordView,
	PackageAppCustomDomainStatus,
	PackageAppCustomDomainView,
} from '#universal/package-app-custom-domain-status.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

const stateLabels: Record<PackageAppCustomDomainStatus['state'], string> = {
	pending: 'Pending',
	active: 'Active',
	needs_attention: 'Needs attention',
}

export function CustomDomainStatusBadge({
	status,
}: {
	status: PackageAppCustomDomainStatus
}) {
	const tone =
		status.state === 'active'
			? 'accent'
			: status.state === 'needs_attention'
				? 'warning'
				: 'neutral'
	return (
		<Badge tone={tone} data-custom-domain-state={status.state}>
			{stateLabels[status.state]}
		</Badge>
	)
}

/**
 * DNS records to publish. Shown only while a hostname is not active, so an
 * active domain stays a one-line status.
 */
export function CustomDomainRecords({
	records,
}: {
	records: ReadonlyArray<PackageAppCustomDomainRecordView>
}) {
	if (!records.length) return null
	return (
		<div className={recordsWrapClass}>
			<p className={recordsNoteClass}>
				Add these records at your DNS provider. Set each one to{' '}
				<strong>DNS only</strong> (proxy off, grey cloud in Cloudflare).
			</p>
			<Table {...css(recordsTableCss)}>
				<thead>
					<tr>
						<th scope="col">Type</th>
						<th scope="col">Name</th>
						<th scope="col">Value</th>
					</tr>
				</thead>
				<tbody>
					{records.map((record) => (
						<tr key={`${record.type}:${record.name}:${record.value}`}>
							<td>{record.type}</td>
							<td>
								<code>{record.relativeName}</code>
								{record.name !== record.relativeName ? (
									<span className={recordFullNameClass}>
										Full name: <code>{record.name}</code>
									</span>
								) : null}
							</td>
							<td>
								<code>{record.value}</code>
							</td>
						</tr>
					))}
				</tbody>
			</Table>
			<p className={recordsNoteClass}>
				Names are shown without your domain. Some providers want the full name
				instead, shown under each name.
			</p>
		</div>
	)
}

function formatCheckedAt(iso: string) {
	const ms = Date.parse(iso)
	if (!Number.isFinite(ms)) return null
	return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

/**
 * Status of one custom hostname: badge, plain reason, and (while not active)
 * the records to publish. Kody re-checks pending hostnames itself, so there
 * is no refresh control here.
 */
function CustomDomainSummary({
	domain,
}: {
	domain: PackageAppCustomDomainView
}) {
	const active = domain.status.state === 'active'
	const checkedAt = formatCheckedAt(domain.lastCheckedAt)
	return (
		<li className={domainRowClass} data-testid={`custom-domain-${domain.id}`}>
			<div className={domainHeadClass}>
				{active ? (
					<TextLink
						reloadDocument
						{...css(hostnameCss)}
						href={`https://${domain.hostname}/`}
						target="_blank"
						rel="noreferrer"
					>
						{domain.hostname}
					</TextLink>
				) : (
					<span {...css(hostnameCss)}>{domain.hostname}</span>
				)}
				<CustomDomainStatusBadge status={domain.status} />
			</div>
			{domain.status.reason ? (
				<p
					{...css(
						domain.status.state === 'needs_attention'
							? attentionReasonCss
							: reasonCss,
					)}
				>
					{domain.status.reason}
				</p>
			) : null}
			{active ? null : <CustomDomainRecords records={domain.records} />}
			{checkedAt ? (
				<p className={checkedClass}>
					{active ? 'Last checked' : 'Kody last checked'} {checkedAt}
				</p>
			) : null}
		</li>
	)
}

export function PackageCustomDomainsSection({
	domains,
	manageHref,
}: {
	domains: ReadonlyArray<PackageAppCustomDomainView>
	manageHref: string | null
}) {
	if (!domains.length) return null
	return (
		<section
			{...css(sectionCss)}
			data-testid="package-custom-domains"
			aria-labelledby="package-custom-domains-heading"
		>
			<h3 id="package-custom-domains-heading" className={headingClass}>
				Custom domain
			</h3>
			<ul className={listClass}>
				{domains.map((domain) => (
					<CustomDomainSummary key={domain.id} domain={domain} />
				))}
			</ul>
			<p className={checkedClass}>
				Kody checks pending domains every few minutes and emails the owners when
				one goes live.{' '}
				{manageHref ? (
					<TextLink reloadDocument href={manageHref}>
						Manage custom domains
					</TextLink>
				) : null}
			</p>
		</section>
	)
}

const sectionCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.md,
}

const [headingClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
})()

const [listClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': 'var(--space_md)',
})()

const [domainRowClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
})()

const [domainHeadClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const hostnameCss: TokenamiProperties = {
	'--font-family': typography.fontFamilyMono,
	'--color': colors.text,
	'--overflow-wrap': 'anywhere',
}

const reasonCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': typography.fontSize.sm,
	'--color': colors.textMuted,
	'--line-height': 1.5,
}

const attentionReasonCss: TokenamiProperties = css(reasonCss, {
	'--color': colors.warningText,
}).style

const [checkedClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_xs)',
	'--color': 'var(--color_text-muted)',
})()

const [recordsWrapClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--overflow-x': 'auto',
})()

const [recordsNoteClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
})()

const [recordFullNameClass] = css.compose({
	'--display': 'block',
	'--margin-top': '0.125rem',
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
	'--overflow-wrap': 'anywhere',
})()

const recordsTableCss: TokenamiProperties = {
	'--{&_code}_font-family': typography.fontFamilyMono,
	'--{&_code}_color': colors.text,
	'--{&_code}_overflow-wrap': 'anywhere',
}
