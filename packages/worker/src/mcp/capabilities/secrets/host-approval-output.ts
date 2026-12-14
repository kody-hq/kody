import { z } from 'zod'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	buildSecretHostBulkApprovalUrl,
	classifyBulkApprovalHosts,
	maxBulkHostApprovalHosts,
} from '#worker/secrets/host-approval.ts'
import {
	normalizeBulkPackageSecretApprovalNames,
	secretPageOrgSlugFromCaller,
} from '#worker/secrets/package-approval-url.ts'
import type { SecretMetadata } from '#worker/secrets/types.ts'
import type { StorageContext } from '#worker/storage-context.ts'

export const requestedHostsSchema = z
	.array(z.string().trim().min(1))
	.min(1)
	.max(maxBulkHostApprovalHosts)
	.refine((hosts) => {
		const { valid, rejected } = classifyBulkApprovalHosts(hosts)
		return valid.length > 0 && rejected.length === 0
	}, 'Supply valid hostnames for the approval link.')
	.optional()
	.describe(
		'Hosts to include in the owner review link. This does not grant access or change allowed_hosts.',
	)

export const hostApprovalOutputFields = {
	host_approval_url: z
		.string()
		.optional()
		.describe(
			'Kody-built link to review host approval for this secret in its owning org and storage scope. Give it to the user and wait for approval.',
		),
	host_approval_hint: z
		.string()
		.optional()
		.describe(
			'Why Kody could not build a host-approval link and what the agent can do next.',
		),
}

export function secretHostApprovalOutput(input: {
	secret: SecretMetadata
	caller: CapabilityContext['callerContext']
	storageContext: StorageContext
	requestedHosts: Array<string> | undefined
}) {
	const { secret, caller } = input
	if (secret.kind === 'url') {
		return {
			host_approval_hint:
				'URL credentials can only send requests to their stored URL. To use another destination, save a separate URL credential.',
		}
	}
	const { valid: hosts } = classifyBulkApprovalHosts(
		input.requestedHosts ?? secret.allowedHosts,
	)
	if (hosts.length === 0) {
		return {
			host_approval_hint:
				'Pass requested_hosts with the destination hostnames to get a host-approval URL.',
		}
	}
	const orgSlug = secretPageOrgSlugFromCaller(caller)
	if (!orgSlug) {
		return {
			host_approval_hint:
				'Run in the owning organization to get a host-approval URL.',
		}
	}
	if (normalizeBulkPackageSecretApprovalNames([secret.name]).length === 0) {
		return {
			host_approval_hint:
				'Open this secret in the website to review its allowed hosts.',
		}
	}
	return {
		host_approval_url: buildSecretHostBulkApprovalUrl({
			baseUrl: caller.baseUrl,
			orgSlug,
			names: [secret.name],
			hosts,
			scope: secret.scope,
			storageContext: {
				...input.storageContext,
				packageId: secret.packageId,
			},
		}),
	}
}
