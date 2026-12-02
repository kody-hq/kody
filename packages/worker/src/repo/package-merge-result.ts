import type { CredentialNeedChange } from '#worker/credentials/credential-needs-approval.ts'

export type PackageMergeCheckSummary = {
	run_id: string
	failed_checks: ReadonlyArray<{ kind: string; message: string }>
	manifest_name: string | null
}

export type PackageMergeRequestResult =
	| {
			status: 'merged'
			merged_commit: string
			published_commit: string
			branch_kept_newer_commits?: true
	  }
	| { status: 'conflict' }
	| { status: 'checks_failed'; checks: PackageMergeCheckSummary }
	| {
			status: 'stale'
			current_branch_commit: string | null
			current_base_commit: string | null
	  }
	| {
			status: 'main_not_published'
			current_base_commit: string | null
			published_commit: string | null
	  }
	| { status: 'owner_must_merge'; request_url: string }
	| { status: 'main_moved'; current_base_commit: string | null }
	| { status: 'finish_publishing'; merged_commit: string }
	| {
			status: 'credential_needs_approval'
			changes: ReadonlyArray<CredentialNeedChange>
	  }
