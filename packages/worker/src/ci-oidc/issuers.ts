/**
 * Issuer presets for CI OIDC token exchange. A preset lists the claims that
 * identify a workload (one must appear in every trust rule, so issuer-only
 * rules are refused), the claims worth matching, and claim values the
 * exchange always refuses. Built-in issuers are a preset plus a fixed issuer
 * URL every org can use; custom issuers are org-added URLs that pick a preset
 * (or `generic`, which only knows `sub`).
 */

export type OidcIssuerPresetId =
	| 'github-actions'
	| 'gitlab'
	| 'circleci'
	| 'buildkite'
	| 'generic'

type OidcClaimHint = { claim: string; description: string }

export type OidcIssuerPreset = {
	id: OidcIssuerPresetId
	label: string
	/** Claims that pin a rule to a workload; one is required, matched exactly. */
	identityClaims: ReadonlyArray<string>
	/** Claims the docs and UI suggest, identity claims first. */
	suggestedClaims: ReadonlyArray<OidcClaimHint>
	/** Claim values the exchange refuses whatever the rule says. */
	refuse?: (claims: Record<string, unknown>) => string | null
}

export const oidcIssuerPresets: Record<OidcIssuerPresetId, OidcIssuerPreset> = {
	'github-actions': {
		id: 'github-actions',
		label: 'GitHub Actions',
		identityClaims: ['repository_id', 'repository_owner_id', 'sub'],
		suggestedClaims: [
			{
				claim: 'repository_id',
				description:
					'Numeric repository id. Survives renames and transfers, unlike the name.',
			},
			{
				claim: 'repository_owner_id',
				description:
					'Numeric owner id. Pair with repository_id, never use the owner name alone.',
			},
			{ claim: 'ref', description: 'Git ref, for example refs/heads/main.' },
			{
				claim: 'environment',
				description:
					'Deployment environment, so environment protection rules apply.',
			},
			{
				claim: 'job_workflow_ref',
				description:
					'Workflow file and ref that ran the job, for example a reusable workflow.',
			},
		],
		// GitHub ID tokens do not say whether a pull request came from a
		// fork, and pull_request_target runs fork code with the base repo's
		// identity, so every pull request event is refused.
		refuse: (claims) =>
			claims.event_name === 'pull_request' ||
			claims.event_name === 'pull_request_target'
				? 'GitHub pull request runs cannot exchange tokens, since the token cannot prove the pull request is not from a fork.'
				: null,
	},
	gitlab: {
		id: 'gitlab',
		label: 'GitLab CI',
		identityClaims: ['project_id', 'namespace_id', 'sub'],
		suggestedClaims: [
			{ claim: 'project_id', description: 'Numeric project id.' },
			{ claim: 'namespace_id', description: 'Numeric group or user id.' },
			{ claim: 'ref', description: 'Branch or tag name.' },
			{ claim: 'ref_protected', description: '"true" for protected refs.' },
			{ claim: 'environment', description: 'Deployment environment.' },
		],
	},
	circleci: {
		id: 'circleci',
		label: 'CircleCI',
		identityClaims: ['oidc.circleci.com/project-id', 'sub'],
		suggestedClaims: [
			{
				claim: 'oidc.circleci.com/project-id',
				description: 'Project id (UUID).',
			},
			{
				claim: 'oidc.circleci.com/context-ids',
				description: 'Contexts the job uses.',
			},
			{
				claim: 'oidc.circleci.com/vcs-ref',
				description: 'Git ref of the pipeline.',
			},
		],
	},
	buildkite: {
		id: 'buildkite',
		label: 'Buildkite',
		identityClaims: ['organization_id', 'pipeline_id', 'sub'],
		suggestedClaims: [
			{ claim: 'organization_id', description: 'Organization id (UUID).' },
			{ claim: 'pipeline_id', description: 'Pipeline id (UUID).' },
			{ claim: 'build_branch', description: 'Branch the build ran on.' },
		],
	},
	generic: {
		id: 'generic',
		label: 'Generic OIDC',
		identityClaims: ['sub'],
		suggestedClaims: [
			{
				claim: 'sub',
				description: 'Subject the issuer assigns to the workload.',
			},
		],
	},
}

export type BuiltinOidcIssuer = {
	/** Stable id rules store as `builtin:<id>`. */
	id: string
	issuerUrl: string
	preset: OidcIssuerPresetId
}

export const builtinOidcIssuers: ReadonlyArray<BuiltinOidcIssuer> = [
	{
		id: 'github-actions',
		issuerUrl: 'https://token.actions.githubusercontent.com',
		preset: 'github-actions',
	},
]

export const builtinIssuerRefPrefix = 'builtin:'

export function findBuiltinOidcIssuer(id: string) {
	return builtinOidcIssuers.find((issuer) => issuer.id === id) ?? null
}

/** Issuer URLs compare by origin case-insensitively and path exactly. */
export function sameIssuerUrl(left: string, right: string) {
	try {
		const a = new URL(left)
		const b = new URL(right)
		return (
			a.origin.toLowerCase() === b.origin.toLowerCase() &&
			a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '')
		)
	} catch {
		return false
	}
}

export function isOidcIssuerPresetId(
	value: string,
): value is OidcIssuerPresetId {
	return Object.hasOwn(oidcIssuerPresets, value)
}
