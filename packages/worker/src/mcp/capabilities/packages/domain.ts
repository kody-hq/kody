import {
	buildProviderBindCapability,
	buildProviderUnbindCapability,
	buildProviderListCapability,
} from './build-provider.ts'
import { defineDomain } from '#mcp/capabilities/define-domain.ts'
import { capabilityDomainNames } from '../domain-metadata.ts'
import { approvalBundleCreateCapability } from './approval-bundle-create.ts'
import { approvalPendingListCapability } from './approval-pending-list.ts'
import { deletePackageCapability } from './delete-package.ts'
import { enablementDisableCapability } from './enablement-disable.ts'
import { enablementEnableCapability } from './enablement-enable.ts'
import { enablementListCapability } from './enablement-list.ts'
import { getGitRemoteCapability } from './get-git-remote.ts'
import { getPackageCapability } from './get-package.ts'
import { listPackagesCapability } from './list-packages.ts'
import { listPackageSubscriptionsCapability } from './list-package-subscriptions.ts'
import { appFetchCapability } from './app-fetch.ts'
import { packageAppGuideCapability } from './package-app-guide.ts'
import { appListCapability } from './app-list.ts'
import { appOpenLinkCapability } from './app-open-link.ts'
import {
	packageCheckCapability,
	packageCheckUploadCreateCapability,
} from './package-check.ts'
import { packageRunResultCapability } from './package-run-result.ts'
import { packageForkCapability } from './package-fork.ts'
import { packageSubscriptionDispatchCapability } from './package-subscription-dispatch.ts'
import { packageUpdateCapability } from './package-update.ts'
import { packagePreviewStorageInspectCapability } from './preview-storage-inspect.ts'
import { packagePreviewFetchCapability } from './preview-fetch.ts'
import { packagePreviewDispatchCapability } from './preview-dispatch.ts'
import { packagePreviewLogsCapability } from './preview-logs.ts'
import { packagePreviewShareCapability } from './preview-share.ts'
import { packagePreviewPromoteCapability } from './preview-promote.ts'
import { publishBuildCreateCapability } from './publish-build-create.ts'
import { publishExternalPushCapability } from './publish-external-push.ts'
import { savePackageCapability } from './save-package.ts'
import { packageSecurityAuditRecordCapability } from './security-audit-record.ts'
import {
	packageBranchListCapability,
	packageMergeRequestCloseCapability,
	packageMergeRequestGetCapability,
	packageMergeRequestListCapability,
	packageMergeRequestMergeCapability,
	packageMergeRequestOpenCapability,
	packageMergeRequestRejectCapability,
	packageMergeRequestUpdateCapability,
} from './package-merge-requests.ts'

export const packagesDomain = defineDomain({
	name: capabilityDomainNames.packages,
	description:
		'Repo-backed saved packages with config, storage, apps, jobs, and subscriptions.',
	keywords: [
		'package',
		'repo',
		'package.json',
		'exports',
		'jobs',
		'app',
		'subscriptions',
		'event handlers',
		'invite',
		'test',
		'smoke',
		'simulate',
		'probe',
		'synthetic',
		'enablement',
		'enable',
		'approval',
		'approve',
	],
	capabilities: [
		savePackageCapability,
		getPackageCapability,
		getGitRemoteCapability,
		packageForkCapability,
		listPackagesCapability,
		listPackageSubscriptionsCapability,
		appFetchCapability,
		appListCapability,
		packageAppGuideCapability,
		appOpenLinkCapability,
		packageSubscriptionDispatchCapability,
		packageUpdateCapability,
		packagePreviewStorageInspectCapability,
		packagePreviewFetchCapability,
		packagePreviewDispatchCapability,
		packagePreviewLogsCapability,
		packagePreviewShareCapability,
		packagePreviewPromoteCapability,
		publishExternalPushCapability,
		buildProviderBindCapability,
		buildProviderUnbindCapability,
		buildProviderListCapability,
		publishBuildCreateCapability,
		packageCheckCapability,
		packageCheckUploadCreateCapability,
		packageRunResultCapability,
		deletePackageCapability,
		packageSecurityAuditRecordCapability,
		packageBranchListCapability,
		packageMergeRequestOpenCapability,
		packageMergeRequestListCapability,
		packageMergeRequestGetCapability,
		packageMergeRequestUpdateCapability,
		packageMergeRequestMergeCapability,
		packageMergeRequestRejectCapability,
		packageMergeRequestCloseCapability,
		enablementListCapability,
		enablementEnableCapability,
		enablementDisableCapability,
		approvalPendingListCapability,
		approvalBundleCreateCapability,
	],
})
