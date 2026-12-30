import { z } from 'zod'
import { platformAppPreviewSchema } from '#worker/integrations/platform-app-preview.ts'
import { platformTokenOptionsSchema } from '#worker/integrations/platform-token-options.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	integrationFlowValues,
	tokenExchangeStyleValues,
} from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	platformOauthAppPublicSchema,
	toPlatformOauthAppPublic,
} from '#mcp/capabilities/integrations/platform-app-shared.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { savePlatformOauthAppWithLogo } from '#worker/integrations/platform-app-logo.ts'
import {
	PlatformOauthAppValidationError,
	platformOauthAppVisibilityValues,
} from '#worker/integrations/platform-apps.ts'
import { authFailureDetectionRuleSchema } from '#worker/integrations/auth-failure-detection.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const inputSchema = z
	.object({
		slug: z
			.string()
			.min(1)
			.describe('Stable slug users connect with (for example "github").'),
		newSlug: z
			.string()
			.min(1)
			.optional()
			.describe(
				'Rename the app as part of this save. The secret and logo carry over unless replaced. Existing connections keep their names. Use /connect/oauth?provider=<availableName>&platform=<newSlug> for new connections.',
			),
		provider: z.string().min(1).optional().describe('Provider family key.'),
		label: z.string().min(1).nullable().optional(),
		description: z
			.string()
			.min(1)
			.nullable()
			.optional()
			.describe(
				'Operator-authored note shown to users and agents before they connect — provider-specific limitations, scope caveats, and the like. Omit to keep the stored value, pass null to clear.',
			),
		clientId: z.string().min(1).describe('Provider OAuth client id.'),
		clientSecret: z
			.string()
			.nullable()
			.optional()
			.describe(
				'Plaintext client secret; stored encrypted and never returned by any capability. Omit to keep the stored value, pass null to clear it (public PKCE apps). Confidential apps may stage without a secret while enabled is false — the operator pastes credentials in /admin/platform-integrations before enabling.',
			),
		tokenUrl: z.string().url(),
		/** Empty string allowed for device-only apps (no authorization_code URL). */
		authorizeUrl: z.union([z.string().url(), z.literal('')]),
		deviceAuthorizationUrl: z
			.string()
			.url()
			.nullable()
			.optional()
			.describe(
				'RFC 8628 device authorization endpoint. Required when flow is "device"; omit to keep the stored value, pass null to clear.',
			),
		apiBaseUrl: z.string().url().nullable().optional(),
		flow: z.enum(integrationFlowValues),
		usePkce: z.boolean().nullable().optional(),
		tokenExchangeStyle: z.enum(tokenExchangeStyleValues).nullable().optional(),
		tokenOptions: platformTokenOptionsSchema
			.nullable()
			.optional()
			.describe(
				'Confidential apps can configure required scope selection, exact grant checks, JSON credentials, renewal, revocation or apiRoute. Device apps support only requireScopeSelection. Routing requires PKCE, no fixed API base, extra hosts or device endpoint, and hosts in the token issuer domain. A wildcard like *.api.example.com allows one label for API calls only. Omit to retain, null to clear.',
			),
		scopeSeparator: z.string().min(1).nullable().optional(),
		extraAuthorizeParams: z.record(z.string(), z.string()).optional(),
		allowedScopes: z
			.array(z.string())
			.optional()
			.describe('Scope superset connections may request (the verified menu).'),
		defaultScopes: z
			.array(z.string())
			.optional()
			.describe('Minimal scopes the connect flow requests by default.'),
		requiredHosts: z.array(z.string()).optional(),
		authFailureDetection: authFailureDetectionRuleSchema
			.nullable()
			.optional()
			.describe(
				'Optional declarative rule for detecting non-401 auth failures (JSON body checks or HTML login response hosts) that should trigger token refresh. Omit to keep the stored value, pass null to clear.',
			),
		enabled: z
			.boolean()
			.optional()
			.describe(
				'Hard kill for connect: disabled apps reject every new connect and are hidden everywhere. Defaults to enabled on create; pass false to stage a confidential app before its client secret exists. Do not disable to hide an app from discovery — use visibility: "draft".',
			),
		visibility: z
			.enum(platformOauthAppVisibilityValues)
			.optional()
			.describe(
				'Catalog visibility. Only enabled + "published" apps appear on onboarding, account integrations, and the /connect/oauth chooser. "draft" hides the app from discovery while existing connections keep working. Defaults to "draft" on create; omit to keep the stored value.',
			),
		preview: platformAppPreviewSchema
			.nullable()
			.optional()
			.describe(
				'Open browser sign-in for this enabled confidential draft to one workspace by stable org ID for up to 24 hours. Use an explicit platform link. Omit or pass null to close enrollment. Closing enrollment or disabling the app does not revoke existing grants. Disconnect test accounts and revoke provider access separately.',
			),
		logoBase64: z
			.string()
			.nullable()
			.optional()
			.describe(
				'Base64-encoded provider logo (SVG, PNG, JPEG, or WebP). Kody fits the image to 256px WebP before storage. Omit to keep the current logo, pass null to remove it.',
			),
	})
	.strict()

const outputSchema = z.object({
	app: platformOauthAppPublicSchema.extend({
		tokenOptions: platformTokenOptionsSchema.nullable(),
		preview: platformAppPreviewSchema.nullable(),
	}),
})

export const adminPlatformOauthAppSaveCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPlatformOauthAppSave',
		contextRuns: 'deny',
		description:
			'Create or update a platform (built-in) OAuth app. Once enabled and published, users can connect it through /connect/oauth without registering their own provider app; new apps start as drafts. The client secret is encrypted at rest outside the user secret store and is never returned. Admin-only.',
		keywords: [
			'admin',
			'platform',
			'oauth',
			'app',
			'built-in',
			'integration',
			'provision',
			'client secret',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPlatformOauthAppSave',
				async () => {
					try {
						const app = await savePlatformOauthAppWithLogo({
							db: ctx.env.APP_DB,
							env: ctx.env,
							newSlug: args.newSlug,
							sourceBytes:
								args.logoBase64 == null
									? args.logoBase64
									: base64ToBytes(args.logoBase64),
							app: {
								slug: args.slug,
								provider: args.provider,
								label: args.label,
								description: args.description,
								clientId: args.clientId,
								clientSecret: args.clientSecret,
								tokenUrl: args.tokenUrl,
								authorizeUrl: args.authorizeUrl,
								deviceAuthorizationUrl: args.deviceAuthorizationUrl,
								apiBaseUrl: args.apiBaseUrl,
								flow: args.flow,
								usePkce: args.usePkce,
								tokenExchangeStyle: args.tokenExchangeStyle,
								tokenOptions: args.tokenOptions,
								scopeSeparator: args.scopeSeparator,
								extraAuthorizeParams: args.extraAuthorizeParams,
								allowedScopes: args.allowedScopes,
								defaultScopes: args.defaultScopes,
								requiredHosts: args.requiredHosts,
								authFailureDetection: args.authFailureDetection,
								enabled: args.enabled,
								visibility: args.visibility,
								preview: args.preview,
							},
						})
						return {
							app: {
								...toPlatformOauthAppPublic(app),
								tokenOptions: app.tokenOptions ?? null,
								preview: app.preview ?? null,
							},
						}
					} catch (error) {
						// Staging/enable mistakes (secretless confidential while
						// enabled, empty required fields) are caller-clearable —
						// keep them off Sentry via McpCallerError.
						if (error instanceof PlatformOauthAppValidationError) {
							throw new McpCallerError(error.message, { cause: error })
						}
						throw error
					}
				},
				{
					successReason: ({ app }) =>
						app.preview
							? `platform_oauth_app=${app.slug} preview_org=${app.preview.orgId} preview_until=${app.preview.expiresAt}`
							: `platform_oauth_app=${app.slug}`,
				},
			)
		},
	},
)
