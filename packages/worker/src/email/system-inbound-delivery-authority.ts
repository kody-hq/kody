import {
	pruneSystemExpiredInboundDedupePointers as pruneExpiredInboundDedupePointers,
	reconcileSystemStaleInboundDeliveries as reconcileStaleInboundDeliveries,
} from './system-inbound-delivery-store.ts'

export async function pruneSystemExpiredInboundDedupePointers(
	input: Parameters<typeof pruneExpiredInboundDedupePointers>[0],
) {
	return await pruneExpiredInboundDedupePointers(input)
}

export async function reconcileSystemStaleInboundDeliveries(
	input: Parameters<typeof reconcileStaleInboundDeliveries>[0],
) {
	return await reconcileStaleInboundDeliveries(input)
}
