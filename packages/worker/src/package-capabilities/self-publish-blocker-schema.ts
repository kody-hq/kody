import { z } from 'zod'

const storageMatchSchema = z.object({
	path: z.string(),
	line: z.number().int().positive(),
	column: z.number().int().positive(),
	pattern: z.enum([
		'packageStorage',
		'readOnlyPackageStorage',
		'storageQuery',
		'storageExport',
		'kodyBracket',
		'bracketKey',
	]),
	access: z.enum(['read', 'write']),
	snippet: z.string(),
})

const manifestFieldSchema = z.enum([
	'secretMounts',
	'secretProvider',
	'subscriptions',
	'emits',
	'jobs',
	'webhooks',
])

export const selfPublishBlockerReasonSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('unpublished'),
		sourceId: z.string(),
	}),
	z.object({
		kind: z.literal('stale_dependencies'),
		sourceId: z.string(),
		pinnedCommit: z.string(),
		livePublishedCommit: z.string().nullable(),
	}),
	z.object({
		kind: z.literal('credential_entry'),
		credentialId: z.string().optional(),
		name: z.string().optional(),
		via: z.array(z.string()),
	}),
	z.object({
		kind: z.literal('storage_entry'),
		storageId: z.string(),
		via: z.array(z.string()),
		assumed: z.literal(true).optional(),
		matches: z.array(storageMatchSchema).optional(),
	}),
	z.object({
		kind: z.literal('realtime_entry'),
		anonymousRealtime: z.enum(['receive', 'two-way']),
	}),
	z.object({
		kind: z.literal('manifest_field'),
		field: manifestFieldSchema,
		sourceId: z.string(),
	}),
	z.object({
		kind: z.literal('credential_needs'),
		sourceId: z.string(),
		needCount: z.number().int().nonnegative(),
		executorNeedCount: z.number().int().nonnegative().optional(),
	}),
	z.object({ kind: z.literal('not_audited') }),
	z.object({
		kind: z.literal('audit_not_passed'),
		verdict: z.enum(['fix_first', 'do_not_approve']),
	}),
	z.object({ kind: z.literal('not_permitted') }),
])

export const selfPublishBlockerSchema = z.enum([
	'unpublished',
	'stale_dependencies',
	'declares_credentials',
	'declares_capabilities',
	'not_audited',
	'audit_not_passed',
	'not_permitted',
])

export const selfPublishBlockerDetailOutputSchema = z.object({
	self_publish_blocker: selfPublishBlockerSchema,
	self_publish_blocker_reasons: z.array(selfPublishBlockerReasonSchema),
	self_publish_blocker_message: z.string(),
})
