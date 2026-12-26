import {
	mcpServerNamePattern,
	validateMcpServerUrl,
} from '@kody-internal/shared/mcp-servers.ts'
import { z } from 'zod'
import { isPublicFetchHostname } from '#mcp/events/ssrf.ts'
import {
	hostedMcpPermissionKey,
	type HostedMcpPreset,
} from '#universal/hosted-mcp-presets.ts'
import { mcpOAuthScopesSchema } from '#worker/mcp-client/oauth-scopes.ts'
import { mcpAllowedToolsSchema } from '#worker/mcp-client/tool-limit.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

// Directory entries are public, stable OAuth endpoints. Signed URLs,
// tenant-specific setup and local development belong in the custom form.
function isHostedEndpoint(value: string) {
	const checked = validateMcpServerUrl(value)
	if (!checked.ok || checked.url !== value) return false
	const url = new URL(value)
	return (
		url.protocol === 'https:' &&
		!url.username &&
		!url.password &&
		!url.port &&
		!/[?#]/.test(value) &&
		isPublicFetchHostname(url.hostname) &&
		/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
			url.hostname,
		) &&
		!url.hostname.endsWith('.local') &&
		!url.hostname.endsWith('.internal')
	)
}

const publicText = z
	.string()
	.min(1)
	.refine(
		(value) => value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value),
		'Use plain text without surrounding whitespace or control characters.',
	)

const fields = z.object({
	name: z.string().regex(mcpServerNamePattern),
	label: publicText.max(80),
	url: z
		.string()
		.max(512)
		.refine(
			isHostedEndpoint,
			'Provide the exact public HTTPS server URL without credentials, query or fragment.',
		),
	description: publicText
		.max(300)
		.describe(
			'Short public guidance on the permissions, risks and costs of this connection.',
		),
	oauthScopes: mcpOAuthScopesSchema
		.optional()
		.describe(
			'Optional list of public permission names verified in an isolated workspace. The provider must report granted scopes. Omit for SDK defaults.',
		),
	allowedTools: mcpAllowedToolsSchema
		.optional()
		.describe(
			'Exact tool names available through this connection in Kody. The provider can grant broader permissions. Omit for all present and future tools.',
		),
	visibility: z.enum(['draft', 'published']),
})

export const hostedMcpEntrySchema = fields.extend({
	revision: z.number().int().positive(),
})
export const hostedMcpPublicSchema = hostedMcpEntrySchema.pick({
	name: true,
	label: true,
	description: true,
	url: true,
	oauthScopes: true,
	allowedTools: true,
	revision: true,
})
export const hostedMcpSaveSchema = fields
	.extend({
		expectedRevision: z
			.number()
			.int()
			.positive()
			.optional()
			.describe(
				'Omit on creation. For an edit, supply the revision returned by list or save.',
			),
	})
	.strict()

type Entry = z.infer<typeof hostedMcpEntrySchema>

type Row = Omit<Entry, 'oauthScopes' | 'allowedTools'> & {
	oauth_scopes: string | null
	scope_set: string
	tool_set: string
}

const columns =
	'name, label, url, description, visibility, revision, oauth_scopes, scope_set, tool_set'
function entryFields({
	oauth_scopes,
	scope_set: _key,
	tool_set,
	...fields
}: Row) {
	return {
		...fields,
		...(oauth_scopes === null
			? {}
			: {
					oauthScopes:
						typeof oauth_scopes === 'string' ? oauth_scopes.split(' ') : [],
				}),
		...(tool_set === ''
			? {}
			: {
					allowedTools: typeof tool_set === 'string' ? tool_set.split(' ') : [],
				}),
	}
}

export async function listHostedMcpEntries(db: D1Database) {
	const { results } = await db
		.prepare(
			`SELECT ${columns} FROM platform_hosted_mcp_choices ORDER BY label`,
		)
		.all<Row>()
	return results.map((row) => hostedMcpEntrySchema.parse(entryFields(row)))
}

/** A malformed row never becomes a trusted destination or hides other entries. */
function publishedPreset(row: Row | null): HostedMcpPreset | null {
	if (!row) return null
	const parsed = hostedMcpEntrySchema.safeParse(entryFields(row))
	if (!parsed.success || parsed.data.visibility !== 'published') return null
	// An older writer can change scopes during a rolling deployment. Hide a
	// mismatched row until an administrator reviews and saves its draft again.
	if (
		row.scope_set !== hostedMcpPermissionKey(parsed.data.oauthScopes) ||
		row.tool_set !== hostedMcpPermissionKey(parsed.data.allowedTools)
	)
		return null
	return hostedMcpPublicSchema.parse(parsed.data)
}

export async function listPublishedHostedMcpPresets(db: D1Database) {
	const { results } = await db
		.prepare(
			`SELECT ${columns} FROM platform_hosted_mcp_choices WHERE visibility = 'published' ORDER BY label`,
		)
		.all<Row>()
	return results.map(publishedPreset).filter((preset) => preset !== null)
}

export async function getPublishedHostedMcpPreset(
	db: D1Database,
	name: string,
) {
	const row = await db
		.prepare(
			`SELECT ${columns} FROM platform_hosted_mcp_choices WHERE visibility = 'published' AND name = ?`,
		)
		.bind(name)
		.first<Row>()
	return publishedPreset(row)
}

export class HostedMcpListingChangedError extends McpCallerError {
	constructor() {
		super('This listing changed. Return to Integrations to review it again.')
	}
}

export const hostedMcpSelectionSchema = hostedMcpPublicSchema
	.pick({ name: true, revision: true })
	.strict()

/** Resolve the public reference again at creation, regardless of the caller. */
export async function resolveHostedMcpSelection(
	db: D1Database,
	input: {
		hosted: z.infer<typeof hostedMcpSelectionSchema>
		url?: string
		bearerToken?: string
		oauthScopes?: Array<string>
		allowedTools?: Array<string>
	},
) {
	const preset = await getPublishedHostedMcpPreset(db, input.hosted.name)
	if (
		!preset ||
		preset.revision !== input.hosted.revision ||
		(input.url !== undefined && input.url !== preset.url) ||
		input.bearerToken !== undefined ||
		input.oauthScopes !== undefined ||
		input.allowedTools !== undefined
	)
		throw new HostedMcpListingChangedError()
	return preset
}

export async function saveHostedMcpEntry(
	db: D1Database,
	input: z.infer<typeof hostedMcpSaveSchema>,
) {
	const {
		name,
		label,
		url,
		description,
		visibility,
		expectedRevision,
		oauthScopes,
		allowedTools,
	} = hostedMcpSaveSchema.parse(input)
	const scopeList = oauthScopes?.join(' ') ?? null
	const scopeSet = hostedMcpPermissionKey(oauthScopes)
	const toolSet = hostedMcpPermissionKey(allowedTools)
	// Publish only the exact reviewed draft. Both revision checks and uniqueness
	// constraints apply in the write, including concurrent operator edits.
	let write: D1PreparedStatement
	if (expectedRevision === undefined) {
		if (visibility !== 'draft') {
			throw new McpCallerError(
				'Save a draft before publishing a hosted connection.',
			)
		}
		write = db
			.prepare(
				`INSERT OR IGNORE INTO platform_hosted_mcp_choices (name, label, url, description, oauth_scopes, scope_set, tool_set)
			 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${columns}`,
			)
			.bind(name, label, url, description, scopeList, scopeSet, toolSet)
	} else if (visibility === 'published') {
		write = db
			.prepare(
				`UPDATE platform_hosted_mcp_choices SET visibility = 'published', revision = revision + 1
			 WHERE name = ? AND revision = ? AND visibility = 'draft'
			   AND label = ? COLLATE BINARY AND url = ? AND description = ? AND oauth_scopes IS ? AND scope_set = ? AND tool_set = ?
			 RETURNING ${columns}`,
			)
			.bind(
				name,
				expectedRevision,
				label,
				url,
				description,
				scopeList,
				scopeSet,
				toolSet,
			)
	} else {
		write = db
			.prepare(
				`UPDATE OR IGNORE platform_hosted_mcp_choices
			 SET label = ?, url = ?, description = ?, oauth_scopes = ?, scope_set = ?, tool_set = ?, visibility = 'draft', revision = revision + 1
			 WHERE name = ? AND revision = ? RETURNING ${columns}`,
			)
			.bind(
				label,
				url,
				description,
				scopeList,
				scopeSet,
				toolSet,
				name,
				expectedRevision,
			)
	}
	const row = await write.first<Row>()
	if (!row) {
		throw new McpCallerError(
			'List hosted connections again. Check the revision. Use a unique name, label and combination of URL and permissions. Publish only the unchanged draft.',
		)
	}
	return hostedMcpEntrySchema.parse(entryFields(row))
}
