import { z } from 'zod'
import { secretMetadataSchema } from '#mcp/capabilities/secrets/shared.ts'
import {
	packageCredentialKindValues,
	packageCredentialSlotKindValues,
	type SavedPackageRecord,
	type SavedPackageWithCommunityProvenanceRecord,
} from '#worker/package-registry/types.ts'

export const packageFileSchema = z.object({
	path: z
		.string()
		.min(1)
		.describe(
			'Package-relative file path to write into the saved package repo.',
		),
	content: z
		.string()
		.describe(
			'Full file contents for this package file. Publish requires non-empty root README.md (human-focused, including a concise Intent section) and AGENTS.md (agent-focused: imports, smoke tests, edge cases).',
		),
})

export const packageSummarySchema = z.object({
	package_id: z.string(),
	kody_id: z
		.string()
		.describe(
			'Package name leaf (same value as `slug`). Kept as a compatibility alias; prefer `slug` or `name`.',
		),
	slug: z
		.string()
		.describe(
			'Package name leaf (the path segment after the scope). Same value as `kody_id`.',
		),
	name: z.string(),
	description: z.string(),
	tags: z.array(z.string()),
	has_app: z.boolean(),
	hidden: z.boolean(),
	visibility: z
		.enum(['public', 'private'])
		.describe(
			'Repo visibility / forkable. Public means default-branch HEAD is world-readable and forkable and the package appears on /community. Private is owner-only. Independent of internet_visible.',
		),
	internet_visible: z
		.boolean()
		.describe(
			'When true, the hosted package app may be served on the public internet after capability approval. Independent of visibility/forkable. Defaults false.',
		),
	redirect_page_to_app: z
		.boolean()
		.describe(
			'Owner opt-in for app packages: when true, browser visitors to the package page (/@owner/leaf) are sent to the hosted app with a temporary redirect. People who can manage the package still see the page, and ?stay shows it to anyone allowed to see it. For a private package whose app is internet-visible, logged-out visitors are redirected to the app without seeing package details. Agents and API, MCP, and CLI reads are unaffected. Requires an app (package.json kody.app). Defaults false.',
		),
	locked_at: z
		.string()
		.nullable()
		.describe(
			'When set, the default branch is protected. Push a topic branch and open a merge request for the owner to merge on the website. Agents need package:publish to lock via packageUpdate (`changes.locked: true`). Unlocking is website-only. Do not abbreviate commit values.',
		),
	source_id: z.string(),
	created_at: z.string(),
	updated_at: z.string(),
})

export const packageSummaryWithCommunityProvenanceSchema =
	packageSummarySchema.extend({
		source_listing_id: z
			.string()
			.nullable()
			.describe(
				'Catalog entry id this package was forked from, or null for a self-authored package.',
			),
		listing_current: z
			.boolean()
			.nullable()
			.describe(
				'Whether the source catalog entry currently resolves to an active public package, or null for a self-authored package.',
			),
		listing_kody_id: z
			.string()
			.nullable()
			.describe(
				'Original public package name leaf recorded when this package was forked, or null for a self-authored package.',
			),
		listing_name: z
			.string()
			.nullable()
			.describe(
				'Current source listing package name when the listing is active, or null when this package is self-authored or the listing is gone.',
			),
		origin_commit: z
			.string()
			.nullable()
			.describe(
				'Upstream commit this fork last absorbed. Starts as the fork-time snapshot and moves on publish with absorbed_upstream_commit, or when the owner merges the resulting merge request for a locked package.',
			),
		listing_pinned_commit: z
			.string()
			.nullable()
			.describe(
				'Current pinned commit of the source listing, or null when this package is self-authored or the listing is gone.',
			),
		listing_published_at: z
			.string()
			.nullable()
			.describe(
				'Last community publish time of the source listing, or null when this package is self-authored or the listing is gone.',
			),
		listing_ahead: z
			.boolean()
			.nullable()
			.describe(
				'True only when this community fork is outdated: the listing pin is not an ancestor of the fork tip. Null for a self-authored package. Otherwise false.',
			),
	})

const credentialNeedShapeSchema = z.object({
	kind: z
		.enum(packageCredentialSlotKindValues)
		.optional()
		.describe(
			'Omitted when the need accepts any fetch-capable credential for the provider. "secret-provider" means the need names a secret provider package.',
		),
	provider: z.string(),
	package: z
		.string()
		.optional()
		.describe('Kind "secret-provider" only: the provider package name.'),
	multiple: z.boolean(),
})

/** One credential need a paused publish adds or reshapes. */
export const credentialNeedChangeSchema = z.discriminatedUnion('change', [
	z.object({
		key: z.string(),
		change: z.literal('added'),
		after: credentialNeedShapeSchema,
		from: z
			.string()
			.optional()
			.describe('The dependency that declared an inherited need.'),
	}),
	z.object({
		key: z.string(),
		change: z.literal('changed'),
		before: credentialNeedShapeSchema,
		after: credentialNeedShapeSchema,
		from: z
			.string()
			.optional()
			.describe('The dependency that declared an inherited need.'),
	}),
])

export const pendingPackageSecretApprovalsSchema = z
	.object({
		package_id: z.string().describe('Saved package id that needs approvals.'),
		kody_id: z
			.string()
			.describe(
				'Package name leaf that needs approvals (same value as `slug`).',
			),
		slug: z.string().describe('Package name leaf that needs approvals.'),
		secrets: z
			.array(
				z.object({
					secret_name: z.string(),
					approval_url: z
						.string()
						.describe('Per-secret package approval URL in the account UI.'),
				}),
			)
			.describe('User secrets that still need package approval.'),
		bulk_approval_url: z
			.string()
			.nullable()
			.describe(
				'One-click bulk approval URL when two or more secrets still need package approval; prefer this over individual links.',
			),
	})
	.nullable()
	.describe(
		'Pending user-secret package approvals detected from secretMounts and secret placeholders. Null when none are pending. Do not treat the package as ready to run until the user approves these and a static-import smoke test from execute succeeds against a read-only export or dry-run input that actually uses the approved secret.',
	)

export function toPackageSummary(savedPackage: SavedPackageRecord) {
	return {
		package_id: savedPackage.id,
		kody_id: savedPackage.kodyId,
		slug: savedPackage.kodyId,
		name: savedPackage.name,
		description: savedPackage.description,
		tags: savedPackage.tags,
		has_app: savedPackage.hasApp,
		hidden: savedPackage.hidden,
		visibility: savedPackage.isPrivate
			? ('private' as const)
			: ('public' as const),
		internet_visible: savedPackage.isInternetVisible,
		redirect_page_to_app: savedPackage.redirectPageToApp === true,
		locked_at: savedPackage.lockedAt ?? null,
		source_id: savedPackage.sourceId,
		created_at: savedPackage.createdAt,
		updated_at: savedPackage.updatedAt,
	}
}

export function toPackageSummaryWithCommunityProvenance(
	savedPackage: SavedPackageWithCommunityProvenanceRecord,
) {
	return {
		...toPackageSummary(savedPackage),
		source_listing_id: savedPackage.sourceListingId,
		listing_current: savedPackage.listingCurrent,
		listing_kody_id: savedPackage.listingKodyId,
		listing_name: savedPackage.listingName,
		origin_commit: savedPackage.originCommit,
		listing_pinned_commit: savedPackage.listingPinnedCommit,
		listing_published_at: savedPackage.listingPublishedAt,
		listing_ahead: savedPackage.listingAhead,
	}
}

const packageExportSurfaceSchema = z.object({
	subpath: z
		.string()
		.describe('Package export subpath from package.json exports.'),
	import_specifier: z
		.string()
		.describe('Ready-to-use kody: import specifier for this export.'),
	runtime_target: z
		.string()
		.nullable()
		.describe('Package-relative runtime source path for this export.'),
	types_path: z
		.string()
		.nullable()
		.describe(
			'Package-relative types source path for this export, when declared.',
		),
	description: z
		.string()
		.nullable()
		.describe('Export description parsed from JSDoc when available.'),
	type_definition: z
		.string()
		.nullable()
		.describe(
			'Primary export type signature parsed from source when available. Null when the export has more than one callable function; use `functions` in that case.',
		),
	functions: z
		.array(
			z.object({
				name: z
					.string()
					.describe(
						'Exported function name. Default exports use the name "default".',
					),
				description: z
					.string()
					.nullable()
					.describe('Function JSDoc description when available.'),
				type_definition: z
					.string()
					.nullable()
					.describe(
						'Function type signature parsed from source when available.',
					),
			}),
		)
		.describe(
			'Callable functions extracted from this export. Namespace modules that export several helpers list each one here.',
		),
	referenced_types: z
		.array(
			z.object({
				name: z.string(),
				kind: z.enum(['type', 'interface', 'enum', 'const']),
				definition: z
					.string()
					.describe(
						'Source text of the referenced type, interface, or enum. For a `const` reached through `typeof`, the resolved schema input fields when the initializer is a schema builder, otherwise its declaration.',
					),
			}),
		)
		.describe(
			"Type, interface, enum, and `typeof` const definitions referenced by this export's callable functions.",
		),
})

const packageCredentialNeedSchema = z.object({
	key: z.string(),
	kind: z
		.enum(packageCredentialKindValues)
		.optional()
		.describe(
			'When set, only credentials of this kind match. When omitted, any fetch-capable credential (secret, oauth, login) for the provider matches.',
		),
	provider: z.string(),
	description: z.string(),
	multiple: z.boolean(),
	supplier: z
		.enum(['publisher', 'executor'])
		.optional()
		.describe(
			'Who supplies the credential: publisher (the org mapping, usable by app visitors through the app) or executor (each person who uses the package picks their own). Omitted for needs with no supplier, which keep the default package behavior.',
		),
	required: z
		.boolean()
		.optional()
		.describe(
			'Executor needs only: true when a visitor must connect a credential before the app serves (the default); false for an optional need.',
		),
	ownerCredentialForVisitors: z
		.literal(true)
		.optional()
		.describe(
			'Legacy publisher alias, returned only for stored credential needs that still use it.',
		),
	from: z
		.string()
		.optional()
		.describe('The imported package that declares this need, when inherited.'),
	status: z
		.enum(['ready', 'ambiguous', 'unbound', 'expired', 'executor_supplied'])
		.describe(
			'executor_supplied: a `supplier: "executor"` need; each app visitor or runner picks their own credential (on Sign in with Kody consent for apps), so your credentials and default mappings never fill it. ready: a stored default mapping (yours, then the org default) names a credential you can Use, or auto-resolve finds one (exactly one of your credentials matches the need kind filter and provider, or one Key stored for this package, package scope, is named exactly like the need key; a Key only locked to the package does not count); it resolves with no call map entry. ambiguous: several match, no default mapping applies, and no package-bound Key matches the need key by name; pick one with a call map or propose a default with credentialMappingPropose. unbound: none match, or a default maps the need to no credential on purpose; nearMisses names same-named credentials that did not match and how to fix each. expired: the resolved Key is bound but past expires_at (not missing; refresh or wait for the package to rewrite it).',
		),
	autoPick: z
		.string()
		.nullable()
		.describe(
			'The credential name used when no call map entry is given. For a mapping of several credentials, the first one.',
		),
	source: z
		.enum([
			'mine',
			'org',
			'auto',
			'visitor',
			'previous',
			'packageKey',
			'providerDefault',
			'declined',
		])
		.describe(
			'Where status and autoPick come from: visitor (an executor need; each visitor picks), mine (your own default mapping), org (the org default mapping), previous (the earlier automatic choice), packageKey (a matching package key), providerDefault (your personal provider choice), declined (approval declined), or auto (matched by kind and provider). A trigger run may use its own trigger mapping instead.',
		),
	yourOptions: z
		.array(
			z.object({
				name: z.string(),
				scope: z.enum(['org', 'personal']),
				org: z.string().optional(),
				hosts: z.array(z.string()),
			}),
		)
		.describe(
			'Credentials you can Use whose kind and provider match the need. For an executor need these are the credentials you would pick when you use the package yourself.',
		),
	possibleMatchCount: z
		.number()
		.int()
		.nonnegative()
		.describe(
			'Matching-kind credentials you can Use that have no provider set. A call map may still pick one by name; set its provider to list and auto-resolve it.',
		),
	nearMisses: z
		.array(
			z.object({
				id: z.string(),
				name: z.string(),
				scope: z.enum(['org', 'personal']),
				kind: z.enum(packageCredentialKindValues),
				provider: z.string().nullable(),
				reason: z.enum(['no_provider', 'provider_mismatch', 'kind_mismatch']),
				hint: z.string().describe('Why it did not match and the exact fix.'),
			}),
		)
		.describe(
			'Unbound needs only (source auto): credentials you can Use named exactly like the need key that still did not fill it, each with the reason and the fix (set its provider with credentialUpdate, map it with credentialMappingPropose, or store a credential of the right kind). A name alone never fills a need unless the Key is stored for this package. Never carries values.',
		),
})

export const packageDetailSchema =
	packageSummaryWithCommunityProvenanceSchema.extend({
		build_origin: z
			.object({
				origin: z.enum(['cloud', 'cli', 'context', 'provider']),
				context_name: z.string().nullable(),
			})
			.optional()
			.describe(
				"Where the published version was built: Kody cloud, the publisher's CLI (--build local), or one of their execution contexts (--build context).",
			),
		provenance: z
			.object({
				commit: z.string(),
				artifacts: z.array(
					z.object({
						kind: z.string(),
						name: z.string().nullable(),
						entry_point: z.string(),
						built_in: z
							.enum(['cloud', 'cli', 'context', 'provider'])
							.nullable(),
						context_name: z.string().nullable(),
						bundle_sha256: z.string().nullable(),
					}),
				),
			})
			.optional()
			.describe(
				"Informational record of the stored artifacts of the published commit: where each was built (Kody cloud, the publisher's CLI, or one of their execution contexts) and a SHA-256 of its modules. Null fields mean the artifact was stored before this was recorded. Kody does not check that an uploaded build was compiled from the pushed source, and nothing uses this record to allow or refuse a publish or a listing.",
			),
		published_commit: z
			.string()
			.nullable()
			.describe(
				'Latest commit whose publish completed and was not held for approval. Never the held commit: while a publish is held this is the serving commit. Null when nothing has been published yet.',
			),
		kody_commit: z
			.object({
				commit: z.string(),
				codemod_id: z.string(),
				written_at: z.string(),
				message: z.string(),
			})
			.nullable()
			.optional()
			.describe(
				'Set when Kody, not the owner, wrote the published commit (a platform codemod). A clone made before then does not have it, so fetch and merge it before the next push or the push is not a fast-forward.',
			),
		serving_commit: z
			.string()
			.nullable()
			.describe(
				'The commit that is live: what apps, exports, jobs, and subscriptions run right now. It trails published_commit only while a new publish is still building. Null when nothing serves yet.',
			),
		held_commit: z
			.string()
			.nullable()
			.describe(
				'A commit that is built but held for capability approval. It serves nobody until the owner approves it at approval_url. Null when nothing is held, and for callers who cannot edit this package.',
			),
		approval_url: z
			.string()
			.nullable()
			.describe(
				'Owner page that approves held_commit. Null when held_commit is null.',
			),
		app_runs_as_warning: z
			.string()
			.optional()
			.describe(
				'Present when the package has an app that has no one to run as: its server-side Kody calls that act as the publisher fail until it is published again by the person the app should act as.',
			),
		exports: z.array(packageExportSurfaceSchema),
		package_secrets: z
			.array(secretMetadataSchema)
			.describe(
				'FYI metadata for package-scoped secrets owned by this package, including package_id. Never plaintext values. These are not execute-usable via search; using them still requires package context.',
			),
		credentials: z
			.object({
				needs: z.array(packageCredentialNeedSchema),
				invalidSlots: z
					.array(z.object({ key: z.string(), message: z.string() }))
					.describe(
						'Published `kody.credentials` slots that fail the current slot schema, with the validation message. They are left out of `needs`, so nothing fills them. Fix each slot in package.json and republish.',
					),
				suppliersEnabled: z
					.boolean()
					.describe(
						'Deprecated compatibility field. Always true; credential supplier behavior is enabled for all packages.',
					),
			})
			.describe(
				'Credential needs (ADR 0068): the published `kody.credentials` closure, including needs inherited from statically imported packages (`from`), each with how it resolves for you. Options list only credentials you can Use; never values.',
			),
		machine: z
			.object({
				needs: z.array(
					z.object({
						name: z.string().describe('The name the machine gives the entry.'),
						kind: z.enum(['command', 'lan', 'fs']),
						description: z.string(),
						hosts: z.array(z.string()).optional(),
						ports: z.array(z.number()).optional(),
						mode: z.enum(['ro', 'rw']).optional(),
					}),
				),
			})
			.describe(
				'Machine access the package declares in `kody.machine`: named commands, local network destinations and host folders its code uses on an execution context. Only its own declarations; a package it imports does not pass access on. Declaring grants nothing: the machine defines each entry and its operator approves the package.',
			),
	})
