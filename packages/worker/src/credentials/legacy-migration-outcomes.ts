import { z } from 'zod'

const legacyMigrationRefusalSchema = z.enum([
	'baseline_unavailable',
	'incomplete_scan',
	'triggers_changed',
	'no_literal_reference',
	'credential_not_found',
	'package_access_denied',
	'credential_newer_than_baseline',
	'policy_newer_than_baseline',
	'ineligible_credential',
	'unsupported_host_or_injection',
	'placement_not_allowed',
	'ambiguous_credential',
	'policy_audit_changed',
	'audit_unavailable',
	'history_incomplete',
	'unsupported_need',
	'existing_mapping',
	'no_compatible_credential',
	'unsupported_operation',
	'wider_host',
	'owner_decision',
	'write_guard_refused',
	'evidence_unavailable',
])

export type LegacyMigrationRefusal = z.infer<
	typeof legacyMigrationRefusalSchema
>

export const legacyMigrationOutcomeSchema = z.object({
	needKey: z.string(),
	outcome: z.enum([
		'eligible',
		'bound',
		'approval_required',
		'existing_mapping',
		'unverified',
	]),
	reason: legacyMigrationRefusalSchema.nullable(),
})

export type LegacyMigrationOutcome = z.infer<
	typeof legacyMigrationOutcomeSchema
>
