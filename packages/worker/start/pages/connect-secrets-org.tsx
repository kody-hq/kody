/** @jsxImportSource @emotion/react */
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { Select } from '../components/input.tsx'
import { useShellData } from '../routes/__root.tsx'
import {
	orgIdentity,
	orgResourcePathForAccountPath,
	organizationsWithSignupFallback,
	type OrganizationSummary,
} from '#universal/org-pages.ts'
import type { AccountSecretsLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import {
	cardCss,
	cardTitleCss,
	descriptionCss,
} from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'
import {
	orderConnectOauthOrgs,
	orgOptionLabel,
	type ConnectOauthViewer,
} from './connect-oauth-org.tsx'

/**
 * The same approval link in `orgSlug`, narrowed to the names the viewer can
 * approve there: bulk approval refuses the whole request if one name lacks Write.
 */
function connectSecretsHrefForOrg(
	href: string,
	orgSlug: string,
	names: ReadonlyArray<string>,
) {
	const url = new URL(href, 'https://kody.local')
	url.searchParams.delete('org')
	url.searchParams.delete('name')
	url.searchParams.delete('names')
	if (names.length === 1) url.searchParams.set('name', names[0]!)
	else url.searchParams.set('names', names.join(','))
	return routes.orgConnectSecrets.href({ orgSlug }) + url.search
}

/** Credentials list in the org the approval read and wrote. */
export function connectSecretsCredentialsHref(data: AccountSecretsLoaderData) {
	const fallback = routes.accountCredentials.href()
	const slug = data.approvalOrg?.slug
	return (slug && orgResourcePathForAccountPath(fallback, slug)) || fallback
}

/**
 * Which org a `/@{slug}/-/connect/secrets` approval reads and writes. The path
 * names the org, so the chooser stays disabled and says why. When the named
 * secrets live in another org the viewer can approve in, the page says so and
 * links there.
 */
export function ConnectSecretsOrg(props: {
	data: AccountSecretsLoaderData
	href: string
}) {
	const { session } = useShellData()
	const organizations = session
		? orderConnectOauthOrgs(
				organizationsWithSignupFallback({
					organizations: session.organizations ?? [],
					username: session.username,
				}),
			)
		: []
	const viewer: ConnectOauthViewer = {
		displayName: session?.username ?? '',
		avatarUrl: session?.avatarUrl ?? null,
	}
	const current = props.data.approvalOrg ?? null
	const otherOrgs = props.data.approvalOtherOrgs ?? []
	if (!current) return null
	const currentOrg: OrganizationSummary = organizations.find(
		(org) => org.slug === current.slug,
	) ?? {
		slug: current.slug,
		displayName: null,
		role: null,
		personal: false,
	}
	const currentName = orgIdentity(currentOrg, viewer).name
	if (otherOrgs.length > 0) {
		return (
			<section css={cardCss} data-testid="connect-secrets-other-org">
				<h2 css={cardTitleCss}>Saved in another organization</h2>
				{otherOrgs.map((org) => (
					<div
						key={org.slug}
						css={{ display: 'grid', gap: spacing.sm }}
						data-testid="connect-secrets-other-org-match"
					>
						<p css={descriptionCss}>
							{org.names.map((name, index) => (
								<span key={name}>
									{index > 0 ? ', ' : null}
									<code>{name}</code>
								</span>
							))}{' '}
							{org.names.length === 1 ? 'is' : 'are'} not saved in{' '}
							<strong>{currentName}</strong>.{' '}
							{org.names.length === 1 ? 'It is' : 'They are'} saved in{' '}
							<strong>{org.displayName || `@${org.slug}`}</strong>.
						</p>
						<div>
							<Button
								href={connectSecretsHrefForOrg(props.href, org.slug, org.names)}
								variant="primary"
								size="md"
							>
								Open in {org.displayName || `@${org.slug}`}
							</Button>
						</div>
					</div>
				))}
			</section>
		)
	}
	if (current.fromLink) {
		return (
			<section css={cardCss} data-testid="connect-secrets-org">
				<Field
					label="Organization"
					description="This link names the organization that owns the secret, so the approval stays in it."
				>
					<Select
						name="org"
						value={current.slug}
						disabled
						onChange={() => {}}
						data-testid="connect-secrets-org-select"
					>
						<option value={current.slug}>
							{orgOptionLabel(currentOrg, viewer)}
						</option>
					</Select>
				</Field>
			</section>
		)
	}
	return null
}

/**
 * `/connect/secrets` without an org when several of the viewer's orgs hold the
 * named secrets. Choosing one opens the same request in that org's path.
 * Remove when: legacy `/connect/secrets` hits stay at zero.
 */
export function ConnectSecretsOrgChooser(props: {
	orgs: ReadonlyArray<{ slug: string; displayName: string | null }>
	preselected: string
	href: string
}) {
	const url = new URL(props.href, 'https://kody.local')
	const hidden = [...url.searchParams.entries()].filter(
		([key]) => key !== 'org',
	)
	return (
		<form
			method="get"
			action={routes.connectSecrets.href()}
			css={cardCss}
			data-testid="connect-secrets-org-chooser"
		>
			<p css={descriptionCss}>
				This link does not name an organization, and the secrets it names are
				saved in more than one of yours. Choose the organization this approval
				is for.
			</p>
			{hidden.map(([key, value], index) => (
				<input key={`${key}-${index}`} type="hidden" name={key} value={value} />
			))}
			<Field label="Organization">
				<Select
					name="org"
					defaultValue={props.preselected}
					data-testid="connect-secrets-org-select"
				>
					{props.orgs.map((org) => (
						<option key={org.slug} value={org.slug}>
							{org.displayName
								? `${org.displayName} (@${org.slug})`
								: `@${org.slug}`}
						</option>
					))}
				</Select>
			</Field>
			<div>
				<Button type="submit" variant="primary" size="md">
					Continue
				</Button>
			</div>
		</form>
	)
}
