import { css } from '@tokenami/css'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { credentialPackageChoicesQuery } from '../credentials-query.ts'
import { SiteLink } from '../components/site-link.tsx'
import { AllowedPackagesPicker } from '../components/allowed-packages-picker.tsx'
import { Button } from '../components/button.tsx'
import type { ComboboxOption } from '../components/combobox.tsx'
import { Inline, Stack } from '../components/layout.tsx'
import { accountDisclosureCss } from './account-management-components.tsx'

import {
	credentialCreateKindSummary,
	type KeyFormState,
	writeCredentialCreateKind,
} from '#client/routes/connect-credential-shared.ts'
import {
	type CredentialKind,
	type CredentialListItem,
	credentialKinds,
	type ParsedCredentialCreateQuery,
} from '#universal/credential-contracts.ts'
import {
	type AccountCredentialsResponse,
	credentialKindLabel,
} from '#universal/credentials-list.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import {
	cardCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
const kindGridCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--grid-template-columns': 'repeat(auto-fill, minmax(14rem, 1fr))',
	'--margin': 0,
	'--padding': 0,
	'--border': 'none',
}
const kindOptionCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--color': colors.text,
	'--text-decoration': 'none',
	'--hover_border-color': colors.primary,
}
const kindOptionSelectedCss = css(kindOptionCss, {
	'--border-color': colors.primary,
	'--box-shadow': `inset 0 0 0 1px ${colors.primary}`,
}).style
const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()
function renderKindOption(input: {
	kind: CredentialKind
	selected: boolean
	href: string
}) {
	return (
		<li key={input.kind} {...css({ '--list-style': 'none' })}>
			<SiteLink
				href={input.href}
				aria-current={input.selected ? 'true' : undefined}
				data-testid={`credential-kind-${input.kind}`}
				{...css(input.selected ? kindOptionSelectedCss : kindOptionCss)}
			>
				<strong>{credentialKindLabel(input.kind)}</strong>
				<span {...css({ '--color': colors.textMuted })}>
					{credentialCreateKindSummary(input.kind)}
				</span>
			</SiteLink>
		</li>
	)
}
export function renderMatches(input: {
	matches: ReadonlyArray<CredentialListItem>
	orgSlug: string
}) {
	if (input.matches.length === 0) return null
	return (
		<section {...css(cardCss)} data-testid="connect-credential-matches">
			<p {...css({ '--margin': 0 })}>
				You already have{' '}
				{input.matches.length === 1
					? 'a credential'
					: `${input.matches.length} credentials`}{' '}
				from this provider. If one fits, you do not need a new one.
			</p>
			<ul {...css({ '--margin': 0, '--padding-left': spacing.lg })}>
				{input.matches.map((credential) => (
					<li key={credential.id}>
						<SiteLink
							href={orgResourcePath(
								input.orgSlug,
								'credentials',
								encodeURIComponent(credential.id),
							)}
						>
							{credential.name}
						</SiteLink>{' '}
						<span {...css({ '--color': colors.textMuted })}>
							({credentialKindLabel(credential.kind)})
						</span>
					</li>
				))}
			</ul>
		</section>
	)
}
/** The kind chooser: each option keeps the link's prefill. */
function renderKindList(input: {
	kinds: ReadonlyArray<CredentialKind>
	selected: CredentialKind | null
	href: string
}) {
	return (
		<ul {...css(kindGridCss)}>
			{input.kinds.map((kind) =>
				renderKindOption({
					kind,
					selected: kind === input.selected,
					href: writeCredentialCreateKind(input.href, kind),
				}),
			)}
		</ul>
	)
}
/**
 * The kind section: a locked link shows only its kind, a suggested kind shows
 * itself with the rest behind a disclosure, and no kind shows every option.
 */
export function renderKindChooser(input: {
	query: Pick<ParsedCredentialCreateQuery, 'kind' | 'kindLocked'>
	href: string
}) {
	const { kind, kindLocked } = input.query
	const selected = kind ?? 'secret'
	if (kindLocked) {
		return (
			<>
				<p className={mutedClass}>
					{`This link asks for a ${credentialKindLabel(selected)} credential.`}
				</p>
				{renderKindList({ kinds: [selected], selected, href: input.href })}
			</>
		)
	}
	if (kind) {
		return (
			<>
				<p className={mutedClass}>Suggested by the link.</p>
				{renderKindList({ kinds: [kind], selected, href: input.href })}
				<details
					{...css(accountDisclosureCss)}
					data-testid="connect-credential-other-kinds"
				>
					<summary>Use a different kind</summary>
					{renderKindList({
						kinds: credentialKinds.filter((other) => other !== kind),
						selected,
						href: input.href,
					})}
				</details>
			</>
		)
	}
	return (
		<>
			<p className={mutedClass}>
				A key fits most credentials. Pick another kind if it fits better.
			</p>
			{renderKindList({ kinds: credentialKinds, selected, href: input.href })}
		</>
	)
}
/**
 * Who can read an org credential: any package in the org, or only a picked
 * lock list. A package-private Key is not offered here; it is created from the
 * package's own Credentials tab, or by a link that names the package.
 */
export function PackageAccessField(input: {
	state: KeyFormState
	packages: AccountCredentialsResponse['packages']
	orgSlug: string
	/** Only a Key can belong to one package; other kinds can only be locked. */
	packageKeys: boolean
	update: (patch: Partial<KeyFormState>) => void
}) {
	const { state, packages, packageKeys, update } = input
	const { actorKey } = useRouteContext({ from: '__root__' })
	const [choicesOpened, setChoicesOpened] = useState(false)
	const choices = useQuery({
		...credentialPackageChoicesQuery(actorKey, { orgSlug: input.orgSlug }),
		enabled: choicesOpened || state.allowedPackages.length > 0,
	})
	if (packageKeys && state.packageScope === 'package') {
		const owner = packages.find((entry) => entry.id === state.packageId)
		return (
			<div data-testid="connect-credential-package-access" {...css(fieldCss)}>
				<span {...css(fieldLabelCss)}>Which packages can read it</span>
				<p className={mutedClass} data-testid="connect-credential-package-key">
					{owner ? (
						<>
							Only <code>{owner.kodyId}</code> can read this key. No other
							package or agent code reads it.
						</>
					) : (
						'This link makes a key for one package, so no other package or agent code reads it.'
					)}
				</p>
			</div>
		)
	}
	const options: Array<ComboboxOption> = (choices.data ?? packages).map(
		(entry) => ({
			id: entry.id,
			label: entry.kodyId,
			keywords: [entry.id, entry.name],
		}),
	)
	return (
		<Stack gap="sm" data-testid="connect-credential-package-access">
			<AllowedPackagesPicker
				id="connect-credential-allowed-package"
				radioName="connect-credential-package-access"
				scopeLegend="Which packages can read it"
				options={options}
				selected={state.allowedPackages}
				unknownLabel={
					<>
						Package{' '}
						{!state.replaceExisting || choices.data ? (
							<span
								{...css({
									'--color': colors.textMuted,
									'--font-weight': 'normal',
								})}
							>
								(not found in this org)
							</span>
						) : null}
					</>
				}
				noOptionsText={
					choices.data ? 'This org has no packages yet.' : undefined
				}
				onOpenChoices={() => {
					setChoicesOpened(true)
					if (choices.isError) void choices.refetch()
				}}
				choicesStatus={
					choices.data ? undefined : choices.isError ? (
						<Inline gap="sm" align="center">
							<span>Couldn't load packages.</span>
							<Button
								type="button"
								variant="secondary"
								size="xs"
								onClick={() => void choices.refetch()}
							>
								Try again
							</Button>
						</Inline>
					) : (
						'Loading packages...'
					)
				}
				onChange={(allowedPackages) => update({ allowedPackages })}
			/>
			<span className={mutedClass}>
				{state.allowedPackages.length > 0
					? 'Only the packages you select can read it. Switch to "Any package in this org" to remove all locks.'
					: 'Any package in this org can use it. Choose "Only selected packages" to lock it to specific packages.'}
			</span>
		</Stack>
	)
}
