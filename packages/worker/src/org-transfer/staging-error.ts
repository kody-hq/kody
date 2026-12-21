const stagingCauses = {
	staging_journal_inactive: [
		'Org transfer staging is no longer active.',
		'Run a fresh dry run and apply promptly. If staging expires again, transfer fewer resources per apply.',
	],
	staging_inactive: [
		'Staged artifact plan is no longer active.',
		'Run a fresh dry run and apply promptly. If staging expires again, transfer fewer resources per apply.',
	],
	staged_release_expired: [
		'The staged package release expired.',
		'Run a fresh dry run and apply the newly reviewed plan promptly.',
	],
	staged_release_changed: [
		'The staged package release no longer matches the reviewed source or content.',
		'Reconcile or publish the source package, then run a fresh dry run and review the plan.',
	],
	staged_git_ref_unavailable: [
		'The reviewed Git ref could not be verified.',
		'Check Artifacts Git availability. If the source default branch differs from the published commit, publish or reconcile the source branch. Then run a fresh dry run.',
	],
	staged_credential_needs_unavailable: [
		'The staged package credential requirements could not be read.',
		'Run a fresh dry run to restage the credential requirements. If it recurs, investigate the named checkpoint.',
	],
	staged_bundle_unavailable: [
		'A reviewed package bundle expired, changed, or could not be prepared.',
		'Run a fresh dry run to rebuild and review the package release. If it recurs, investigate the named checkpoint.',
	],
	staged_artifact_integrity_failed: [
		'A staged package artifact did not pass ownership or integrity verification.',
		'Run a fresh dry run to restage the package. If it recurs, investigate the named checkpoint before retrying.',
	],
	staged_storage_changed: [
		'The staged storage cursor, page, or schema did not match the expected copy.',
		'Pause writes to the storage being moved, then run a fresh dry run and review the plan.',
	],
} satisfies Record<string, [string, string]>

export class OrgTransferStagingError extends Error {
	readonly code: keyof typeof stagingCauses

	constructor(code: keyof typeof stagingCauses, options?: ErrorOptions) {
		super(stagingCauses[code][0], options)
		this.code = code
	}

	get recovery() {
		return stagingCauses[this.code][1]
	}
}
