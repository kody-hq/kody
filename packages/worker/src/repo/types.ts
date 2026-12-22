import { repoSessionState } from './repo-session-state.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import type { CredentialNeedsApprovalRequired } from '#worker/credentials/credential-needs-approval.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'
import type { PublishPhaseTimings } from './publish-phase-timing.ts'
import type { RepoCheckKind } from './checks.ts'

export const entityKindValues = ['package', 'repo'] as const
export type EntityKind = (typeof entityKindValues)[number]

export const entitySourceRowSchema = z.object({
	id: z.string(),
	user_id: z.string(),
	entity_kind: z.enum(entityKindValues),
	entity_id: z.string(),
	repo_id: z.string(),
	published_commit: z.string().nullable(),
	publish_attempt_seq: z.number().default(0),
	published_attempt: z.number().default(0),
	/**
	 * Last published commit whose every bundle artifact target is saved.
	 * Runtime readers serve this commit; see `toServingSourceView`.
	 */
	pending_assets_digest: z.string().optional(),
	assets_manifest_digest: z.string().nullable().optional(),
	serving_commit: z.string().nullable().optional(),
	previous_serving_commit: z.string().nullable().optional(),
	/**
	 * A published commit whose build is complete but that waits for its
	 * internet-visible app's owner to approve wider capabilities. Everyone
	 * keeps `serving_commit` until then; see `advanceServingCommit`.
	 */
	held_commit: z.string().nullable().optional(),
	indexed_commit: z.string().nullable(),
	manifest_path: z.string(),
	source_root: z.string(),
	last_external_check_at: z.string().nullable(),
	external_check_until: z.string().nullable(),
	created_at: z.string(),
	updated_at: z.string(),
})

export type EntitySourceRow = Omit<
	z.infer<typeof entitySourceRowSchema>,
	'user_id' | 'publish_attempt_seq' | 'published_attempt'
> & {
	/** Owner id bytes as stored. Storage keys use this value untrimmed. */
	user_id: OwnerId
	publish_attempt_seq?: number
	published_attempt?: number
	artifactPublication?: {
		publishedCommit: string | null
		transferId: string | null
	}
}

export const repoSessionStatusValues = repoSessionState.values

export const repoSessionRowSchema = z.object({
	id: z.string(),
	user_id: z.string(),
	source_id: z.string(),
	source_repo_id: z.string(),
	session_branch: z.string(),
	source_branch: z.string(),
	base_commit: z.string(),
	source_root: z.string(),
	conversation_id: z.string().nullable(),
	status: z.enum(repoSessionStatusValues),
	expires_at: z.string().nullable(),
	last_checkpoint_at: z.string().nullable(),
	last_checkpoint_commit: z.string().nullable(),
	last_check_run_id: z.string().nullable(),
	last_check_tree_hash: z.string().nullable(),
	created_at: z.string(),
	updated_at: z.string(),
})

export type RepoSessionRow = Omit<
	z.infer<typeof repoSessionRowSchema>,
	'user_id'
> & {
	/** Owner id bytes as stored. RepoSessionIndex is named with this value untrimmed. */
	user_id: OwnerId
}

export type RepoSearchMode = 'literal' | 'regex'
export type RepoSearchOutputMode = 'content' | 'files'

export type RepoSearchMatch = {
	line: number
	column: number
	match: string
	lineText: string
	beforeLines: Array<string>
	afterLines: Array<string>
}

export type RepoSearchFileMatch = {
	path: string
	matches: Array<RepoSearchMatch>
}

export type RepoSessionSearchResult = {
	files: Array<RepoSearchFileMatch>
	totalFiles: number
	totalMatches: number
	outputMode: RepoSearchOutputMode
	truncated: boolean
}

export type RepoSessionDiscardResult = {
	ok: true
	sessionId: string
	deleted: boolean
}

export type RepoSessionInfoResult = {
	id: string
	source_id: string
	source_root: string
	base_commit: string
	session_branch: string
	source_branch: string
	conversation_id: string | null
	last_checkpoint_commit: string | null
	last_check_run_id: string | null
	last_check_tree_hash: string | null
	expires_at: string | null
	created_at: string
	updated_at: string
	published_commit: string | null
	manifest_path: string
	entity_type: EntityKind
	/** Latest `repoPublishSession` attempt on this session (repoGetSession only). */
	last_publish?: RepoSessionLastPublish | null
}

/**
 * `running`: in progress. `interrupted`: the server restarted mid-publish;
 * retrying resumes it. `failed`: threw; nothing moved unless
 * `published_commit` on the session says otherwise. `not_published`: returned
 * a non-ok status (`result_status`) such as `base_moved`. `pushed`: pushed
 * without promotion; the live `published_commit` did not change.
 * `finalizing`: the source commit was recorded and artifact finalization
 * is in progress. `finalization_failed`: it stopped with `error_message`.
 */
export type RepoSessionLastPublish = {
	state:
		| 'running'
		| 'interrupted'
		| 'finalizing'
		| 'finalization_failed'
		| 'published'
		| 'pushed'
		| 'not_published'
		| 'failed'
	started_at: string
	finished_at: string | null
	published_commit: string | null
	result_status: string | null
	error_name: string | null
	error_message: string | null
}

export type RepoSessionTreeResult = {
	path: string
	name: string
	type: 'file' | 'directory' | 'symlink'
	size: number
	children?: Array<RepoSessionTreeResult>
}

type RepoSessionReplaceOptions = {
	caseSensitive?: boolean
	regex?: boolean
	wholeWord?: boolean
	contextBefore?: number
	contextAfter?: number
	maxMatches?: number
}

type RepoSessionWriteJsonOptions = {
	spaces?: number
}

type RepoSessionWriteEdit = {
	kind: 'write'
	path: string
	content: string
}

type RepoSessionReplaceEdit = {
	kind: 'replace'
	path: string
	search: string
	replacement?: string
	options?: RepoSessionReplaceOptions
}

type RepoSessionWriteJsonEdit = {
	kind: 'writeJson'
	path: string
	value: unknown
	options?: RepoSessionWriteJsonOptions
}

type RepoSessionDeleteEdit = {
	kind: 'delete'
	path: string
}

type RepoSessionMoveEdit = {
	kind: 'move'
	path: string
	to: string
}

export type RepoSessionEdit =
	| RepoSessionWriteEdit
	| RepoSessionReplaceEdit
	| RepoSessionWriteJsonEdit
	| RepoSessionDeleteEdit
	| RepoSessionMoveEdit

export type RepoSessionApplyEditsResult = {
	dryRun: boolean
	totalChanged: number
	edits: Array<{
		path: string
		changed: boolean
		content: string
		diff: string
	}>
}

export type RepoSessionCheckStatus = {
	runId: string | null
	treeHash: string | null
	checkedAt: string | null
	ok: boolean | null
	results: Array<{
		kind: RepoCheckKind
		ok: boolean
		message: string
	}> | null
}

export type RepoSessionCheckRun = {
	ok: boolean
	results: Array<{
		kind: RepoCheckKind
		ok: boolean
		message: string
	}>
	/** Null when package.json itself failed to parse or was missing. */
	manifest: AuthoredPackageJson | null
	runId: string
	treeHash: string
	checkedAt: string
}

export type RepoSessionPublishResult =
	| {
			status: 'ok'
			sessionId: string
			publishedCommit: string
			message: string
			legacyPlaceholderPublishNotice?: string
	  }
	| {
			status: 'checks_outdated'
			sessionId: string
			message: string
			publishedCommit: null
	  }
	| {
			status: 'base_moved'
			sessionId: string
			message: string
			publishedCommit: null
			sessionBaseCommit: string
			currentPublishedCommit: string | null
			repairHint: 'repoRebaseSession'
	  }
	| {
			status: 'merge_request_ready'
			sessionId: string
			publishedCommit: null
			pendingCommit: string
			currentPublishedCommit: string | null
			packageId: string
			packageName: string
			branch: string
			title: string
			credentialNotice: string | null
	  }
	| {
			status: 'approval_required'
			sessionId: string
			message: string
			publishedCommit: null
			currentPublishedCommit: string | null
			approval: CredentialNeedsApprovalRequired
			credentialNotice: string | null
			legacyPlaceholderPublishNotice?: string
	  }

export type RepoExternalPublishResult =
	| {
			status: 'already_published'
			assets_promoted?: boolean
			published_commit: string | null
			/**
			 * True when already_published rewrote a missing or mismatched source
			 * snapshot. Callers must force artifact rebuild so same-commit leftovers
			 * cannot keep serving. Omit / false when the snapshot already matches.
			 */
			force_artifact_rebuild?: boolean
			/**
			 * True when tip already matched HEAD but publish checks were re-run
			 * because the stored check/stamp version was missing (an earlier
			 * finalize was interrupted after the pointer moved) or older than the
			 * current checker; the live tip's finalize was then finished. Omit /
			 * false on a true no-op.
			 */
			checks_rerun?: boolean
			/** Present when checks_rerun explains the same-commit revalidation. */
			message?: string
			phase_timings?: PublishPhaseTimings
			/** Names stale static dependents still reading kept or removed mounts. */
			secret_mount_compat?: string | null
			allowed_packages_publish_notice?: string | null
			oidc_webhook_publish_notice?: string
			credential_supplier_alias_notice?: string
			legacy_placeholder_publish_notice?: string
	  }
	| {
			status: 'not_fast_forward'
			previous_commit: string
			published_commit: string
			message: string
	  }
	| {
			status: 'checks_failed'
			failed_checks: NonNullable<RepoSessionCheckStatus['results']>
			/** Null when package.json itself failed to parse or was missing. */
			manifest: AuthoredPackageJson | null
			run_id: string
	  }
	| {
			status: 'published'
			previous_commit: string | null
			published_commit: string
			manifest: AuthoredPackageJson
			checks: NonNullable<RepoSessionCheckStatus['results']>
			phase_timings?: PublishPhaseTimings
			/** Names stale static dependents still reading kept or removed mounts. */
			secret_mount_compat?: string | null
			/**
			 * Warning when this package fills a user credential whose
			 * allowed-packages list excludes it.
			 */
			allowed_packages_publish_notice?: string | null
			oidc_webhook_publish_notice?: string
			credential_supplier_alias_notice?: string
			legacy_placeholder_publish_notice?: string
	  }
	| {
			status: 'protected'
			previous_commit: string | null
			pending_commit: string
			message: string
			packageId: string
			packageName: string
			/** Names stale static dependents still reading kept or removed mounts. */
			secret_mount_compat?: string | null
			allowed_packages_publish_notice?: string | null
			oidc_webhook_publish_notice?: string
			credential_supplier_alias_notice?: string
			legacy_placeholder_publish_notice?: string
	  }
	| {
			status: 'approval_required'
			previous_commit: string | null
			pending_commit: string
			message: string
			approval: CredentialNeedsApprovalRequired
			secret_mount_compat?: string | null
			allowed_packages_publish_notice?: string | null
			oidc_webhook_publish_notice?: string
			credential_supplier_alias_notice?: string
			legacy_placeholder_publish_notice?: string
	  }

export type RepoSourceBootstrapResult = {
	sessionId: string
	publishedCommit: string
	message: string
	legacyPlaceholderPublishNotice?: string
	/**
	 * Workspace tree after bootstrap. Required for dest-HEAD first publish so
	 * the published snapshot is the forked repo plus overlays, not just the
	 * rewritten files passed into sync.
	 */
	files?: Record<string, string>
	serverTiming?: Array<ServerTimingEntry>
}

export type RepoSessionRebaseResult = {
	ok: true
	sessionId: string
	baseCommit: string
	headCommit: string | null
	merged: boolean
}

/** Authoring publish checks on one pushed commit, without publishing it. */
export type RepoExternalRefCheckResult = {
	commit: string
	ok: boolean
	results: NonNullable<RepoSessionCheckStatus['results']>
}
