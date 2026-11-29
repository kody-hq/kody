import * as Effect from 'effect/Effect'
import {
	claimSystemInboundDeliveryStorage as claimInboundDeliveryStorage,
	claimSystemInboundDeliveryWindow as claimInboundDeliveryWindow,
	markSystemInboundDeliveryReceived as markInboundDeliveryReceived,
	markSystemInboundDeliveryRejected as markInboundDeliveryRejected,
	pruneSystemExpiredInboundDedupePointers as pruneExpiredInboundDedupePointers,
	reconcileSystemStaleInboundDeliveries as reconcileStaleInboundDeliveries,
	releaseSystemInboundDeliveryStorage as releaseInboundDeliveryStorage,
} from './system-inbound-delivery-store.ts'
import type { InboundDelivery } from './inbound-delivery.ts'
import { systemEmailOwnerId } from './email-owner.ts'

function assertSystemInboundDelivery(delivery: InboundDelivery) {
	return delivery.userId === systemEmailOwnerId
		? Effect.void
		: Effect.fail(
				new Error(
					'Dedicated D1 inbound delivery mutations are restricted to system:email.',
				),
			)
}

export const claimSystemInboundDeliveryWindow = Effect.fn(
	'system-inbound-delivery-authority.claimSystemInboundDeliveryWindow',
)(function* (input: Parameters<typeof claimInboundDeliveryWindow>[0]) {
	yield* assertSystemInboundDelivery(input.delivery)
	return yield* claimInboundDeliveryWindow(input)
})

export const claimSystemInboundDeliveryStorage = Effect.fn(
	'system-inbound-delivery-authority.claimSystemInboundDeliveryStorage',
)(function* (input: Parameters<typeof claimInboundDeliveryStorage>[0]) {
	yield* assertSystemInboundDelivery(input.delivery)
	return yield* claimInboundDeliveryStorage(input)
})

export const releaseSystemInboundDeliveryStorage = Effect.fn(
	'system-inbound-delivery-authority.releaseSystemInboundDeliveryStorage',
)(function* (input: Parameters<typeof releaseInboundDeliveryStorage>[0]) {
	yield* assertSystemInboundDelivery(input.delivery)
	return yield* releaseInboundDeliveryStorage(input)
})

export const markSystemInboundDeliveryRejected = Effect.fn(
	'system-inbound-delivery-authority.markSystemInboundDeliveryRejected',
)(function* (input: Parameters<typeof markInboundDeliveryRejected>[0]) {
	yield* assertSystemInboundDelivery(input.delivery)
	return yield* markInboundDeliveryRejected(input)
})

export const markSystemInboundDeliveryReceived = Effect.fn(
	'system-inbound-delivery-authority.markSystemInboundDeliveryReceived',
)(function* (input: Parameters<typeof markInboundDeliveryReceived>[0]) {
	yield* assertSystemInboundDelivery(input.delivery)
	return yield* markInboundDeliveryReceived(input)
})

export const pruneSystemExpiredInboundDedupePointers = Effect.fn(
	'system-inbound-delivery-authority.pruneSystemExpiredInboundDedupePointers',
)(function* (input: Parameters<typeof pruneExpiredInboundDedupePointers>[0]) {
	return yield* pruneExpiredInboundDedupePointers(input)
})

export const reconcileSystemStaleInboundDeliveries = Effect.fn(
	'system-inbound-delivery-authority.reconcileSystemStaleInboundDeliveries',
)(function* (input: Parameters<typeof reconcileStaleInboundDeliveries>[0]) {
	return yield* reconcileStaleInboundDeliveries(input)
})
