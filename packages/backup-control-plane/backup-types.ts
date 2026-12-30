import type { BackupExportPhase } from './backup-export-state.ts'

export type BackupEnvironment = {
	BACKUP_BUCKET: R2Bucket
	RESTORE_WORKFLOW: Workflow
	SEAL_WORKFLOW: Workflow
	PACED_DRILL_WORKFLOW: Workflow
	CLOUDFLARE_API_TOKEN: string
	DR_WORKER_TOKEN?: string
	DR_LEDGER_KEY?: string
	DR_LEDGER_KEY_NEXT?: string
	PACKAGE_APP_ZONE_ID?: string
	RESTORE_WORKER_ORIGIN?: string
	RESTORE_SIGNING_KEY?: string
	SOURCE_ACCOUNT_ID: string
	SOURCE_DATABASE_ID: string
	SOURCE_DATABASE_NAME: string
	SOURCE_DATABASES?: string
	/** JSON `[{ id, name }]` of paced D1 sources (full seal D1 source of truth). */
	D1_PACED_SOURCES?: string
	ALLOWED_SOURCE_ACCOUNT_IDS: string
	ALLOWED_SOURCE_DATABASE_IDS: string
	ENABLE_PRODUCTION_D1_BACKUPS: string
	BACKUP_BENCHMARK_APPROVED: string
	BUILD_COMMIT: string
	SENTRY_DSN?: string
	SENTRY_ENVIRONMENT?: string
	BACKUP_MANIFEST_SIGNING_KEY_ID: string
	BACKUP_MANIFEST_SIGNING_PRIVATE_KEY_PKCS8_BASE64: string
	BACKUP_MANIFEST_VERIFYING_PUBLIC_KEY_SPKI_BASE64: string
	ACCESS_TEAM_DOMAIN: string
	ACCESS_APP_AUD: string
	ACCESS_ALLOWED_EMAIL: string
	DRILL_ACCOUNT_ID: string
	PRIMARY_WORKER_ORIGIN: string
	DRILL_API_TOKEN?: string
	RESTORE_CONFIRM_SECRET?: string
	DR_RESTORE_SECRET?: string
	/** Bearer for agent seal enqueue, seal status, and paced drill status. */
	DR_OPS_SECRET?: string
}

export type ExportReady = {
	kind: Extract<BackupExportPhase, 'complete'>
	bookmark: string
	signedUrl: string
}

type ExportPending = {
	kind: Extract<BackupExportPhase, 'pending'>
	bookmark: string
}

/** Polling result expired from D1's short retention window. */
type ExportLost = {
	kind: Extract<BackupExportPhase, 'lost'>
}

export type ExportState = ExportReady | ExportPending | ExportLost

export type LogRecord = {
	event:
		| 'backup-disabled'
		| 'backup-failure'
		| 'backup-unrestorable-statements'
		| 'backup-stats-legacy-missing'
		| 'source-size-success'
		| 'source-size-failure'
		| 'full-backup-sealed'
		| 'full-backup-already-sealed'
		| 'full-backup-seal-skipped'
		| 'full-backup-seal-failure'
		| 'full-backup-seal-scan-stopped'
		| 'restore-drill-started'
		| 'paced-restore-drill-source-passed'
		| 'paced-restore-drill-source-failed'
		| 'ui-run-paced-drill'
		| 'restore-drill-success'
		| 'restore-drill-failure'
		| 'production-restore-safety-export-started'
		| 'production-restore-safety-export-complete'
		| 'production-restore-d1-import-started'
		| 'production-restore-d1-import-complete'
		| 'production-restore-complete'
		| 'production-restore-failure'
		| 'ui-seal-day'
		| 'ui-run-drill'
		| 'ui-restore-prepare'
		| 'ui-restore-execute'
		| 'ui-auth-rejected'
		| 'ui-action-failure'
	status: 'success' | 'failure' | 'stale-success' | 'disabled'
	day?: string
	instanceId?: string
	databaseId?: string
	databaseName?: string
	objectKey?: string
	manifestKey?: string
	bytes?: number
	sha256?: string
	errorCode?: string
	ageHours?: number
	sourceBytes?: number
	maxSourceBytes?: number
	blobsVerified?: number
	r2Calls?: number
	elapsedMs?: number
	maxStatementBytes?: number
	oversizedStatementCount?: number
	attempt?: number
	maxAttempts?: number
}
