import { defineDomain } from '#mcp/capabilities/define-domain.ts'
import {
	adminMarketingRecipientListCapability,
	adminMarketingOptInSetCapability,
	adminMarketingEmailSendCapability,
	adminMarketingDeliveryEventListCapability,
} from './admin-marketing.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { adminAuditLogQueryCapability } from './admin-audit-log-query.ts'
import { adminPreviewWorkerLogsQueryCapability } from './admin-preview-worker-logs-query.ts'
import { adminCommunityActivityListCapability } from './admin-community-activity-list.ts'
import { adminCreditEligibilitySetCapability } from './admin-credit-eligibility-set.ts'
import { adminCreditGrantCapability } from './admin-credit-grant.ts'
import { adminCreditWalletGetCapability } from './admin-credit-wallet-get.ts'
import { adminOrgLimitOverridesSetCapability } from './admin-org-limit-overrides-set.ts'
import { adminOrgPlanSetCapability } from './admin-org-plan-set.ts'
import { adminFreePlanMigrationCapability } from './admin-free-plan-migration.ts'
import { adminOrgCreditGrantCapability } from './admin-org-credit-grant.ts'
import { adminOrgCompedSeatsSetCapability } from './admin-org-comped-seats-set.ts'
import { adminOrgCreditEligibilitySetCapability } from './admin-org-credit-eligibility-set.ts'
import { adminOrgLimitsGetCapability } from './admin-org-limits-get.ts'
import { adminOrgGetCapability } from './admin-org-get.ts'
import { adminOrgSeatQuantityReportCapability } from './admin-org-seat-quantity-report.ts'
import { adminInsightsGetCapability } from './admin-insights-get.ts'
import { adminClientVersionReportCapability } from './admin-client-version-report.ts'
import { adminRecapRollupReportCapability } from './admin-recap-rollup-report.ts'
import { adminOrgResourceTransferCapability } from './admin-org-resource-transfer.ts'
import {
	adminPackageTransferCapability,
	adminPackageTransferDryRunJobCapability,
} from './admin-package-transfer.ts'
import { adminPackageCopyCapability } from './admin-package-copy.ts'
import { adminCredentialCopyCapability } from './admin-credential-copy.ts'
import { adminCredentialTransferCapability } from './admin-credential-transfer.ts'
import { adminCredentialNeedsBackfillIdentifyCapability } from './admin-credential-needs-backfill-identify.ts'
import { adminCredentialNeedsBackfillCapability } from './admin-credential-needs-backfill.ts'
import { adminPinnedConnectionMigrateCapability } from './admin-pinned-connection-migrate.ts'
import {
	adminCredentialNeedsRolloutActivateCapability,
	adminCredentialNeedsRolloutDisableCapability,
	adminCredentialNeedsRolloutStatusCapability,
} from './admin-credential-needs-rollout.ts'
import { adminStaleCredentialMappingsCleanupCapability } from './admin-stale-credential-mappings-cleanup.ts'
import { adminOrgTransferApplyStatusCapability } from './admin-org-transfer-apply-status.ts'
import { adminOrgRestoreCapability } from './admin-org-restore.ts'
import { adminPackageAppCustomHostnameRemoveCapability } from './admin-package-app-custom-hostname-remove.ts'
import { adminCommunityListingLicenseBackfillCapability } from './admin-community-listing-license-backfill.ts'
import { adminCommunityOrphanForksCleanupCapability } from './admin-community-orphan-forks-cleanup.ts'
import { adminOrphanEntitySourcesCleanupCapability } from './admin-orphan-entity-sources-cleanup.ts'
import { adminOrphanPackageStorageCleanupCapability } from './admin-orphan-package-storage-cleanup.ts'
import { adminFeatureFlagDeleteStaleCapability } from './admin-feature-flag-delete-stale.ts'
import { adminFeatureFlagListCapability } from './admin-feature-flag-list.ts'
import { adminFeatureFlagOrgOverrideCapability } from './admin-feature-flag-org-override.ts'
import { adminFeatureFlagOverrideCapability } from './admin-feature-flag-override.ts'
import {
	adminFeatureFlagRepoCheckCapability,
	adminFeatureFlagRepoOverrideCapability,
} from './admin-feature-flag-repo-override.ts'
import { adminFeatureFlagSetCapability } from './admin-feature-flag-set.ts'
import { adminStatusPushEnrollmentCapability } from './admin-status-push-enrollment.ts'
import { adminStatusIncidentCapability } from './admin-status-incident.ts'
import { adminIncidentAudienceResolveCapability } from './admin-incident-audience-resolve.ts'
import { adminIncidentEmailSendCapability } from './admin-incident-email-send.ts'
import { adminRepoPushQueueCostCapability } from './admin-repo-push-queue-cost.ts'
import {
	adminCodemodStaleRunListCapability,
	adminCodemodStaleRunRecoverCapability,
} from './admin-codemod-stale-run.ts'
import { adminPackageCodemodApplyCapability } from './admin-package-codemod-apply.ts'
import { adminPackageCodemodDryRunCapability } from './admin-package-codemod-dry-run.ts'
import { adminPackageCodemodKodyCommitReportCapability } from './admin-package-codemod-kody-commit-report.ts'
import { adminPackageHistoryRepairCapability } from './admin-package-history-repair.ts'
import { adminPackageCodemodOwnerNoticeCapability } from './admin-package-codemod-owner-notice.ts'
import { adminPackageCodemodRevertCapability } from './admin-package-codemod-revert.ts'
import { adminPackageCodemodScanCapability } from './admin-package-codemod-scan.ts'
import { adminPackagePlacementFailuresCapability } from './admin-package-placement-failures.ts'
import { adminPackageArtifactEvidenceCapability } from './admin-package-artifact-evidence.ts'
import { adminPackageJobAttributionRepairCapability } from './admin-package-job-attribution-repair.ts'
import { adminPackageJobsPauseCapability } from './admin-package-jobs-pause.ts'
import { adminPackageProvenanceCapability } from './admin-package-provenance.ts'
import { adminPlatformExecutionCountsCapability } from './admin-platform-execution-counts.ts'
import { adminPlatformHostedMcpListCapability } from './admin-platform-hosted-mcp-list.ts'
import { adminPlatformHostedMcpSaveCapability } from './admin-platform-hosted-mcp-save.ts'
import { adminPlatformOauthAppDeleteCapability } from './admin-platform-oauth-app-delete.ts'
import { adminPlatformOauthAppListCapability } from './admin-platform-oauth-app-list.ts'
import { adminPlatformOauthAppSaveCapability } from './admin-platform-oauth-app-save.ts'
import { adminPlatformProviderMarkDeleteCapability } from './admin-platform-provider-mark-delete.ts'
import { adminPlatformProviderMarkListCapability } from './admin-platform-provider-mark-list.ts'
import { adminPlatformProviderMarkSaveCapability } from './admin-platform-provider-mark-save.ts'
import { adminPlatformFeedbackGetCapability } from './admin-platform-feedback-get.ts'
import { adminPlatformFeedbackListCapability } from './admin-platform-feedback-list.ts'
import { adminPlatformFeedbackUpdateCapability } from './admin-platform-feedback-update.ts'
import { adminDeadLetterQueueAckCapability } from './admin-dead-letter-queue-ack.ts'
import { adminDeadLetterQueueListCapability } from './admin-dead-letter-queue-list.ts'
import { adminDeadLetterQueuePeekCapability } from './admin-dead-letter-queue-peek.ts'
import { adminDeadLetterQueuePurgeCapability } from './admin-dead-letter-queue-purge.ts'
import { adminDeadLetterQueueReplayCapability } from './admin-dead-letter-queue-replay.ts'
import { adminWebhookDeliveryLedgerResetCapability } from './admin-webhook-delivery-ledger-reset.ts'
import { adminUserUsageCapability } from './admin-user-usage.ts'
import { adminFleetErrorRateCapability } from './admin-fleet-error-rate.ts'
import { adminOrgUsageCapability } from './admin-org-usage.ts'
import {
	adminMonthlySafetyCapCrossingsAcknowledgeCapability,
	adminMonthlySafetyCapCrossingsListCapability,
	adminMonthlySafetyCapHeavyOrgsCapability,
	adminMonthlySafetyCapUtilizationCapability,
} from './admin-monthly-safety-caps.ts'
import { adminUserOauthGrantsCapability } from './admin-user-oauth-grants.ts'
import { adminSystemEmailClassifyCapability } from './admin-system-email-classify.ts'
import { adminSystemEmailDeleteCapability } from './admin-system-email-delete.ts'
import { adminEmailSuppressionClearCapability } from './admin-email-suppression-clear.ts'
import { adminEmailSuppressionListCapability } from './admin-email-suppression-list.ts'
import { adminSystemEmailSendListCapability } from './admin-system-email-send-list.ts'
import { adminSystemEmailGetCapability } from './admin-system-email-get.ts'
import { adminSystemEmailListCapability } from './admin-system-email-list.ts'
import { adminSystemEmailSendCapability } from './admin-system-email-send.ts'
import { adminSystemEmailSenderRuleDeleteCapability } from './admin-system-email-sender-rule-delete.ts'
import { adminSystemEmailSenderRuleListCapability } from './admin-system-email-sender-rule-list.ts'
import { adminSystemEmailSenderRuleSetCapability } from './admin-system-email-sender-rule-set.ts'
import { adminUserCreateCapability } from './admin-user-create.ts'
import { adminHandleGetCapability } from './admin-handle-get.ts'
import { adminOauthConnectionHostsListCapability } from './admin-oauth-connection-hosts-list.ts'
import { adminWebhookRejectionReportCapability } from './admin-webhook-rejection-report.ts'
import { adminWebhookVerificationScanCapability } from './admin-webhook-verification-scan.ts'
import { adminUserGetCapability } from './admin-user-get.ts'
import { adminUserListCapability } from './admin-user-list.ts'
import { adminUserUpdateCapability } from './admin-user-update.ts'
import { adminUserAccountDeleteCapability } from './admin-user-account-delete.ts'
import { adminUserVerifyCapability } from './admin-user-verify.ts'
import { adminEmailDestinationVerifyCapability } from './admin-email-destination-verify.ts'
import { adminAccountDeletionAbortCapability } from './admin-account-deletion-abort.ts'
import { adminAccountWriteLeaseListCapability } from './admin-account-write-lease-list.ts'
import { adminAccountWriteLeaseRepairCapability } from './admin-account-write-lease-repair.ts'
import { adminPersonalOrgRepairCapability } from './admin-personal-org-repair.ts'
import { adminUserMeterParityCapability } from './admin-user-meter-parity.ts'
import { adminRunLogSqlBillingCapability } from './admin-run-log-sql-billing.ts'
import { adminWorkflowStoppedAttemptsCloseCapability } from './admin-workflow-stopped-attempts-close.ts'
import { adminUserMeterStorageReconcileCapability } from './admin-user-meter-storage-reconcile.ts'
import { adminMailboxMaintenanceCapability } from './admin-mailbox-maintenance.ts'
import { adminAppStarterAddCapability } from './admin-app-starter-add.ts'
import { adminAppStarterListCapability } from './admin-app-starter-list.ts'
import { adminAppStarterRemoveCapability } from './admin-app-starter-remove.ts'
import { adminAppStarterUpdateCapability } from './admin-app-starter-update.ts'
import {
	adminPackageWasmAllowCapability,
	adminPackageWasmDenyCapability,
	adminPackageWasmDenylistCapability,
} from './admin-package-wasm-denylist.ts'
import { adminReservedUsernameAddCapability } from './admin-reserved-username-add.ts'
import { adminReservedUsernameListCapability } from './admin-reserved-username-list.ts'
import { adminReservedUsernameRemoveCapability } from './admin-reserved-username-remove.ts'
import { adminMemberlessTeamOrgsCleanupCapability } from './admin-memberless-team-orgs-cleanup.ts'
import { adminUnverifiedAccountPurgeRunCapability } from './admin-unverified-account-purge-run.ts'
import { adminSoftDeletePurgeRunCapability } from './admin-soft-delete-purge-run.ts'
import { adminPublishedImportableArtifactBackfillCapability } from './admin-published-importable-artifact-backfill.ts'
import { adminPublishedSourceSnapshotBackfillCapability } from './admin-published-source-snapshot-backfill.ts'
import { adminPublishedCommitRefRepairCapability } from './admin-published-commit-ref-repair.ts'
import { adminProtectedMainMigrateCapability } from './admin-protected-main-migrate.ts'
import {
	adminAdoptPackageFinalizationCapability,
	adminPublishFinalizeResumeCapability,
} from './admin-publish-finalize-resume.ts'
import { adminCredentialInventoryScanCapability } from './admin-credential-inventory-scan.ts'
import { adminLegacyCredentialUsageCapability } from './admin-legacy-credential-usage.ts'
import { adminLegacyCredentialMigrationPreviewCapability } from './admin-legacy-credential-migration-preview.ts'
import { adminLegacyPlaceholderFleetAuditCapability } from './admin-legacy-placeholder-fleet-audit.ts'
import { adminCredentialPathSegmentImpactCapability } from './admin-credential-path-segment-impact.ts'
import { adminCredentialAllowedPackagesWouldBlockReportCapability } from './admin-credential-allowed-packages-would-block-report.ts'
import { adminCreatorAccessBackfillCapability } from './admin-creator-access-backfill.ts'
import { adminPreBindingArtifactRebuildCapability } from './admin-pre-binding-artifact-rebuild.ts'
import { adminCredentialAttributionLogReportCapability } from './admin-credential-attribution-log-report.ts'
import { adminAppDbStorageReportCapability } from './admin-app-db-storage-report.ts'
import { adminDrSealStatusCapability } from './admin-dr-seal-status.ts'
import { adminListedPackageCredentialUseDetailCapability } from './admin-listed-package-credential-use-detail.ts'
import { adminPackageAppCapabilityMigrationReportCapability } from './admin-package-app-capability-migration-report.ts'
import { adminPackageCredentialSupplierReportCapability } from './admin-package-credential-supplier-report.ts'
import { adminPackageCredentialSupplierInventoryCapability } from './admin-package-credential-supplier-inventory.ts'
import { adminPackageCredentialSupplierClosureBackfillCapability } from './admin-package-credential-supplier-closure-backfill.ts'
import { adminPackageScopedSecretReportCapability } from './admin-package-scoped-secret-report.ts'
import { adminPackageAppUnknownPublisherReportCapability } from './admin-package-app-unknown-publisher-report.ts'
import { adminUnmappableCredentialLockReportCapability } from './admin-unmappable-credential-lock-report.ts'
import { adminCredentialBackfillCapability } from './admin-credential-backfill.ts'
import { adminCredentialMappingHistoryBackfillCapability } from './admin-credential-mapping-history-backfill.ts'
import { adminCredentialMappingHistoryRepairCapability } from './admin-credential-mapping-history-repair.ts'
import { adminLegacyMigrationRollbackCleanupCapability } from './admin-legacy-migration-rollback-cleanup.ts'
import { adminJobOwnerEnablementBackfillCapability } from './admin-job-owner-enablement-backfill.ts'
import { adminJobCallerContextPackageIdBackfillCapability } from './admin-job-caller-context-package-id-backfill.ts'
import { adminJobRunObservabilityResetCapability } from './admin-job-run-observability-reset.ts'
import { adminMemoryPersonalizeCopyCapability } from './admin-memory-personalize-copy.ts'
import { adminMemoryPersonalizePurgeCapability } from './admin-memory-personalize-purge.ts'

export const adminDomain = defineDomain({
	name: capabilityDomainNames.admin,
	description:
		'Admin-only operator tools for accounts, flags, maintenance, and community metadata.',
	keywords: [
		'admin',
		'rbac',
		'account metadata',
		'users',
		'roles',
		'plans',
		'email verification',
		'verify',
		'audit',
		'feature flags',
		'system email',
		'platform feedback',
		'dead letter queue',
		'community activity',
		'orphan forks',
		'platform oauth apps',
		'provider marks',
		'codemod',
		'package codemod',
		'fleet',
		'migration',
		'user meter',
		'parity',
		'run log',
		'sql billing',
		'placement refusal',
		'cutover',
		'reconcile',
		'storage bytes',
		'mailbox',
		'maintenance',
		'retention',
		'unverified account purge',
		'soft delete purge',
		'published importable artifact backfill',
		'published source snapshot backfill',
		'missing artifacts',
		'missing snapshot',
		'reserved username',
		'handle',
		'org slug',
		'credits',
		'credit grant',
		'credit eligibility',
		'limit overrides',
		'org limits',
		'org transfer',
		'move org resources',
		'credential inventory',
		'credential backfill',
		'job owner enablement backfill',
		'job caller context package id backfill',
		'cron enablement backfill',
		'memory personalize',
		'memory copy',
		'personal memory migration',
		'org usage',
		'fleet error rate',
		'package error rate',
		'org restore',
		'account delete',
		'hard delete',
		'delete account',
		'oauth grants',
		'grant bindings',
	],
	capabilities: [
		adminUserListCapability,
		adminUserGetCapability,
		adminHandleGetCapability,
		adminOauthConnectionHostsListCapability,
		adminWebhookRejectionReportCapability,
		adminWebhookVerificationScanCapability,
		adminUserCreateCapability,
		adminUserUpdateCapability,
		adminUserAccountDeleteCapability,
		adminUserVerifyCapability,
		adminEmailDestinationVerifyCapability,
		adminUserMeterParityCapability,
		adminRunLogSqlBillingCapability,
		adminWorkflowStoppedAttemptsCloseCapability,
		adminPackagePlacementFailuresCapability,
		adminPackageProvenanceCapability,
		adminPackageArtifactEvidenceCapability,
		adminPackageJobAttributionRepairCapability,
		adminUserMeterStorageReconcileCapability,
		adminMailboxMaintenanceCapability,
		adminAccountWriteLeaseListCapability,
		adminAccountWriteLeaseRepairCapability,
		adminPersonalOrgRepairCapability,
		adminAccountDeletionAbortCapability,
		adminUnverifiedAccountPurgeRunCapability,
		adminMemberlessTeamOrgsCleanupCapability,
		adminSoftDeletePurgeRunCapability,
		adminPlatformHostedMcpListCapability,
		adminPlatformHostedMcpSaveCapability,
		adminPlatformOauthAppSaveCapability,
		adminPlatformOauthAppListCapability,
		adminPlatformOauthAppDeleteCapability,
		adminPlatformProviderMarkSaveCapability,
		adminPlatformProviderMarkListCapability,
		adminPlatformProviderMarkDeleteCapability,
		adminPackageCodemodScanCapability,
		adminPackageCodemodDryRunCapability,
		adminPackageCodemodApplyCapability,
		adminPackageCodemodRevertCapability,
		adminCodemodStaleRunListCapability,
		adminCodemodStaleRunRecoverCapability,
		adminPackageCodemodKodyCommitReportCapability,
		adminPackageHistoryRepairCapability,
		adminPackageCodemodOwnerNoticeCapability,
		adminPublishedImportableArtifactBackfillCapability,
		adminPublishFinalizeResumeCapability,
		adminAdoptPackageFinalizationCapability,
		adminPreBindingArtifactRebuildCapability,
		adminCredentialAttributionLogReportCapability,
		adminAppDbStorageReportCapability,
		adminDrSealStatusCapability,
		adminListedPackageCredentialUseDetailCapability,
		adminPublishedSourceSnapshotBackfillCapability,
		adminCredentialNeedsBackfillCapability,
		adminPinnedConnectionMigrateCapability,
		adminCredentialNeedsBackfillIdentifyCapability,
		adminCredentialNeedsRolloutActivateCapability,
		adminCredentialNeedsRolloutDisableCapability,
		adminCredentialNeedsRolloutStatusCapability,
		adminPublishedCommitRefRepairCapability,
		adminProtectedMainMigrateCapability,
		adminCredentialInventoryScanCapability,
		adminLegacyCredentialUsageCapability,
		adminLegacyCredentialMigrationPreviewCapability,
		adminLegacyPlaceholderFleetAuditCapability,
		adminCredentialPathSegmentImpactCapability,
		adminCredentialAllowedPackagesWouldBlockReportCapability,
		adminCreatorAccessBackfillCapability,
		adminPackageAppCapabilityMigrationReportCapability,
		adminPackageCredentialSupplierReportCapability,
		adminPackageCredentialSupplierInventoryCapability,
		adminPackageCredentialSupplierClosureBackfillCapability,
		adminPackageScopedSecretReportCapability,
		adminPackageAppUnknownPublisherReportCapability,
		adminUnmappableCredentialLockReportCapability,
		adminCredentialBackfillCapability,
		adminCredentialMappingHistoryBackfillCapability,
		adminCredentialMappingHistoryRepairCapability,
		adminLegacyMigrationRollbackCleanupCapability,
		adminJobOwnerEnablementBackfillCapability,
		adminJobCallerContextPackageIdBackfillCapability,
		adminJobRunObservabilityResetCapability,
		adminMemoryPersonalizeCopyCapability,
		adminMemoryPersonalizePurgeCapability,
		adminAuditLogQueryCapability,
		adminUserUsageCapability,
		adminFleetErrorRateCapability,
		adminOrgUsageCapability,
		adminMonthlySafetyCapUtilizationCapability,
		adminMonthlySafetyCapHeavyOrgsCapability,
		adminMonthlySafetyCapCrossingsListCapability,
		adminMonthlySafetyCapCrossingsAcknowledgeCapability,
		adminUserOauthGrantsCapability,
		adminCreditWalletGetCapability,
		adminCreditGrantCapability,
		adminCreditEligibilitySetCapability,
		adminOrgLimitsGetCapability,
		adminOrgGetCapability,
		adminOrgSeatQuantityReportCapability,
		adminInsightsGetCapability,
		adminClientVersionReportCapability,
		adminRecapRollupReportCapability,
		adminOrgLimitOverridesSetCapability,
		adminOrgPlanSetCapability,
		adminFreePlanMigrationCapability,
		adminOrgCreditGrantCapability,
		adminOrgCreditEligibilitySetCapability,
		adminOrgCompedSeatsSetCapability,
		adminFeatureFlagListCapability,
		adminFeatureFlagSetCapability,
		adminStatusPushEnrollmentCapability,
		adminStatusIncidentCapability,
		adminIncidentAudienceResolveCapability,
		adminIncidentEmailSendCapability,
		adminFeatureFlagOverrideCapability,
		adminFeatureFlagOrgOverrideCapability,
		adminFeatureFlagRepoOverrideCapability,
		adminFeatureFlagRepoCheckCapability,
		adminFeatureFlagDeleteStaleCapability,
		adminRepoPushQueueCostCapability,
		adminAppStarterListCapability,
		adminAppStarterAddCapability,
		adminAppStarterUpdateCapability,
		adminAppStarterRemoveCapability,
		adminReservedUsernameListCapability,
		adminReservedUsernameAddCapability,
		adminReservedUsernameRemoveCapability,
		adminPackageWasmDenylistCapability,
		adminPackageWasmDenyCapability,
		adminPackageWasmAllowCapability,
		adminSystemEmailListCapability,
		adminSystemEmailGetCapability,
		adminSystemEmailClassifyCapability,
		adminSystemEmailDeleteCapability,
		adminSystemEmailSendCapability,
		adminMarketingRecipientListCapability,
		adminMarketingOptInSetCapability,
		adminMarketingEmailSendCapability,
		adminMarketingDeliveryEventListCapability,
		adminSystemEmailSendListCapability,
		adminSystemEmailSenderRuleListCapability,
		adminSystemEmailSenderRuleSetCapability,
		adminSystemEmailSenderRuleDeleteCapability,
		adminEmailSuppressionListCapability,
		adminEmailSuppressionClearCapability,
		adminPlatformFeedbackListCapability,
		adminPlatformFeedbackGetCapability,
		adminPlatformFeedbackUpdateCapability,
		adminDeadLetterQueueListCapability,
		adminDeadLetterQueuePeekCapability,
		adminDeadLetterQueueReplayCapability,
		adminDeadLetterQueueAckCapability,
		adminDeadLetterQueuePurgeCapability,
		adminWebhookDeliveryLedgerResetCapability,
		adminCommunityActivityListCapability,
		adminCommunityOrphanForksCleanupCapability,
		adminCommunityListingLicenseBackfillCapability,
		adminOrphanEntitySourcesCleanupCapability,
		adminOrphanPackageStorageCleanupCapability,
		adminOrgResourceTransferCapability,
		adminPackageTransferCapability,
		adminPackageTransferDryRunJobCapability,
		adminPackageCopyCapability,
		adminCredentialCopyCapability,
		adminCredentialTransferCapability,
		adminStaleCredentialMappingsCleanupCapability,
		adminOrgTransferApplyStatusCapability,
		adminOrgRestoreCapability,
		adminPackageAppCustomHostnameRemoveCapability,
		adminPreviewWorkerLogsQueryCapability,
		adminPlatformExecutionCountsCapability,
		adminPackageJobsPauseCapability,
	],
})
