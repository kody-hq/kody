import {
	mcpServerNamePattern,
	validateMcpServerUrl,
} from '@kody-internal/shared/mcp-servers.ts'
import { z } from 'zod'
import { assertPublicHttpsUrl } from '#mcp/events/ssrf.ts'
import type { HostedMcpPreset } from '#universal/hosted-mcp-presets.ts'
import { mcpOAuthScopesSchema } from '#worker/mcp-client/oauth-scopes.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

// Directory entries are public, stable OAuth endpoints. Signed URLs,
// tenant-specific setup and local development belong in the custom form.
function isHostedEndpoint(value: string) {
	const checked = validateMcpServerUrl(value)
	if (!checked.ok || checked.url !== value || /[?#]/.test(value)) return false
	let url: URL
	try {
		url = assertPublicHttpsUrl(value, 'url')
	} catch {
		return false
	}
	// Keep the directory to canonical DNS names, including IDN top-level
	// domains. The shared HTTPS check also allows public IP literals.
	const labels = url.hostname.split('.')
	const tld = labels.at(-1) ?? ''
	return (
		!url.port &&
		url.hostname.length <= 253 &&
		labels.every((label) =>
			/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
		) &&
		(/^[a-z]{2,}$/.test(tld) || tld.startsWith('xn--'))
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

type Row = Omit<Entry, 'oauthScopes'> & { oauth_scopes: string | null }

const columns =
	'name, label, url, description, visibility, revision, oauth_scopes'
function entryFields({ oauth_scopes, ...fields }: Row) {
	return oauth_scopes === null
		? fields
		: {
				...fields,
				oauthScopes:
					typeof oauth_scopes === 'string' ? oauth_scopes.split(' ') : [],
			}
}

export async function listHostedMcpEntries(db: D1Database) {
	const { results } = await db
		.prepare(`SELECT ${columns} FROM platform_hosted_mcp ORDER BY label`)
		.all<Row>()
	const entries: Array<Entry> = []
	const invalidEntries = []
	for (const row of results) {
		const parsed = hostedMcpEntrySchema.safeParse(entryFields(row))
		if (parsed.success) {
			entries.push(parsed.data)
		} else {
			// Expose only validated names and revisions, never rejected URLs or text.
			invalidEntries.push({
				name: fields.shape.name.safeParse(row.name).data ?? null,
				revision:
					hostedMcpEntrySchema.shape.revision.safeParse(row.revision).data ??
					null,
			})
		}
	}
	return { entries, invalidEntries }
}

/** A malformed row never becomes a trusted destination or hides other entries. */
function publishedPreset(row: Row | null): HostedMcpPreset | null {
	if (!row) return null
	const parsed = hostedMcpEntrySchema.safeParse(entryFields(row))
	if (!parsed.success || parsed.data.visibility !== 'published') return null
	return hostedMcpPublicSchema.parse(parsed.data)
}

export async function listPublishedHostedMcpPresets(db: D1Database) {
	const { results } = await db
		.prepare(
			`SELECT ${columns} FROM platform_hosted_mcp WHERE visibility = 'published' ORDER BY label`,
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
			`SELECT ${columns} FROM platform_hosted_mcp WHERE visibility = 'published' AND name = ?`,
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
	},
) {
	const preset = await getPublishedHostedMcpPreset(db, input.hosted.name)
	if (
		!preset ||
		preset.revision !== input.hosted.revision ||
		(input.url !== undefined && input.url !== preset.url) ||
		input.bearerToken !== undefined ||
		input.oauthScopes !== undefined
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
	} = hostedMcpSaveSchema.parse(input)
	const scopeList = oauthScopes?.join(' ') ?? null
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
				`INSERT OR IGNORE INTO platform_hosted_mcp (name, label, url, description, oauth_scopes)
			 VALUES (?, ?, ?, ?, ?) RETURNING ${columns}`,
			)
			.bind(name, label, url, description, scopeList)
	} else if (visibility === 'published') {
		write = db
			.prepare(
				`UPDATE platform_hosted_mcp SET visibility = 'published', revision = revision + 1
			 WHERE name = ? AND revision = ? AND visibility = 'draft'
			   AND label = ? COLLATE BINARY AND url = ? AND description = ? AND oauth_scopes IS ?
			 RETURNING ${columns}`,
			)
			.bind(name, expectedRevision, label, url, description, scopeList)
	} else {
		write = db
			.prepare(
				`UPDATE OR IGNORE platform_hosted_mcp
			 SET label = ?, url = ?, description = ?, oauth_scopes = ?, visibility = 'draft', revision = revision + 1
			 WHERE name = ? AND revision = ? RETURNING ${columns}`,
			)
			.bind(label, url, description, scopeList, name, expectedRevision)
	}
	const row = await write.first<Row>()
	if (!row) {
		throw new McpCallerError(
			'List hosted connections again. Check the revision, unique name, label and URL, and publish only the unchanged draft.',
		)
	}
	return hostedMcpEntrySchema.parse(entryFields(row))
}
