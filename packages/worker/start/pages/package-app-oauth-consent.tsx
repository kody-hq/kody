import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { useState } from 'react'
import { useServerFn } from '@tanstack/react-start'
import { decidePackageAppOauthConsent } from '#start/server/package-app-oauth'
import {
	AccountManagementHeader,
	AccountManagementShell,
	IdValue,
	MetadataGrid,
	accountActionsCss,
	accountDisclosureCss,
} from './account-management-components.tsx'
import type { PackageAppOauthConsentLoaderData } from '#universal/loader-data.ts'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Checkbox, Radio } from '../components/choice-controls.tsx'
import { getAccentEdgeCss } from '#universal/styles/style-primitives.ts'

export function PackageAppOauthConsentPage({
	data,
}: {
	data: PackageAppOauthConsentLoaderData
}) {
	const send = useServerFn(decidePackageAppOauthConsent)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [selectedScopes, setSelectedScopes] = useState(
		// Optional credential needs start unchecked; the visitor opts in.
		() =>
			new Set(
				data.optionalScopes
					.map(({ scope }) => scope)
					.filter((scope) => !scope.startsWith('need:')),
			),
	)
	const [selectedCredentialIds, setSelectedCredentialIds] = useState(
		() =>
			Object.fromEntries(
				data.executorNeeds.flatMap((need) =>
					need.recommendedCredentialId
						? [[need.key, need.recommendedCredentialId]]
						: [],
				),
			) as Record<string, string>,
	)
	const missingRequiredCredential = data.executorNeeds.some(
		(need) =>
			need.required &&
			!need.credentials.some(
				(credential) => credential.id === selectedCredentialIds[need.key],
			),
	)
	const missingSelectedCredential = data.executorNeeds.some((need) => {
		const isSelected = needIsAsked(need)
		return (
			isSelected &&
			!need.credentials.some(
				(credential) => credential.id === selectedCredentialIds[need.key],
			)
		)
	})
	function needIsAsked(need: (typeof data.executorNeeds)[number]) {
		return (
			need.required ||
			selectedScopes.has(need.scope) ||
			data.alreadyAllowedScopes.includes(need.scope)
		)
	}
	const needIsMissing = (need: (typeof data.executorNeeds)[number]) =>
		needIsAsked(need) &&
		!need.credentials.some(
			(credential) => credential.id === selectedCredentialIds[need.key],
		)
	async function submit(decision: 'approve' | 'deny') {
		if (busy) return
		setBusy(true)
		setError(null)
		try {
			const credentialFields = Object.fromEntries(
				data.executorNeeds.flatMap((need) => {
					const selected = selectedCredentialIds[need.key]
					return selected
						? [[`credential_need:${encodeURIComponent(need.key)}`, selected]]
						: []
				}),
			)
			const fields = {
				...data.hiddenFields,
				...credentialFields,
				selected_scopes: [
					...data.requiredScopes,
					...data.alreadyAllowedScopes,
					...selectedScopes,
				].join(' '),
			}
			await send({ data: { fields, decision } })
		} catch (failure) {
			setError(
				failure instanceof Error
					? failure.message
					: 'Unable to authorize this app.',
			)
		} finally {
			setBusy(false)
		}
	}
	const detailItems = [
		{
			label: 'Client ID',
			value: <IdValue value={data.clientId} label="client id" />,
		},
		{
			label: 'Package id',
			value: <IdValue value={data.kodyId} label="package id" />,
		},
		{
			label: 'Publisher handle',
			value: <IdValue value={data.publisherUsername} label="publisher" />,
		},
		{
			label: 'Redirect URI',
			value: <IdValue value={data.redirectUri} label="redirect uri" />,
		},
		{
			label: 'Scopes',
			value: <IdValue value={data.scopes.join(' ')} label="scopes" />,
		},
	]

	return (
		<AccountManagementShell layout="form" maxWidth="40rem">
			<AccountManagementHeader
				title={`Allow ${data.packageName}?`}
				description={`${data.packageName} wants to use your Kody account. Review what it can see, then allow or cancel.`}
			/>
			<section
				data-testid="package-app-oauth-consent"
				{...css({ '--display': 'grid', '--gap': spacing.lg })}
			>
				{data.device ? (
					<section
						data-testid="package-app-oauth-device"
						{...css(deviceCss)}
						aria-label="Sign-in on another device"
					>
						<h2 className={sectionHeadingClass}>
							Signing in on another device
						</h2>
						<p className={mutedClass}>
							Allowing signs that device in to {data.packageName} as you. You
							stay signed in here.
						</p>
						<dl {...css(deviceFactsCss)}>
							<dt>Code on that device</dt>
							<dd>
								<code
									{...css(deviceCodeCss)}
									data-testid="package-app-oauth-device-code"
								>
									{data.device.userCode}
								</code>
							</dd>
							<dt>Device</dt>
							<dd data-testid="package-app-oauth-device-requester">
								{data.device.requester}
							</dd>
						</dl>
						<p role="note" {...deviceWarningProps}>
							Only continue if you started this sign-in yourself on a device you
							control, and the code matches.
						</p>
					</section>
				) : null}
				<div {...css(identityRowCss)}>
					{data.iconUrl ? (
						<img
							src={data.iconUrl}
							alt=""
							width={48}
							height={48}
							{...css(iconCss)}
						/>
					) : (
						<span aria-hidden="true" {...iconFallbackProps}>
							{data.packageName.slice(0, 1).toUpperCase()}
						</span>
					)}
					<div
						{...css({
							'--display': 'grid',
							'--gap': spacing.xs,
							'--min-width': '0',
						})}
					>
						<strong
							{...css({
								'--margin': 0,
								'--font-size': typography.fontSize.lg,
								'--font-weight': typography.fontWeight.semibold,
								'--color': colors.text,
								'--overflow-wrap': 'anywhere',
							})}
						>
							{data.packageName}
						</strong>
						<p className={mutedClass}>
							Published by {data.publisherDisplayName} (@
							{data.publisherUsername})
						</p>
						{data.appDomain ? (
							<p className={mutedClass}>
								App domain <code {...css(codeCss)}>{data.appDomain}</code>
							</p>
						) : null}
						<p className={mutedClass}>Signed in as {data.viewerDisplayName}</p>
					</div>
				</div>

				<section {...css({ '--display': 'grid', '--gap': spacing.sm })}>
					<h2 className={sectionHeadingClass}>This app will be able to</h2>
					<p className={mutedClass}>
						Required: {data.requiredLabels.join('; ')}
					</p>
					{data.alreadyAllowedLabels.length > 0 ? (
						<p className={mutedClass}>
							Already allowed: {data.alreadyAllowedLabels.join('; ')}
						</p>
					) : null}
					<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
						{data.optionalScopes.map(({ scope, label }) => (
							<label
								key={scope}
								{...css({ '--display': 'flex', '--gap': spacing.sm })}
							>
								<Checkbox
									name="selected_scopes"
									value={scope}
									form="package-app-oauth-consent-form"
									checked={selectedScopes.has(scope)}
									onChange={(event) =>
										setSelectedScopes((current) => {
											const next = new Set(current)
											if (event.currentTarget.checked) next.add(scope)
											else next.delete(scope)
											return next
										})
									}
								/>
								<span>{label}</span>
							</label>
						))}
					</div>
					{data.optionalScopes.some(({ scope }) => scope === 'email') ? (
						<p className={mutedClass}>
							Email visibility does not grant permission to send email. If you
							revoke email access later, this app must stop using your address.
						</p>
					) : null}
				</section>
				{data.executorNeeds.map((need) => {
					const selected = selectedCredentialIds[need.key]
					const recommended = need.credentials.find(
						(credential) => credential.id === need.recommendedCredentialId,
					)
					const otherCandidates = need.credentials.filter(
						(credential) => credential.id !== need.recommendedCredentialId,
					)
					const missing = needIsMissing(need)
					const wanted = describeWantedCredential(need)
					return (
						<section
							key={need.key}
							aria-label={`Credentials for ${need.description}`}
							{...css({ '--display': 'grid', '--gap': spacing.sm })}
						>
							<h2 className={sectionHeadingClass}>
								{need.required
									? 'Required credentials'
									: 'Optional credentials'}
							</h2>
							<p className={mutedClass}>{need.description}</p>
							<p className={mutedClass}>Needs {wanted}.</p>
							{missing ? (
								<p
									role="status"
									data-testid={`package-app-oauth-need-missing-${need.key}`}
									{...needMissingProps}
								>
									{need.required
										? `Required: create ${wanted} to allow this app. Allow stays off until you choose one.`
										: `Choose ${wanted} or turn off this optional permission to continue.`}
								</p>
							) : null}
							{recommended ? (
								<label className={credentialChoiceClass}>
									<Radio
										name={`credential_need:${encodeURIComponent(need.key)}`}
										value={recommended.id}
										form="package-app-oauth-consent-form"
										checked={selected === recommended.id}
										onChange={() =>
											setSelectedCredentialIds((current) => ({
												...current,
												[need.key]: recommended.id,
											}))
										}
									/>
									<span>
										<strong>{recommended.name}</strong>
										<span className={mutedClass}>
											{' '}
											Used by {recommended.usedByApps} apps
										</span>
									</span>
								</label>
							) : (
								<p className={mutedClass}>
									No {need.provider} credential yet. Credentials without this
									provider are not listed.
								</p>
							)}
							{otherCandidates.length > 0 ? (
								// A native disclosure so the alternates work without page
								// JavaScript too.
								<details className={alternatesClass}>
									<summary>Choose another credential</summary>
									{otherCandidates.map((credential) => (
										<label
											key={credential.id}
											className={credentialChoiceClass}
										>
											<Radio
												name={`credential_need:${encodeURIComponent(need.key)}`}
												value={credential.id}
												form="package-app-oauth-consent-form"
												checked={selected === credential.id}
												onChange={() =>
													setSelectedCredentialIds((current) => ({
														...current,
														[need.key]: credential.id,
													}))
												}
											/>
											<span>
												<strong>{credential.name}</strong>
												<span className={mutedClass}>
													{' '}
													Used by {credential.usedByApps} apps
												</span>
											</span>
										</label>
									))}
								</details>
							) : null}
							<p className={mutedClass}>
								<a
									href={need.createUrl}
									target="_blank"
									rel="noreferrer"
									data-testid={`package-app-oauth-need-create-${need.key}`}
								>
									Create {wanted}
								</a>
								{need.createDestination
									? ` in @${need.createDestination}`
									: null}{' '}
								(opens in a new tab; come back and reload this page to choose
								it).
							</p>
						</section>
					)
				})}

				<details
					data-testid="package-app-oauth-consent-details"
					{...css(accountDisclosureCss)}
				>
					<summary>Details</summary>
					<MetadataGrid items={detailItems} />
				</details>

				<form
					id="package-app-oauth-consent-form"
					method="post"
					action={packageAppOauthPaths.authorize}
					onSubmit={(event) => {
						event.preventDefault()
						const decision = (
							event.nativeEvent as SubmitEvent
						).submitter?.getAttribute('value')
						if (decision === 'approve' || decision === 'deny')
							void submit(decision)
					}}
					{...css(accountActionsCss)}
				>
					{Object.entries(data.hiddenFields).map(([name, value]) => (
						<input key={name} type="hidden" name={name} value={value} />
					))}
					{[
						...new Set([...data.requiredScopes, ...data.alreadyAllowedScopes]),
					].map((scope) => (
						<input
							key={`selected:${scope}`}
							type="hidden"
							name="selected_scopes"
							value={scope}
						/>
					))}
					<Button
						disabled={busy || missingSelectedCredential}
						type="submit"
						name="decision"
						value="approve"
						data-testid="package-app-oauth-approve"
						aria-describedby={
							missingSelectedCredential
								? 'package-app-oauth-allow-blocked'
								: undefined
						}
						variant="primary"
						{...css(allowBlockedCss)}
					>
						Allow
					</Button>
					<Button
						disabled={busy}
						type="submit"
						name="decision"
						value="deny"
						data-testid="package-app-oauth-deny"
						variant="secondary"
					>
						Cancel
					</Button>
				</form>
				{data.billing ? (
					<p className={mutedClass} data-testid="package-app-oauth-who-pays">
						{data.billing.payer === 'visitor-org'
							? `Who pays: this app belongs to another organization, so your org (@${data.billing.orgSlug}) pays for the metered work your visits cause, like storage reads, outbound fetches, and email. The publisher pays to run the app itself.`
							: 'Who pays: the publisher pays for what this app runs for you. Signing in does not charge you.'}
					</p>
				) : null}
				<p
					className={mutedClass}
					data-testid="package-app-oauth-owner-visibility"
				>
					The app's owner can see that you connected, when you last used it, and
					what you allowed. They never see your credentials. You can revoke
					access anytime in Account &gt; Connected apps.
				</p>
				{missingSelectedCredential ? (
					<p id="package-app-oauth-allow-blocked" className={mutedClass}>
						{missingRequiredCredential
							? 'Allow is off until every required credential is chosen.'
							: 'Allow is off until each selected optional permission has a credential.'}
					</p>
				) : null}
				{error ? (
					<p role="alert" className={mutedClass}>
						{error}
					</p>
				) : null}
			</section>
		</AccountManagementShell>
	)
}

const deviceCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.background,
}

const deviceFactsCss = {
	'--margin': 0,
	'--display': 'grid',
	'--grid-template-columns': 'max-content minmax(0, 1fr)',
	'--column-gap': spacing.md,
	'--row-gap': spacing.xs,
	'--align-items': 'baseline',
	'--font-size': typography.fontSize.sm,
	'--{&_dt}_color': colors.textMuted,
	'--{&_dd}_margin': 0,
	'--{&_dd}_color': colors.text,
	'--{&_dd}_overflow-wrap': 'anywhere',
}

const deviceCodeCss = {
	'--font-family': typography.fontFamilyMono,
	'--font-size': typography.fontSize.lg,
	'--font-weight': typography.fontWeight.semibold,
	'--letter-spacing': '0.12em',
	'--color': colors.text,
}

const deviceWarningProps = css(
	{
		'--margin': 0,
		'--padding': `${spacing.xs} ${spacing.sm}`,
		'--border-radius': radius.md,
	},
	getAccentEdgeCss({ side: 'left', tone: 'warning' }),
	{
		'--background-color': colors.surface,
		'--color': colors.warningText,
		'--font-size': typography.fontSize.sm,
	},
)

const [alternatesClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--{&>summary}_cursor': 'pointer',
	'--{&>summary}_width': 'fit-content',
	'--{&>summary}_color': 'var(--color_primary-text)',
	'--{&>summary}_font-size': 'var(--size_sm)',
	'--{&>summary}_font-weight': 'var(--weight_semibold)',
})()

const identityRowCss = {
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': spacing.md,
	'--min-width': '0',
}

const iconCss = {
	'--width': '3rem',
	'--height': '3rem',
	'--border-radius': radius.md,
	'--object-fit': 'cover',
	'--background-color': colors.logoWell,
	'--flex-shrink': 0,
}

const iconFallbackProps = css(iconCss, {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.primaryText,
	'--background-color': colors.primarySoft,
})

const [mutedClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const codeCss = {
	'--font-family': typography.fontFamilyMono,
	'--font-size': typography.fontSize.sm,
	'--overflow-wrap': 'anywhere',
}

const [sectionHeadingClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_text)',
})()

function describeWantedCredential(need: {
	provider: string
	kindLabel: string | null
}) {
	return need.kindLabel
		? `a ${need.provider} ${need.kindLabel} credential`
		: `a ${need.provider} credential`
}

const needMissingProps = css(
	{
		'--margin': 0,
		'--padding': `${spacing.xs} ${spacing.sm}`,
		'--border-radius': radius.md,
	},
	getAccentEdgeCss({ side: 'left', tone: 'warning' }),
	{
		'--background-color': colors.surface,
		'--color': colors.warningText,
		'--font-size': typography.fontSize.sm,
	},
)

const allowBlockedCss = {
	'--disabled_opacity': 0.4,
	'--disabled_filter': 'grayscale(1)',
	'--disabled_box-shadow': 'none',
}

const [credentialChoiceClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': 'var(--space_sm)',
})()
