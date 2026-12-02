/**
 * A write lease lapses this long after its last renewal, so a writer whose
 * isolate was killed stops blocking account and org deletion on its own.
 */
export const writeLeaseTtlMs = 2 * 60 * 1000
/** How often a running writer renews its lease; well inside the TTL. */
export const accountWriteLeaseHeartbeatMs = 30 * 1000
/**
 * An ended run's shared lease lapses this long after the run ends. Two
 * heartbeats, so a hop still writing renews it before it lapses.
 */
export const endedRunWriteLeaseGraceMs = 2 * accountWriteLeaseHeartbeatMs

/** Holder an ended run's lease carries, so renewals keep only the grace. */
export const endedRunWriteLeaseHolder = 'execution-context run, ended'
/** A blocking lease older than this is reported to operators as stuck. */
export const staleBlockingAccountWriteLeaseMs = 5 * 60 * 1000
