export const inboundStorageLeaseMs = 5 * 60 * 1000
export const inboundReconciliationRetryMs = 15 * 60 * 1000
export const inboundOrphanVerificationMs = 60 * 60 * 1000
export const inboundEffectLeaseMs = 5 * 60 * 1000
export const inboundEffectRetryMs = 15 * 60 * 1000
/**
 * First-retry delay for pre-execution platform failures on system inbound
 * email subscriptions. Matches `mailboxPreExecutionFastEffectRetryMs`.
 */
export const inboundPreExecutionFastEffectRetryMs = 25 * 1000
