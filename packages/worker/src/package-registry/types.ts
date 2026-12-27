import { parsePackageJobSchedule } from '@kody-internal/shared/jobs/package-job-schedule.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { mcpServerNamePattern } from '@kody-internal/shared/mcp-servers.ts'
import { normalizePackageAppAssetsPath } from '@kody-internal/shared/package-app-assets-declaration.ts'
import { webhookSignedPayloadValues } from '@kody-internal/shared/webhook-signed-payload.ts'
import { z } from 'zod'
import { getAutomationExecutionSchema } from '#worker/execution-contexts/automation-execution-schema.ts'
import { communityPackageCategories } from '#universal/community-categories.ts'
import type { ForkListingRelation } from '#universal/community-listing-ahead.ts'
import { credentialFillPlacementViewSchema } from '#universal/credential-fill-placement.ts'
import { fileIdSchema, fileNameSchema } from '#universal/files.ts'
import { lazyInitializer } from '#worker/lazy-initializer.ts'
import { getPackageAppIdError } from '@kody-internal/shared/package-app-id.ts'

export type { WebhookSignedPayload } from '@kody-internal/shared/webhook-signed-payload.ts'

export const kodyPackageIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Zod wrapper around the shared package-job schedule parser so publish and
 * `kody dev check` stay on one accept/reject set.
 */
export const getPackageJobScheduleSchema = lazyInitializer(() =>
	z.unknown().transform((schedule, ctx) => {
		const parsed = parsePackageJobSchedule(schedule)
		if (!parsed.ok) {
			ctx.addIssue({
				code: 'custom',
				message: parsed.message,
				fatal: parsed.code === 'once_removed',
			})
			return z.NEVER
		}
		return parsed.schedule
	}),
)

const getPackageJobDefinitionSchema = lazyInitializer(() =>
	z.object({
		entry: z.string().min(1),
		schedule: getPackageJobScheduleSchema(),
		timezone: z.string().min(1).optional(),
		enabled: z.boolean().optional(),
		execution: getAutomationExecutionSchema().optional(),
	}),
)

/**
 * A bare package specifier the browser bundle leaves as an `import` for the
 * page's import map to resolve (for example `lit`). Relative
 * paths, URLs, and Worker-only schemes are not externals: the first two need
 * no declaration and the last never belong in a browser graph.
 */
const getPackageAppClientExternalSchema = lazyInitializer(() =>
	z
		.string()
		.trim()
		.min(1)
		.refine(
			(specifier) =>
				!specifier.startsWith('.') &&
				!specifier.startsWith('/') &&
				!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier),
			{
				message:
					'kody.app.client.externals entries must be bare package specifiers such as "lit" or "preact/hooks" (no relative paths, URLs, or kody:/cloudflare:/node: schemes).',
			},
		),
)

const getPackageAppClientDefinitionSchema = lazyInitializer(() =>
	z.object({
		/** Browser entry (`.ts`/`.tsx`/`.js`/`.jsx`). */
		entry: z.string().trim().min(1),
		/**
		 * Bare specifiers kept as external `import`s in the bundled module so an
		 * import map on the page resolves them. Matches the specifier and its
		 * subpaths (`preact` also covers `preact/hooks`).
		 */
		externals: z.array(getPackageAppClientExternalSchema()).optional(),
	}),
)

/**
 * Slot names land inside `{{secret:NAME}}`-style placeholders, so they use the
 * placeholder name characters. `@` and `/` stay out: `@me/NAME` and
 * `{{secret/provider:ref}}` are reference grammar, not names.
 */
export const packageCredentialSlotNamePattern = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/

/** A built-in Kody capability name, e.g. `secretList`. */
const packageAppCapabilityNamePattern = /^[A-Za-z][A-Za-z0-9_]{0,99}$/

/**
 * The tool part of an MCP tool capability (`mcpServerToolName`): word
 * characters, up to the MCP spec's 128-character tool name plus the
 * 9-character `_<fnv1a>` suffix added when a name has to be rewritten.
 */
const mcpToolCapabilitySegment = '[A-Za-z0-9_]{1,137}'

/**
 * An MCP server tool as `kody.mcp[server].$tools[tool](...)` calls it:
 * `mcp:<server>:<tool>`, where `<server>` is the connected server's name
 * (`mcpServerNamePattern`).
 */
const packageMcpToolCapabilityNamePattern = new RegExp(
	`^mcp:${mcpServerNamePattern.source.replace(/^\^|\$$/g, '')}:${mcpToolCapabilitySegment}$`,
)

/** A name `kody.capabilities` / `kody.app.capabilities` may list. */
export function isPackageCapabilityDeclarationName(name: string) {
	return (
		packageAppCapabilityNamePattern.test(name) ||
		packageMcpToolCapabilityNamePattern.test(name)
	)
}

function packageCapabilityDeclarationIssue(name: string) {
	if (name.startsWith('mcp:')) {
		if (name.endsWith(':*')) {
			return `"${name}" is not a valid capability: list each MCP tool by name ("mcp:<server>:<tool>"); wildcards are not supported.`
		}
		return `"${name}" is not a valid MCP tool capability: use "mcp:<server>:<tool>" with the lowercase server name (letters, digits, -) and the tool name (letters, digits, _), for example "mcp:home:court_get_status".`
	}
	return `"${name}" is not a valid capability: use a Kody capability name like "secretList" or an MCP tool as "mcp:<server>:<tool>", for example "mcp:home:court_get_status".`
}

const getPackageCapabilityDeclarationsSchema = lazyInitializer(() =>
	z
		.array(
			z
				.string()
				.trim()
				.superRefine((name, ctx) => {
					if (isPackageCapabilityDeclarationName(name)) return
					ctx.addIssue({
						code: 'custom',
						message: packageCapabilityDeclarationIssue(name),
					})
				}),
		)
		.max(100),
)

/** Lowercase so the consent scope `need:<key>` reads the same everywhere. */
export const packageAppVisitorNeedKeyPattern = /^[a-z][a-z0-9-]{0,39}$/

const getPackageAppVisitorNeedSchema = lazyInitializer(() =>
	z
		.strictObject({
			/** Plain words for the consent screen: what the app will do. */
			description: z.string().trim().min(1).max(200),
			/** A `kody.credentials` key resolved from the visitor's own credentials. */
			credential: z.string().regex(packageCredentialSlotNamePattern).optional(),
			/** A Kody capability run as the visitor. */
			capability: z.string().regex(packageAppCapabilityNamePattern).optional(),
		})
		.refine(
			(need) =>
				(need.credential === undefined) !== (need.capability === undefined),
			{
				message:
					'A visitor need names exactly one of credential or capability.',
			},
		),
)

/** `kody.app.realtime.anonymous` values. */
const packageAppAnonymousRealtimeModes = ['receive', 'two-way'] as const

export type PackageAppAnonymousRealtimeMode =
	(typeof packageAppAnonymousRealtimeModes)[number]

const getPackageAppPathSchema = lazyInitializer(() =>
	z
		.string()
		.trim()
		.max(512)
		.regex(/^\/(?!\/)[^\s\\]*$/, 'Use a path inside the app, like /menubar.'),
)

const getPackageAppAssetsPathSchema = lazyInitializer(() =>
	z.string().transform((path, ctx) => {
		const normalized = normalizePackageAppAssetsPath(path)
		if (normalized !== null && !/[?*[\]{}]/.test(normalized)) return normalized
		ctx.addIssue({
			code: 'custom',
			message: 'Expected a relative directory path, not a glob.',
		})
		return z.NEVER
	}),
)

const getPackageAppIdSchema = lazyInitializer(() =>
	z.string().superRefine((appId, ctx) => {
		const message = getPackageAppIdError(appId)
		if (message) ctx.addIssue({ code: 'custom', message })
	}),
)

const getPackageAppClientSchema = lazyInitializer(() =>
	z.union([z.string().trim().min(1), getPackageAppClientDefinitionSchema()]),
)

const getPackageAppAssetsSchema = lazyInitializer(() =>
	z.union([
		z.string().trim().min(1),
		z.object({
			directory: getPackageAppAssetsPathSchema(),
			immutable: z.array(getPackageAppAssetsPathSchema()).min(1),
		}),
	]),
)

/**
 * `type: "mcp"`: an app that renders inside an MCP host through Kody's one
 * predeclared shell (`ui://kody/app-shell`). It is client only: there is no
 * server entry, no hosted URL, and nothing is server rendered. Tool results
 * carry its data and actions, and a click asks the host to call a Kody tool.
 */
export const getPackageMcpAppDefinitionSchema = lazyInitializer(() =>
	z.strictObject({
		type: z.literal('mcp'),
		/** Browser entry bundled to one ESM module the shell imports. */
		client: getPackageAppClientSchema(),
		/** Static files the client may load from the app's asset path. */
		assets: getPackageAppAssetsSchema().optional(),
		title: z.string().trim().min(1).max(100).optional(),
		description: z.string().trim().min(1).max(500).optional(),
		/** Kody capabilities the app's actions may call, shown for approval. */
		capabilities: getPackageCapabilityDeclarationsSchema().optional(),
	}),
)

export type PackageMcpAppDefinition = z.infer<
	ReturnType<typeof getPackageMcpAppDefinitionSchema>
>

export const getPackageAppDefinitionSchema = lazyInitializer(() =>
	z.object({
		/** Omitted or `"web"`: a server app with a fetch handler. */
		type: z.literal('web').optional(),
		prewarm: z.boolean().optional(),
		/**
		 * Server entry bundled for the package-app isolate. The default export
		 * is a fetch handler (a function, `{ fetch }`, or a named `fetch`
		 * export). The host strips the app mount before forwarding, so every
		 * entry sees `/notes` for `/packages/<id>/notes`.
		 */
		entry: z.string().trim().min(1),
		/**
		 * Browser entry the platform bundles to a fingerprinted ESM module served
		 * under `<appBasePath>/_assets/`. A path string, or an object when the
		 * client needs `externals` for an import map.
		 */
		client: z
			.union([z.string().trim().min(1), getPackageAppClientDefinitionSchema()])
			.optional(),
		/**
		 * Directory of static files served as-is under `<appBasePath>/_assets/`
		 * (no bundling; content types inferred from the extension).
		 */
		assets: z
			.union([
				z.string().trim().min(1),
				z.object({
					directory: getPackageAppAssetsPathSchema(),
					immutable: z.array(getPackageAppAssetsPathSchema()).min(1),
				}),
			])
			.optional(),
		/**
		 * Cookie names the app's page scripts must read. Kody normally adds
		 * HttpOnly to cookies that look like sign-in or session cookies; names
		 * listed here are left as set and still shown on the owner dashboard.
		 * Use the name without the Kody cookie prefix.
		 */
		cookies: z
			.object({
				clientReadable: z
					.array(z.string().trim().min(1).max(128))
					.max(20)
					.optional(),
			})
			.optional(),
		/**
		 * Kody capabilities the app may call as the person it runs as (its
		 * publisher unless an owner chose someone else). Anything not listed
		 * never runs with that person's authority.
		 */
		capabilities: getPackageCapabilityDeclarationsSchema().optional(),
		files: z
			.strictObject({
				readFolders: z
					.array(
						z.strictObject({
							id: fileIdSchema,
							name: fileNameSchema.optional(),
						}),
					)
					.max(20)
					.optional(),
			})
			.optional(),
		/**
		 * What the app may do with a signed-in visitor's own data, by key. Each
		 * key is its own Sign in with Kody consent scope (`need:<key>`), shown to
		 * the visitor in plain words. Without consent the app only sees who is
		 * visiting.
		 */
		visitorNeeds: z
			.record(
				z.string().regex(packageAppVisitorNeedKeyPattern),
				getPackageAppVisitorNeedSchema(),
			)
			.optional(),
		/**
		 * Realtime settings. `anonymous` lets visitors who are not signed in to
		 * the owning org open the app's `/ws` sockets on an internet-visible app:
		 * `"receive"` gets broadcasts only and never runs app hooks, `"two-way"`
		 * also delivers their messages to the realtime hooks. Off by default, part
		 * of the approved capability set, and ignored unless the app is
		 * internet-visible.
		 */
		realtime: z
			.strictObject({
				anonymous: z.enum(packageAppAnonymousRealtimeModes).optional(),
			})
			.optional(),
		/**
		 * Kody desktop app install settings. `icon` is a path the app serves (like
		 * `/icons/icon-512.png`) used for the launcher instead of `.kody/icon`.
		 * `menuBar` is a page the desktop app offers as a menu-bar popover after
		 * install, once the person grants the menu bar permission.
		 */
		desktop: z
			.strictObject({
				name: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.regex(/^[^\p{Cc}]+$/u)
					.optional(),
				icon: getPackageAppPathSchema().optional(),
				window: z
					.strictObject({
						width: z.number().int().min(320).max(2400).optional(),
						height: z.number().int().min(240).max(1600).optional(),
						minWidth: z.number().int().min(320).max(2400).optional(),
						minHeight: z.number().int().min(240).max(1600).optional(),
						resizable: z.boolean().optional(),
						titleBarStyle: z
							.enum(['default', 'hidden', 'hiddenInset'])
							.optional(),
					})
					.optional(),
				backgroundColor: z
					.string()
					.regex(/^#[0-9a-fA-F]{6}$/)
					.optional(),
				menu: z
					.array(
						z.union([
							z.strictObject({
								label: z
									.string()
									.trim()
									.min(1)
									.max(80)
									.regex(/^[^\p{Cc}]+$/u),
								path: getPackageAppPathSchema().refine(
									(path) =>
										!/\p{Cc}/u.test(path) &&
										!/(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/i.test(
											path.split(/[?#]/)[0] ?? '',
										),
									'Use a path inside the app, without dot segments.',
								),
							}),
							z.strictObject({ type: z.literal('separator') }),
							z.strictObject({
								role: z.enum([
									'undo',
									'redo',
									'cut',
									'copy',
									'paste',
									'selectAll',
									'reload',
									'togglefullscreen',
								]),
							}),
						]),
					)
					.max(20)
					.optional(),
				menuBar: z
					.strictObject({
						path: getPackageAppPathSchema(),
						tooltip: z.string().trim().min(1).max(120).optional(),
					})
					.optional(),
			})
			.optional(),
	}),
)
export type PackageAppVisitorNeed = z.infer<
	ReturnType<typeof getPackageAppVisitorNeedSchema>
>

const getPackageSecretMountDefinitionSchema = lazyInitializer(() =>
	z.object({
		name: z.string().min(1),
		scope: z.enum(['user', 'package', 'session']).optional(),
	}),
)

const packageSecretProviderIdPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/

const getPackageSecretProviderSchema = lazyInitializer(() =>
	z.object({
		id: z.string().regex(packageSecretProviderIdPattern),
	}),
)

export const packageCredentialKindValues = [
	'secret',
	'oauth',
	'mcp',
	'url',
	'login',
	'signing',
] as const
export type PackageCredentialKind = (typeof packageCredentialKindValues)[number]

/**
 * A `kody.credentials` slot kind that names a secret provider package instead
 * of a saved credential. Its `package` is the provider package; the org's
 * provider binding and per-ref package grants fill it, never a caller pick.
 */
export const secretProviderSlotKind = 'secret-provider' as const

/** Every `kind` a `kody.credentials` slot may declare. */
export const packageCredentialSlotKindValues = [
	...packageCredentialKindValues,
	secretProviderSlotKind,
] as const
export type PackageCredentialSlotKind =
	(typeof packageCredentialSlotKindValues)[number]

const credentialSlotPrefixValueMessage =
	'kody.credentials prefix takes only true: the slot then also covers names that are its key, a hyphen, then a purpose (such as "google-work" for the slot "google"). Leave it out for an exact key.'

/** Slot kinds a `prefix` slot may declare: the ones a name-based use fills. */
export const credentialSlotPrefixKindValues = [
	'secret',
	'oauth',
] as const satisfies ReadonlyArray<PackageCredentialSlotKind>

const credentialSlotPrefixSuffixPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Whether a `prefix: true` slot keyed `key` covers `name`: the key, one
 * hyphen, then a non-empty purpose, and the whole name is a valid slot name.
 * The key itself is an exact match, which callers check first.
 */
export function credentialSlotPrefixCoversName(key: string, name: string) {
	const head = `${key}-`
	return (
		name.startsWith(head) &&
		packageCredentialSlotNamePattern.test(name) &&
		credentialSlotPrefixSuffixPattern.test(name.slice(head.length))
	)
}

/**
 * Kinds that satisfy a need with no declared `kind`: any fetch-capable
 * credential for the provider (ADR 0068 amendment 2026-10-12).
 */
const fetchCapableCredentialKindValues = [
	'secret',
	'oauth',
	'login',
] as const satisfies ReadonlyArray<PackageCredentialKind>
export type FetchCapableCredentialKind =
	(typeof fetchCapableCredentialKindValues)[number]

export function isFetchCapableCredentialKind(
	kind: string,
): kind is FetchCapableCredentialKind {
	return (fetchCapableCredentialKindValues as ReadonlyArray<string>).includes(
		kind,
	)
}

const getPackageCredentialSlotSchema = lazyInitializer(() =>
	z.strictObject({
		/**
		 * Optional. Omit for any fetch-capable credential for the provider
		 * (secret/Key, oauth, login). Declare only when a specific shape is needed
		 * (`signing`, `mcp`, `url`, or a provider that truly requires one kind).
		 */
		kind: z.enum(packageCredentialSlotKindValues).optional(),
		/**
		 * Provider slug a credential must carry to auto-resolve for this need
		 * (for example `github`). Defaults to the key. Not used by kind
		 * `secret-provider`.
		 */
		provider: z.string().trim().min(1).max(64).optional(),
		/**
		 * Kind `secret-provider` only: the saved provider package (its
		 * package.json name) whose `kody.secretProvider.id` this package uses.
		 */
		package: z.string().trim().min(1).max(165).optional(),
		/** `credentials(key)` returns the caller's picks as an array. */
		multiple: z.boolean().optional(),
		/**
		 * The slot also covers names that are its key, a hyphen, then a purpose
		 * (`google` covers `google-work`), for uses that name a credential: fetch
		 * gateway placeholders, `createAuthenticatedFetch`, and secret mounts.
		 * `credential(key)` still takes the exact key. See
		 * {@link credentialSlotPrefixCoversName}.
		 */
		prefix: z
			.literal(true, { error: credentialSlotPrefixValueMessage })
			.optional(),
		/** Shown to callers choosing a credential for this need. */
		description: z.string().trim().min(1).max(500),
		/** Credential authority for this need. */
		supplier: z.enum(['publisher', 'executor']).optional(),
		/** Executor needs default to required when omitted. */
		required: z.boolean().optional(),
		/**
		 * Optional fill placement for package-scope secrets this need names.
		 * Applied on Connect / secretSet insert when no row exists yet, instead of
		 * the headers-only default. Disconnect keeps the row and placement;
		 * reconnect does not re-apply this. Reviewable at publish; package
		 * runtimes cannot set placement themselves. Distinct from inject.
		 */
		placement: credentialFillPlacementViewSchema.optional(),
	}),
)

export type PackageCredentialSlot = z.infer<
	ReturnType<typeof getPackageCredentialSlotSchema>
>

export const getPackageCredentialsSchema = lazyInitializer(() =>
	z
		.record(z.string(), getPackageCredentialSlotSchema())
		.superRefine((slots, ctx) => {
			for (const [name, slot] of Object.entries(slots)) {
				if (!packageCredentialSlotNamePattern.test(name)) {
					ctx.addIssue({
						code: 'custom',
						path: [name],
						message:
							'Credential slot names start with a letter and use letters, numbers, dots, underscores, or hyphens (max 64).',
					})
				}
				if (slot.kind === secretProviderSlotKind) {
					addSecretProviderSlotIssues(name, slot, ctx)
				} else if (slot.package !== undefined) {
					ctx.addIssue({
						code: 'custom',
						path: [name, 'package'],
						message: `kody.credentials.${name}.package is only valid with kind: "secret-provider".`,
					})
				}
				if (
					slot.prefix === true &&
					slot.kind !== undefined &&
					!(credentialSlotPrefixKindValues as ReadonlyArray<string>).includes(
						slot.kind,
					)
				) {
					ctx.addIssue({
						code: 'custom',
						path: [name, 'prefix'],
						message: `kody.credentials.${name}.prefix applies only to a slot with no kind, or kind "secret" or "oauth": it covers credentials a package uses by name.`,
					})
				}
				if (slot.required !== undefined && slot.supplier !== 'executor') {
					ctx.addIssue({
						code: 'custom',
						path: [name, 'required'],
						message: `kody.credentials.${name}.required is only valid with supplier: "executor".`,
					})
				}
			}
		}),
)

/** A scoped saved package name, such as `@acme/op-provider`. */
export const secretProviderSlotPackagePattern =
	/^@[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,99}$/

const secretProviderSlotOnlyFields = [
	'provider',
	'multiple',
	'prefix',
	'supplier',
	'required',
	'placement',
] as const satisfies ReadonlyArray<keyof PackageCredentialSlot>

function addSecretProviderSlotIssues(
	name: string,
	slot: PackageCredentialSlot,
	ctx: z.RefinementCtx,
) {
	if (
		slot.package === undefined ||
		!secretProviderSlotPackagePattern.test(slot.package)
	) {
		ctx.addIssue({
			code: 'custom',
			path: [name, 'package'],
			message: `kody.credentials.${name} has kind "secret-provider", so package must name the saved provider package (its package.json name, such as "@acme/op-provider").`,
		})
	}
	for (const field of secretProviderSlotOnlyFields) {
		if (slot[field] === undefined) continue
		ctx.addIssue({
			code: 'custom',
			path: [name, field],
			message: `kody.credentials.${name}.${field} does not apply to kind "secret-provider": it names the provider package, and the org's provider binding and per-item package grants fill it, not a saved credential.`,
		})
	}
}

const getPackageSubscriptionDefinitionSchema = lazyInitializer(() =>
	z.object({
		handler: z.string().min(1),
		description: z.string().min(1).optional(),
		filters: z.record(z.string().min(1), z.unknown()).optional(),
		sourceOrg: z
			.string()
			.regex(/^[a-z0-9][a-z0-9._-]*$/)
			.optional(),
		execution: getAutomationExecutionSchema().optional(),
	}),
)

/** RFC 9110 token characters for HTTP field names. */
const httpFieldNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

const getWebhookSignedPayloadSchema = lazyInitializer(() =>
	z.enum(webhookSignedPayloadValues),
)

const webhookTimestampFormatValues = [
	'unix-seconds',
	'unix-millis',
	'iso-8601',
	'stripe-signature',
] as const
type WebhookTimestampFormat = (typeof webhookTimestampFormatValues)[number]

const webhookFormFieldsValues = ['received', 'dedupe'] as const
export type WebhookFormFields = (typeof webhookFormFieldsValues)[number]

export const getWebhookVerificationPublicSchema = lazyInitializer(() =>
	z
		.discriminatedUnion('type', [
			z.object({
				type: z.enum(['hmac-sha256', 'hmac-sha1']),
				header: z.string(),
				secretName: z.string().optional(),
				encoding: z.enum(['hex', 'base64']),
				prefix: z.string().optional(),
				signedPayload: getWebhookSignedPayloadSchema().optional(),
				formFields: z.enum(webhookFormFieldsValues).optional(),
				profile: z.literal('standard-webhooks').optional(),
			}),
			z.object({ type: z.literal('url-secret') }),
			z.object({
				type: z.literal('oidc-jwt'),
				issuer: z.string(),
				jwksUrl: z.string(),
				audience: z.string(),
				sub: z.string().optional(),
				email: z.string().optional(),
			}),
		])
		.nullable(),
)

export const getPackageWebhookHmacVerificationSchema = lazyInitializer(() =>
	z.object({
		type: z.enum(['hmac-sha256', 'hmac-sha1']),
		header: z.string().regex(httpFieldNamePattern),
		/**
		 * Optional. Omit for package-owned HMAC (minted onto the webhook URL
		 * record). Set only for provider-issued signing secrets that live in the
		 * secret store (for example Sentry). GitHub-style hooks that register via
		 * webhookUrlApply with {{webhookSecret}} should omit this.
		 */
		secretName: z.string().min(1).optional(),
		encoding: z.enum(['hex', 'base64']),
		prefix: z.string().optional(),
		signedPayload: getWebhookSignedPayloadSchema().optional(),
		formFields: z.enum(webhookFormFieldsValues).optional(),
		profile: z.literal('standard-webhooks').optional(),
	}),
)

/**
 * For senders that cannot sign: the minted URL's secret path segment is the
 * only credential. A webhook that declares an HMAC type never falls back to
 * this; requests without a valid signature are refused.
 */
const getPackageWebhookUrlSecretVerificationSchema = lazyInitializer(() =>
	z.object({
		type: z.literal('url-secret'),
	}),
)

function absoluteHttpsUrlSchema(
	field: string,
	{ allowFragment }: { allowFragment: boolean },
) {
	const fragmentRule = allowFragment ? '' : ' or a fragment'
	return z
		.string()
		.min(1)
		.refine(
			(value) => {
				if (!URL.canParse(value)) return false
				const url = new URL(value)
				return (
					url.protocol === 'https:' &&
					!url.username &&
					!url.password &&
					(allowFragment || !value.includes('#'))
				)
			},
			{
				message: `verification.${field} must be an absolute https URL without credentials${fragmentRule}.`,
			},
		)
}

/**
 * For senders that sign deliveries with an OIDC JWT in
 * `Authorization: Bearer`. Ingress verifies the signature against `jwksUrl`
 * and checks `iss`, `aud`, `exp`, `nbf`, and any pinned `sub` or `email` before the
 * export runs. Ingress refuses a non-public `jwksUrl` host when it fetches
 * keys. Strict so a misspelled or unsupported check fails publish
 * instead of being silently ignored.
 */
export const getPackageWebhookOidcJwtVerificationSchema = lazyInitializer(() =>
	z
		.object({
			type: z.literal('oidc-jwt'),
			// OIDC issuers never carry a fragment, and the JWKS URL is fetched.
			issuer: absoluteHttpsUrlSchema('issuer', { allowFragment: false }),
			jwksUrl: absoluteHttpsUrlSchema('jwksUrl', { allowFragment: false }),
			audience: absoluteHttpsUrlSchema('audience', { allowFragment: true }),
			sub: z.string().min(1).optional(),
			email: z.string().trim().email().max(320).optional(),
		})
		.strict(),
)

export const oidcWebhookSenderPinMessage =
	'Pin the claim that identifies the token sender. Prefer verification.sub: OIDC Core requires sub in every ID token. The email claim is optional in OIDC, but pinning verification.email also satisfies this check. See https://kody.codes/docs/credentials#webhook-verification.'

export function hasOidcWebhookSenderPin(
	verification: z.infer<
		ReturnType<typeof getPackageWebhookOidcJwtVerificationSchema>
	>,
) {
	return verification.sub !== undefined || verification.email !== undefined
}

export const getPackageWebhookOidcJwtPublishVerificationSchema =
	lazyInitializer(() =>
		getPackageWebhookOidcJwtVerificationSchema().refine(
			hasOidcWebhookSenderPin,
			{
				message: oidcWebhookSenderPinMessage,
			},
		),
	)

const getPackageWebhookVerificationSchema = lazyInitializer(() =>
	z.discriminatedUnion('type', [
		getPackageWebhookHmacVerificationSchema(),
		getPackageWebhookUrlSecretVerificationSchema(),
		getPackageWebhookOidcJwtVerificationSchema(),
	]),
)

const getWebhookChallengeParamKeySchema = lazyInitializer(() =>
	z
		.string()
		.min(1)
		.max(128)
		.regex(
			/^(?!__proto__$|prototype$|constructor$)[A-Za-z0-9][A-Za-z0-9._-]*$/,
			'Challenge keys must be alphanumeric (with . _ -) and must not be prototype property names.',
		),
)

const getWebhookChallengeWhenValueSchema = lazyInitializer(() =>
	z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
)

const getPackageWebhookSubscriptionChallengeSchema = lazyInitializer(() =>
	z.object({
		type: z.literal('subscription-challenge'),
		method: z.enum(['GET', 'POST']),
		/** Where the challenge token arrives. */
		challenge: z.object({
			in: z.enum(['query', 'json']),
			key: getWebhookChallengeParamKeySchema(),
		}),
		/**
		 * Recognition filters. On GET, a mismatch is 400. On POST, a mismatch
		 * means the request is not a quiz (fall through to delivery).
		 */
		when: z
			.object({
				query: z
					.record(z.string().min(1), getWebhookChallengeWhenValueSchema())
					.optional(),
				json: z.record(z.string().min(1), z.string().min(1)).optional(),
			})
			.optional(),
		/**
		 * How the subscriber proves ownership. Omit or `{ kind: "none" }` for
		 * an unauthenticated echo (for example WebSub without verify_token).
		 */
		prove: z
			.discriminatedUnion('kind', [
				z.object({
					kind: z.literal('none'),
				}),
				z.object({
					kind: z.literal('verify-token'),
					in: z.literal('query'),
					key: getWebhookChallengeParamKeySchema(),
					secretName: z.string().min(1),
					/** Default true. When false, missing/empty tokens are allowed. */
					required: z.boolean().optional(),
				}),
				z.object({
					kind: z.literal('hmac'),
					secretName: z.string().min(1),
					algorithm: z.enum(['hmac-sha256']),
					encoding: z.enum(['hex', 'base64']),
					prefix: z.string().optional(),
				}),
				z.object({
					kind: z.literal('request-hmac'),
					secretName: z.string().min(1),
					algorithm: z.enum(['hmac-sha256']),
					encoding: z.enum(['hex', 'base64']),
					prefix: z.string().optional(),
					timestampHeader: z.string().regex(httpFieldNamePattern),
					signatureHeader: z.string().regex(httpFieldNamePattern),
					signedPayload: z.literal('v0.timestamp.body'),
				}),
			])
			.optional(),
		/** How a successful quiz is echoed back to the provider. */
		respond: z.discriminatedUnion('as', [
			z.object({ as: z.literal('text') }),
			z.object({
				as: z.literal('json'),
				key: getWebhookChallengeParamKeySchema(),
			}),
			z.object({
				as: z.literal('json-hmac'),
				key: getWebhookChallengeParamKeySchema(),
			}),
		]),
	}),
)

export type PackageWebhookSubscriptionChallenge = z.infer<
	ReturnType<typeof getPackageWebhookSubscriptionChallengeSchema>
>

export const getPackageWebhookChallengeSchema = lazyInitializer(() =>
	getPackageWebhookSubscriptionChallengeSchema().superRefine(
		(challenge, ctx) => {
			if (challenge.method === 'GET' && challenge.challenge.in !== 'query') {
				ctx.addIssue({
					code: 'custom',
					path: ['challenge', 'in'],
					message: 'GET subscription challenges must read challenge.in=query.',
				})
			}
			if (challenge.method === 'POST' && challenge.challenge.in !== 'json') {
				ctx.addIssue({
					code: 'custom',
					path: ['challenge', 'in'],
					message: 'POST subscription challenges must read challenge.in=json.',
				})
			}
			if (challenge.method === 'POST') {
				const hasJsonWhen =
					challenge.when?.json != null &&
					Object.keys(challenge.when.json).length > 0
				if (!hasJsonWhen) {
					ctx.addIssue({
						code: 'custom',
						path: ['when', 'json'],
						message:
							'POST subscription challenges require when.json so ordinary event POSTs can fall through to delivery.',
					})
				}
			}
			if (
				challenge.respond.as === 'json-hmac' &&
				challenge.prove?.kind !== 'hmac'
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['respond', 'as'],
					message:
						'respond.as=json-hmac requires prove.kind=hmac (CRC-style answer).',
				})
			}
			if (
				challenge.prove?.kind === 'hmac' &&
				challenge.respond.as !== 'json-hmac'
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['respond', 'as'],
					message: 'prove.kind=hmac requires respond.as=json-hmac.',
				})
			}
		},
	),
)

export type PackageWebhookChallenge = z.infer<
	ReturnType<typeof getPackageWebhookChallengeSchema>
>

const getWebhookTimestampFormatSchema = lazyInitializer(
	() =>
		z.string().superRefine((value, ctx) => {
			if (
				!(webhookTimestampFormatValues as ReadonlyArray<string>).includes(value)
			) {
				ctx.addIssue({
					code: 'custom',
					message: `Unknown webhook replay timestampFormat "${value}". Expected one of: ${webhookTimestampFormatValues.join(', ')}.`,
				})
			}
		}) as z.ZodType<WebhookTimestampFormat>,
)

const getPackageWebhookReplaySchema = lazyInitializer(() =>
	z
		.object({
			timestampHeader: z.string().regex(httpFieldNamePattern).optional(),
			timestampFormat: getWebhookTimestampFormatSchema().optional(),
			toleranceSeconds: z.number().int().positive().max(86_400).optional(),
			deliveryIdHeader: z.string().regex(httpFieldNamePattern).optional(),
		})
		.superRefine((replay, ctx) => {
			if (replay.timestampHeader && replay.timestampFormat === undefined) {
				ctx.addIssue({
					code: 'custom',
					path: ['timestampFormat'],
					message:
						'replay.timestampFormat is required when timestampHeader is set.',
				})
			}
			if (replay.timestampFormat !== undefined && !replay.timestampHeader) {
				ctx.addIssue({
					code: 'custom',
					path: ['timestampHeader'],
					message:
						'replay.timestampHeader is required when timestampFormat is set.',
				})
			}
		}),
)

const webhookInputModeValues = ['request', 'params'] as const

export const webhookDefaultRateLimitPerMinute = 60
const webhookMaxRateLimitPerMinute = 600

export const getPackageWebhookDefinitionSchema = lazyInitializer(() =>
	z
		.object({
			name: z.string().regex(kodyPackageIdPattern),
			export: z.string().min(1),
			description: z.string().min(1).optional(),
			responseMode: z.enum(['ack', 'sync']).optional(),
			inputMode: z.enum(webhookInputModeValues).optional(),
			rateLimitPerMinute: z
				.number()
				.int()
				.min(1)
				.max(webhookMaxRateLimitPerMinute)
				.optional(),
			verification: getPackageWebhookVerificationSchema().optional(),
			replay: getPackageWebhookReplaySchema().optional(),
			challenge: getPackageWebhookChallengeSchema().optional(),
			execution: getAutomationExecutionSchema().optional(),
		})
		.superRefine((webhook, ctx) => {
			const verification = webhook.verification
			if (
				(verification?.type === 'hmac-sha256' ||
					verification?.type === 'hmac-sha1') &&
				verification.formFields !== undefined &&
				verification.signedPayload !== 'url.form-sorted'
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['verification', 'formFields'],
					message:
						'verification.formFields requires signedPayload "url.form-sorted".',
				})
			}
			if (
				webhook.inputMode === 'params' &&
				(verification?.type === 'hmac-sha256' ||
					verification?.type === 'hmac-sha1') &&
				verification.signedPayload === 'url.form-sorted'
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['inputMode'],
					message:
						'Form-signed webhooks receive the request; inputMode "params" requires a JSON body.',
				})
			}
			if (
				(verification?.type === 'hmac-sha256' ||
					verification?.type === 'hmac-sha1') &&
				verification.profile === 'standard-webhooks'
			) {
				const replay = webhook.replay
				const headers = [
					verification.header,
					replay?.timestampHeader,
					replay?.deliveryIdHeader,
				].map((header) => header?.toLowerCase())
				if (
					verification.type !== 'hmac-sha256' ||
					verification.encoding !== 'base64' ||
					!verification.secretName ||
					verification.prefix !== undefined ||
					verification.signedPayload !== undefined ||
					replay?.timestampFormat !== 'unix-seconds' ||
					(replay.toleranceSeconds ?? 300) > 300 ||
					headers.includes(undefined) ||
					new Set(headers).size !== 3
				) {
					ctx.addIssue({
						code: 'custom',
						path: ['verification', 'profile'],
						message:
							'Standard Webhooks requires a saved HMAC-SHA256 key, base64 signatures, distinct signature, delivery ID, and Unix timestamp headers, and a replay tolerance of at most 300 seconds. The profile fixes the signature prefix and payload.',
					})
				}
			}
			if (
				(webhook.verification?.type === 'hmac-sha256' ||
					webhook.verification?.type === 'hmac-sha1') &&
				webhook.verification.signedPayload === 'timestamp.body' &&
				!webhook.replay?.timestampHeader
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['verification', 'signedPayload'],
					message:
						'verification.signedPayload "timestamp.body" requires replay.timestampHeader.',
				})
			}
		}),
)

const getPackageWebhooksSchema = lazyInitializer(() =>
	z.array(getPackageWebhookDefinitionSchema()).superRefine((webhooks, ctx) => {
		const seen = new Set<string>()
		for (const [index, webhook] of webhooks.entries()) {
			if (seen.has(webhook.name)) {
				ctx.addIssue({
					code: 'custom',
					path: [index, 'name'],
					message: `Duplicate webhook name "${webhook.name}". Webhook names must be unique within a package.`,
				})
			}
			seen.add(webhook.name)
		}
	}),
)

const getPackageEmittedEventDefinitionSchema = lazyInitializer(() =>
	z.object({
		description: z.string().min(1),
		// JSON Schema subset for dispatch-time payload validation; the supported
		// keyword set is enforced in parseAuthoredPackageJson (manifest.ts) so
		// schema problems surface as publish-time manifest errors.
		payloadSchema: z.record(z.string(), z.unknown()).optional(),
		// Opt-in exposure through the MCP Events extension (events/list,
		// events/subscribe). Absent or false keeps the topic package-internal.
		mcp: z.boolean().optional(),
	}),
)

const getPackageExportConditionSchema = lazyInitializer(() =>
	z
		.object({
			import: z.string().min(1).optional(),
			default: z.string().min(1).optional(),
			types: z.string().min(1).optional(),
		})
		.refine(
			(value) =>
				value.import !== undefined ||
				value.default !== undefined ||
				value.types !== undefined,
			{
				message:
					'Package export condition objects must define at least one of `import`, `default`, or `types`.',
			},
		),
)

const getPackageExportTargetSchema = lazyInitializer(() =>
	z.union([z.string().min(1), getPackageExportConditionSchema()]),
)

export type PackageExportTarget = z.infer<
	ReturnType<typeof getPackageExportTargetSchema>
>

const scopedPackageNamePattern = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/

export const getKodyPackageDependencySchema = lazyInitializer(() =>
	z.string().min(1).regex(scopedPackageNamePattern, {
		message:
			'Static Kody package dependencies must be scoped package names like "@scope/package".',
	}),
)

export const kodyPackageDependencyWildcard = '*' as const

type KodyPackageDependencyWildcard = typeof kodyPackageDependencyWildcard

export type KodyPackageDependencies = Record<
	string,
	KodyPackageDependencyWildcard
>

export function listKodyPackageDependencyNames(
	dependencies:
		| KodyPackageDependencies
		| ReadonlyArray<unknown>
		| Record<string, string>
		| null
		| undefined,
): Array<string> {
	if (dependencies == null) return []
	const names = Array.isArray(dependencies)
		? dependencies.filter((name): name is string => typeof name === 'string')
		: Object.keys(dependencies)
	return Array.from(
		new Set(names.map((name) => name.trim()).filter((name) => name.length > 0)),
	).sort((left, right) => left.localeCompare(right))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value)
}

const getKodyPackageDependenciesSchema = lazyInitializer(() =>
	z
		.unknown()
		.superRefine((value, ctx) => {
			if (value === undefined) return
			if (Array.isArray(value) || !isPlainObject(value)) {
				ctx.addIssue({
					code: 'custom',
					message: 'kody.dependencies must be a map of "@scope/package": "*".',
					fatal: true,
				})
				return
			}
			for (const [name, version] of Object.entries(value)) {
				if (!getKodyPackageDependencySchema().safeParse(name).success) {
					ctx.addIssue({
						code: 'custom',
						path: [name],
						message:
							'Static Kody package dependencies must be scoped package names like "@scope/package".',
					})
				}
				if (version !== kodyPackageDependencyWildcard) {
					ctx.addIssue({
						code: 'custom',
						path: [name],
						message:
							'must be "*" (latest published commit, captured when this package publishes).',
					})
				}
			}
		})
		.transform((value): KodyPackageDependencies | undefined => {
			if (value === undefined || !isPlainObject(value)) return undefined
			return Object.fromEntries(
				listKodyPackageDependencyNames(value as Record<string, string>).map(
					(name) => [name, kodyPackageDependencyWildcard],
				),
			)
		}),
)

/** Soft cap for new/updated `kody.description` taglines on write/publish only. */
export const KODY_DESCRIPTION_MAX_LENGTH = 200

/**
 * Stable phrase used to recognize oversized taglines after the Error leaves
 * `package-registry` (no MCP types here). `isKodyDescriptionLengthMessage`
 * and MCP observability depend on it. KODY-7S.
 */
const kodyDescriptionTooLongPhrase = `must be at most ${KODY_DESCRIPTION_MAX_LENGTH} characters (short public tagline)`

export function kodyDescriptionTooLongMessage() {
	return `kody.description ${kodyDescriptionTooLongPhrase}.`
}

export function isKodyDescriptionLengthMessage(message: string) {
	return message.includes(kodyDescriptionTooLongPhrase)
}

export function assertKodyDescriptionLength(description: string) {
	if (description.length > KODY_DESCRIPTION_MAX_LENGTH) {
		throw new Error(kodyDescriptionTooLongMessage())
	}
}

/**
 * `kody.publish`: how this package publishes. `execution.context` binds every
 * publish that does not name a context itself to one execution context (or
 * `"cloud"`). A binding never falls back down the chain or to Kody cloud.
 */
export const getPackagePublishDefinitionSchema = lazyInitializer(() =>
	z.strictObject({
		execution: z
			.strictObject({
				context: z
					.string()
					.trim()
					.min(1)
					.describe(
						'Execution context name or id (ec_...) every publish builds on unless the publish names a context, or "cloud". No fallback.',
					),
			})
			.optional(),
	}),
)

const packageMachineNeedNamePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/
const maxPackageMachineNeeds = 20
const getMachineNeedDescription = lazyInitializer(() =>
	z.string().min(1).max(500),
)

/**
 * One `kody.machine` entry: machine access the package's code uses on an
 * execution context. The key is the name the machine gives the entry. `hosts`,
 * `ports` and `mode` say what the package expects, for the person approving;
 * the machine's own definition is what a run gets.
 */
const getPackageMachineNeedSchema = lazyInitializer(() =>
	z.discriminatedUnion('kind', [
		z.strictObject({
			kind: z.literal('command'),
			description: getMachineNeedDescription(),
		}),
		z.strictObject({
			kind: z.literal('lan'),
			description: getMachineNeedDescription(),
			hosts: z
				.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]))
				.min(1)
				.max(20)
				.optional(),
			ports: z
				.array(z.number().int().min(1).max(65535))
				.min(1)
				.max(20)
				.optional(),
		}),
		z.strictObject({
			kind: z.literal('fs'),
			description: getMachineNeedDescription(),
			mode: z.enum(['ro', 'rw']),
		}),
	]),
)

export type PackageMachineNeed = z.infer<
	ReturnType<typeof getPackageMachineNeedSchema>
>

/**
 * A machine may give a command, a local network destination and a host folder
 * the same name, so one key can hold a list with one entry per kind.
 */
const getPackageMachineNeedListSchema = lazyInitializer(() =>
	z
		.array(getPackageMachineNeedSchema())
		.min(1)
		.max(3)
		.refine(
			(needs) => new Set(needs.map((need) => need.kind)).size === needs.length,
			{ message: 'A list can hold one entry per kind.' },
		),
)

// Not a union: its error would hide which field of the entry is wrong.
const getPackageMachineNeedEntrySchema = lazyInitializer(() =>
	z.unknown().transform((value, ctx) => {
		const parsed = Array.isArray(value)
			? getPackageMachineNeedListSchema().safeParse(value)
			: getPackageMachineNeedSchema().safeParse(value)
		if (parsed.success) return parsed.data
		for (const issue of parsed.error.issues) {
			ctx.addIssue({
				code: 'custom',
				message: issue.message,
				path: issue.path,
			})
		}
		return z.NEVER
	}),
)

/** The needs a `kody.machine` map declares under `name`. */
export function packageMachineNeedsFor(
	needs:
		| Record<string, PackageMachineNeed | Array<PackageMachineNeed>>
		| undefined,
	name: string,
): Array<PackageMachineNeed> {
	const entry = needs && Object.hasOwn(needs, name) ? needs[name] : undefined
	return entry === undefined ? [] : Array.isArray(entry) ? entry : [entry]
}

export const getPackageMachineNeedsSchema = lazyInitializer(() =>
	z
		.record(z.string(), getPackageMachineNeedEntrySchema())
		.superRefine((needs, ctx) => {
			const names = Object.keys(needs)
			const count = names.reduce(
				(total, name) => total + packageMachineNeedsFor(needs, name).length,
				0,
			)
			if (count > maxPackageMachineNeeds) {
				ctx.addIssue({
					code: 'custom',
					message: `kody.machine can declare at most ${maxPackageMachineNeeds} entries.`,
				})
			}
			for (const name of names) {
				if (!packageMachineNeedNamePattern.test(name)) {
					ctx.addIssue({
						code: 'custom',
						path: [name],
						message: `kody.machine key ${JSON.stringify(name)} must be the entry's name on the machine: lowercase letters, digits, "-" or "_" (at most 63 characters), e.g. "kdocker".`,
					})
				}
			}
		}),
)

/**
 * A `.wasm` file fetched once at publish from a pinned https URL instead of
 * living in the repo. The key is the workspace path code imports.
 */
const getPackageWasmExternalSchema = lazyInitializer(() =>
	z
		.object({
			url: z
				.string()
				.refine((value) => value.startsWith('https://'), {
					message: 'kody.wasm url must use https.',
				})
				.optional(),
			sha256: z
				.string()
				.regex(/^[0-9a-f]{64}$/, {
					message: 'kody.wasm sha256 must be 64 lowercase hex characters.',
				})
				.optional(),
			target: z.enum(['server', 'client', 'both']).default('server'),
			/** Where the binary comes from: a repo and commit, or a URL. */
			source: z.string().trim().min(1).max(500).optional(),
			/** One-line recipe that rebuilds the binary from `source`. */
			build: z.string().trim().min(1).max(500).optional(),
		})
		.refine(
			(entry) => (entry.url === undefined) === (entry.sha256 === undefined),
			{
				message:
					'kody.wasm url and sha256 go together; omit both to declare only source and build for a .wasm file in the package.',
			},
		),
)

const getAuthoredPackageKodySchema = lazyInitializer(() =>
	z.object({
		id: z.string().regex(kodyPackageIdPattern).optional(),
		// No max here: this schema is shared by load/parse. Enforce
		// KODY_DESCRIPTION_MAX_LENGTH only at write/publish boundaries via
		// assertKodyDescriptionLength so existing longer descriptions still load.
		description: z.string().min(1),
		tags: z.array(z.string().min(1)).optional(),
		category: z.enum(communityPackageCategories).optional(),
		searchText: z.string().min(1).optional(),
		dependencies: getKodyPackageDependenciesSchema().optional(),
		/**
		 * Kody capabilities this package's own modules call (ADR 0089). A package
		 * app declares its own calls in `kody.app.capabilities` instead, which is
		 * what package-app authority checks.
		 */
		capabilities: getPackageCapabilityDeclarationsSchema().optional(),
		credentials: getPackageCredentialsSchema().optional(),
		/** Machine access the package's code uses on an execution context. */
		machine: getPackageMachineNeedsSchema().optional(),
		secretMounts: z
			.record(z.string().min(1), getPackageSecretMountDefinitionSchema())
			.optional(),
		secretProvider: getPackageSecretProviderSchema().optional(),
		buildProvider: z
			.strictObject({
				id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
				version: z.literal(1).optional(),
			})
			.optional(),
		subscriptions: z
			.record(z.string().min(1), getPackageSubscriptionDefinitionSchema())
			.optional(),
		emits: z
			.record(z.string().min(1), getPackageEmittedEventDefinitionSchema())
			.optional(),
		/**
		 * Authored as one app definition (the implicit `default` app) or a hash
		 * of app id to definition. The parser rewrites both shapes: `app` is the
		 * primary server app, `apps` every server app by id, and `mcpApps` every
		 * `type: "mcp"` app by id.
		 */
		app: getPackageAppDefinitionSchema().optional(),
		appId: getPackageAppIdSchema().optional(),
		apps: z
			.record(getPackageAppIdSchema(), getPackageAppDefinitionSchema())
			.optional(),
		mcpApps: z
			.record(getPackageAppIdSchema(), getPackageMcpAppDefinitionSchema())
			.optional(),
		jobs: z
			.record(z.string().min(1), getPackageJobDefinitionSchema())
			.optional(),
		webhooks: getPackageWebhooksSchema().optional(),
		publish: getPackagePublishDefinitionSchema().optional(),
		wasm: z
			.record(
				z.string().regex(/\.wasm$/, {
					message: 'kody.wasm keys are workspace paths ending in .wasm.',
				}),
				getPackageWasmExternalSchema(),
			)
			.optional(),
	}),
)

type AuthoredPackageKody = Omit<
	z.infer<ReturnType<typeof getAuthoredPackageKodySchema>>,
	'id'
> & {
	id: string
	/**
	 * Published snapshot load only: `kody.credentials` slots that fail today's
	 * slot schema, by name, with the validation message. They are left out of
	 * `credentials`, block self-publish, and are shown to the owner on
	 * packageGet. Never read from package.json.
	 */
	invalidCredentialSlots?: Record<string, string>
	/** Remove when: published manifests no longer use the deprecated publisher alias. */
	storedPublisherAliasKeys?: Array<string>
}

export const getAuthoredPackageJsonSchema = lazyInitializer(() =>
	z.object({
		name: z.string().min(1),
		/** Informational; a non-string value is dropped, never refused. */
		version: z.string().optional().catch(undefined),
		private: z.boolean().optional(),
		/** Omitted means no exports, the same as `{}` (e.g. an app-only package). */
		exports: z
			.record(z.string().min(1), getPackageExportTargetSchema())
			.default({}),
		kody: getAuthoredPackageKodySchema(),
	}),
)

export type AuthoredPackageJson = Omit<
	z.infer<ReturnType<typeof getAuthoredPackageJsonSchema>>,
	'kody'
> & {
	kody: AuthoredPackageKody
}

export function declaredAppReadFolders(
	manifest: Pick<AuthoredPackageJson, 'kody'>,
) {
	const folders = manifest.kody.app?.files?.readFolders ?? []
	return [...new Map(folders.map((folder) => [folder.id, folder])).values()]
}

export type SavedPackageRow = {
	id: string
	user_id: OwnerId
	name: string
	kody_id: string
	description: string
	tags_json: string
	search_text: string | null
	source_id: string
	has_app: 0 | 1
	has_skills: 0 | 1
	hidden: 0 | 1
	is_private: 0 | 1
	/** Anonymous public app serving. Independent of forkable (`is_private`). */
	is_internet_visible: 0 | 1
	redirect_page_to_app?: 0 | 1
	locked_at: string | null
	created_at: string
	updated_at: string
}

export type SavedPackageRecord = {
	id: string
	userId: OwnerId
	name: string
	kodyId: string
	description: string
	tags: Array<string>
	searchText: string | null
	sourceId: string
	hasApp: boolean
	hasSkills: boolean
	hidden: boolean
	isPrivate: boolean
	/**
	 * When true, the package app may be served on the public internet after
	 * capability approval. Independent of `isPrivate` (forkable/public source).
	 */
	isInternetVisible: boolean
	/**
	 * Owner opt-in: browser visitors to the package page are sent to the
	 * hosted app. Only takes effect while the package has an app.
	 */
	redirectPageToApp?: boolean
	lockedAt: string | null
	codemodsOptedOutAt?: string | null
	createdAt: string
	updatedAt: string
}

export type SavedPackageCommunityProvenance = {
	sourceListingId: string | null
	listingCurrent: boolean | null
	listingKodyId: string | null
	listingName: string | null
	originCommit: string | null
	listingPinnedCommit: string | null
	listingPublishedAt: string | null
	listingAhead: boolean | null
	forkListingRelation: ForkListingRelation | null
}

export type SavedPackageWithCommunityProvenanceRecord = SavedPackageRecord &
	SavedPackageCommunityProvenance
