type Dependency = {
	orgId: string
	automationId: string
	actorUserId: string
	role: 'owner' | 'admin' | 'member' | 'billing'
	credentialId: string
	ownership: 'organization' | 'member'
	cadenceMs: number | null
}

type CredentialUseEvidence = {
	orgId: string
	automationId: string | null
	actorUserId: string | null
	credentialId: string | null
	action: string
	result: string
	occurredAtMs: number
}

type CutoverInput = {
	dependency: Dependency
	inventoryVerified: boolean
	window: { startMs: number; endMs: number }
	evidence: ReadonlyArray<CredentialUseEvidence>
}

function hasAttributableSuccessfulUse({
	dependency,
	window,
	evidence,
}: CutoverInput) {
	return evidence.some(
		(event) =>
			event.action === 'credential.resolve' &&
			event.result === 'success' &&
			event.orgId === dependency.orgId &&
			event.automationId === dependency.automationId &&
			event.actorUserId === dependency.actorUserId &&
			event.credentialId === dependency.credentialId &&
			event.occurredAtMs >= window.startMs &&
			event.occurredAtMs <= window.endMs,
	)
}

export function classifyCredentialCutoverDependency(
	input: CutoverInput,
	isObserved: (input: CutoverInput) => boolean = hasAttributableSuccessfulUse,
) {
	const { inventoryVerified, dependency, window } = input
	const durationMs = window.endMs - window.startMs
	if (!inventoryVerified || !(durationMs > 0) || !Number.isFinite(durationMs))
		return 'inventory_unverified'
	if (dependency.ownership === 'member') return 'member_dependency'
	if (dependency.role !== 'owner' && dependency.role !== 'admin')
		return 'configured_unobserved'
	if (
		dependency.cadenceMs !== null &&
		!(dependency.cadenceMs > 0 && dependency.cadenceMs <= durationMs)
	)
		return 'configured_unobserved'
	return isObserved(input) ? 'observed' : 'configured_unobserved'
}
