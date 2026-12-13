import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { trustConditionsSchema } from '#worker/ci-oidc/conditions.ts'
import {
	oidcIssuerPresets,
	type OidcIssuerPresetId,
} from '#worker/ci-oidc/issuers.ts'
import {
	createIssuer,
	createTrustRule,
	defaultTrustTokenLifetimeSeconds,
	deleteIssuer,
	deleteTrustRule,
	listIssuers,
	listTrustRules,
	maxTrustTokenLifetimeSeconds,
	minTrustTokenLifetimeSeconds,
	updateIssuer,
	updateTrustRule,
	type CiOidcCaller,
} from '#worker/ci-oidc/service.ts'
import { requireProfilesCaller } from '#worker/profiles/service.ts'
import { ProfileError } from '#worker/profiles/errors.ts'

const domain = capabilityDomainNames.profiles
const featureFlag = 'ci-oidc-exchange' as const
const guide = 'Guide: guide:ci_oidc.'

const keywords = [
	'ci',
	'oidc',
	'trusted publishing',
	'github actions',
	'token exchange',
	'workload identity',
	'profile',
]

const presetIds = Object.keys(oidcIssuerPresets) as [
	OidcIssuerPresetId,
	...Array<OidcIssuerPresetId>,
]

const pinsSchema = z
	.array(z.string())
	.max(20)
	.nullable()
	.describe(
		'Optional key pins: RFC 7638 SHA-256 JWK thumbprints. When set, Kody accepts only tokens signed by these keys. null clears the pin.',
	)

const lifetimeSchema = z
	.number()
	.int()
	.min(minTrustTokenLifetimeSeconds)
	.max(maxTrustTokenLifetimeSeconds)
	.describe(
		`Seconds the exchanged profile token lasts (default ${String(defaultTrustTokenLifetimeSeconds)}, at most ${String(maxTrustTokenLifetimeSeconds)}). The CLI exchanges again on expiry.`,
	)

const scopesSchema = z
	.array(z.string().min(1))
	.min(1)
	.max(64)
	.describe(
		'API token scopes the exchanged token gets, such as org:execute. The profile grants still decide what it can reach.',
	)

async function issuerCaller(ctx: CapabilityContext): Promise<CiOidcCaller> {
	const request = ctx.callerContext.request
	if (!request?.actor) {
		throw new ProfileError({
			status: 401,
			code: 'insufficient_scope',
			message: 'CI issuers need a signed-in person.',
		})
	}
	return {
		env: ctx.env,
		request,
		...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
	}
}

async function ruleCaller(ctx: CapabilityContext): Promise<CiOidcCaller> {
	const caller = await requireProfilesCaller(ctx)
	return {
		env: caller.env,
		request: caller.request,
		...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
	}
}

const profileOidcIssuerListCapability = defineDomainCapability(domain, {
	name: 'profileOidcIssuerList',
	contextRuns: 'allow',
	orgPermission: 'org:read',
	featureFlag,
	description: `List the CI OIDC issuers trust rules in this org can use: built-in issuers (GitHub Actions) and custom issuers the org added (labeled custom, with their URL). Each lists its identity claims (a rule needs one) and suggested claims. ${guide}`,
	keywords: [...keywords, 'issuer', 'list issuers'],
	readOnly: true,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({}),
	async handler(_args, ctx) {
		return { issuers: await listIssuers(await issuerCaller(ctx)) }
	},
})

const profileOidcIssuerCreateCapability = defineDomainCapability(domain, {
	name: 'profileOidcIssuerCreate',
	contextRuns: 'deny',
	orgPermission: 'org:write',
	featureFlag,
	description: `Add a custom CI OIDC issuer to this org (owners and admins). Kody reads its OpenID discovery document and keys over HTTPS (public hosts only) before saving. A built-in issuer URL cannot be added as custom. At most 10 per org. Owners are emailed. ${guide}`,
	keywords: [
		...keywords,
		'issuer',
		'add issuer',
		'gitlab',
		'circleci',
		'buildkite',
	],
	readOnly: false,
	idempotent: false,
	destructive: false,
	requiresLivePerson: true,
	inputSchema: z.object({
		issuer_url: z
			.string()
			.min(1)
			.max(500)
			.describe('Exact `iss` value the CI system puts in its tokens (https).'),
		label: z.string().trim().min(1).max(80).describe('Name shown to people.'),
		preset: z
			.enum(presetIds)
			.optional()
			.describe(
				'Claim preset (gitlab, circleci, buildkite, or generic). Default generic.',
			),
		pinned_key_thumbprints: pinsSchema.optional(),
	}),
	async handler(args, ctx) {
		return await createIssuer(await issuerCaller(ctx), args)
	},
})

const profileOidcIssuerUpdateCapability = defineDomainCapability(domain, {
	name: 'profileOidcIssuerUpdate',
	contextRuns: 'deny',
	orgPermission: 'org:write',
	featureFlag,
	description: `Rename a custom CI OIDC issuer or set or clear its key pins. The issuer URL cannot change; add a new issuer instead. ${guide}`,
	keywords: [...keywords, 'issuer', 'key pinning'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	requiresLivePerson: true,
	inputSchema: z.object({
		issuer_id: z.string().min(1).describe('Custom issuer id (oidci_...).'),
		label: z.string().trim().min(1).max(80).optional(),
		pinned_key_thumbprints: pinsSchema.optional(),
	}),
	async handler(args, ctx) {
		return await updateIssuer(await issuerCaller(ctx), args)
	},
})

const profileOidcIssuerDeleteCapability = defineDomainCapability(domain, {
	name: 'profileOidcIssuerDelete',
	contextRuns: 'deny',
	orgPermission: 'org:write',
	featureFlag,
	description: `Delete a custom CI OIDC issuer. Refused while any trust rule uses it. ${guide}`,
	keywords: [...keywords, 'issuer', 'delete issuer'],
	readOnly: false,
	idempotent: true,
	destructive: true,
	requiresLivePerson: true,
	inputSchema: z.object({
		issuer_id: z.string().min(1).describe('Custom issuer id (oidci_...).'),
	}),
	async handler(args, ctx) {
		return await deleteIssuer(await issuerCaller(ctx), args)
	},
})

const profileOidcTrustRuleListCapability = defineDomainCapability(domain, {
	name: 'profileOidcTrustRuleList',
	contextRuns: 'allow',
	orgPermission: 'profile:manage',
	featureFlag,
	description: `List the CI OIDC trust rules on one of your profiles: issuer, claim conditions, scopes, token lifetime, and last use. ${guide}`,
	keywords: [...keywords, 'trust rule', 'list trust rules'],
	readOnly: true,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({
		profile_id: z.string().min(1).describe('Profile id (prf_...).'),
	}),
	async handler(args, ctx) {
		return { rules: await listTrustRules(await ruleCaller(ctx), args) }
	},
})

const conditionsDescription =
	'Claim conditions that must all match: {claim, op: "equals", value}, {claim, op: "one_of", values}, or {claim, op: "glob", value} (* matches anything). One must be an exact match on an identity claim of the issuer (for GitHub Actions: repository_id, repository_owner_id, or sub); issuer-only rules are refused. Prefer numeric ids over names, and add ref, environment, or job_workflow_ref.'

const profileOidcTrustRuleCreateCapability = defineDomainCapability(domain, {
	name: 'profileOidcTrustRuleCreate',
	contextRuns: 'deny',
	orgPermission: 'profile:manage',
	featureFlag,
	description: `Let CI jobs act as one of your profiles: add a trust rule (issuer plus claim conditions). A job whose OIDC token matches can exchange it at POST /v1/oidc/token (or \`kody auth oidc\`) for a short-lived token bound to the profile. GitHub pull request runs are always refused. Owners are emailed. At most 20 rules per profile. ${guide}`,
	keywords: [...keywords, 'trust rule', 'add trust rule'],
	readOnly: false,
	idempotent: false,
	destructive: false,
	inputSchema: z.object({
		profile_id: z.string().min(1).describe('Profile id (prf_...).'),
		issuer: z
			.string()
			.min(1)
			.describe(
				'Issuer id from profileOidcIssuerList: a built-in id such as github-actions, or a custom issuer id (oidci_...).',
			),
		conditions: trustConditionsSchema.describe(conditionsDescription),
		scopes: scopesSchema,
		token_lifetime_seconds: lifetimeSchema.optional(),
		description: z.string().max(200).optional(),
	}),
	async handler(args, ctx) {
		return await createTrustRule(await ruleCaller(ctx), args)
	},
})

const profileOidcTrustRuleUpdateCapability = defineDomainCapability(domain, {
	name: 'profileOidcTrustRuleUpdate',
	contextRuns: 'deny',
	orgPermission: 'profile:manage',
	featureFlag,
	description: `Change a CI OIDC trust rule on one of your profiles. Omitted fields stay the same; conditions replace the whole list. Owners are emailed when the issuer, conditions, or scopes change. ${guide}`,
	keywords: [...keywords, 'trust rule', 'edit trust rule'],
	readOnly: false,
	idempotent: true,
	destructive: false,
	inputSchema: z.object({
		rule_id: z.string().min(1).describe('Trust rule id (oidctr_...).'),
		issuer: z.string().min(1).optional(),
		conditions: trustConditionsSchema
			.optional()
			.describe(conditionsDescription),
		scopes: scopesSchema.optional(),
		token_lifetime_seconds: lifetimeSchema.optional(),
		description: z.string().max(200).optional(),
	}),
	async handler(args, ctx) {
		return await updateTrustRule(await ruleCaller(ctx), args)
	},
})

const profileOidcTrustRuleDeleteCapability = defineDomainCapability(domain, {
	name: 'profileOidcTrustRuleDelete',
	contextRuns: 'deny',
	orgPermission: 'profile:manage',
	featureFlag,
	description: `Delete a CI OIDC trust rule. Tokens already exchanged keep working until they expire; revoke them with tokenRevoke if needed. ${guide}`,
	keywords: [...keywords, 'trust rule', 'delete trust rule'],
	readOnly: false,
	idempotent: true,
	destructive: true,
	inputSchema: z.object({
		rule_id: z.string().min(1).describe('Trust rule id (oidctr_...).'),
	}),
	async handler(args, ctx) {
		return await deleteTrustRule(await ruleCaller(ctx), args)
	},
})

export const profileOidcTrustCapabilities = [
	profileOidcIssuerListCapability,
	profileOidcIssuerCreateCapability,
	profileOidcIssuerUpdateCapability,
	profileOidcIssuerDeleteCapability,
	profileOidcTrustRuleListCapability,
	profileOidcTrustRuleCreateCapability,
	profileOidcTrustRuleUpdateCapability,
	profileOidcTrustRuleDeleteCapability,
] as const
