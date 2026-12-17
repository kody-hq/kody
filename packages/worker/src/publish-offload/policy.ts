/**
 * 5C: a rejected upload reports the exact reason, the old version keeps
 * serving, and the message carries this hint. No silent cloud fallback.
 */
export const publishBuildRejectionHint =
	'The previously published version is still serving. Build again from a clean checkout of the pushed commit (`git status` shows no changes and HEAD matches the remote), then publish again.'

/**
 * 7B: offloaded builds lift the compute caps (CPU, memory, wall time) but
 * keep storage caps.
 */
export const publishOffloadLimits = {
	maxSourceBytes: 32 * 1024 * 1024,
	maxTargetBytes: 20 * 1024 * 1024,
	chunkBytes: 4 * 1024 * 1024,
	/** Build manifest + all target files, generous but bounded. */
	maxUploadBytes: 512 * 1024 * 1024,
	maxBlobsPerBuild: 4096,
	/** The sealed build document: file manifest plus every target's chunk list. */
	maxSealDocumentBytes: 8 * 1024 * 1024,
	/** Execution-context publish builds get more room than a normal run. */
	contextMemoryMb: 2048,
	contextTimeoutMs: 10 * 60 * 1000,
} as const

/**
 * Finalization holds verified modules and serialized artifacts at the same
 * time, with additional parser, linking, and source snapshot overhead in a
 * 128 MB isolate. This is a batching threshold, not a per-build size limit.
 */
export const uploadedBuildPersistBatchBytes = 6 * 1024 * 1024

/**
 * Deadline for the routed context run. `routeExecute` waits up to
 * `contextTimeoutMs` and then answers `pending`; this sits past that so the
 * `pending` answer (and its message) still wins when the context is slow.
 */
export const publishBuildContextRunDeadlineMs =
	publishOffloadLimits.contextTimeoutMs + 60 * 1000

/**
 * Deadline for writing every verified target (one KV value per target, then
 * the batched D1 rows); large packages have about 100 targets.
 */
export const publishBuildArtifactWriteDeadlineMs = 10 * 60 * 1000

/**
 * Deadline for resolving one target's Kody package dependencies (registry
 * reads and package source loads through the RepoSession).
 */
export const publishBuildDependencyResolveDeadlineMs = 2 * 60 * 1000

/** Deadline for loading one linked Kody package's published artifact. */
export const publishBuildLinkedArtifactDeadlineMs = 2 * 60 * 1000

/** Per-build upload ticket lifetime. */
export const publishBuildTicketTtlMs = 30 * 60 * 1000

/** T4: the context's clone token is read-only, one repo, about 5 minutes. */
export const publishBuildCloneTokenTtlSeconds = 300

/**
 * How long a build's chunks outlive its upload ticket before the sweep that
 * runs when a build starts drops them (and the row, unless committed).
 */
export const publishBuildRetentionMs = 24 * 60 * 60 * 1000

/** 11B: build origin is shown in package info and the publish result. */
export const showBuildOrigin = true

export type PublishBuildOrigin = 'cloud' | 'cli' | 'context' | 'provider'

export const publishLargePackagesDocsUrl =
	'https://kody.codes/docs/publish-large-packages'
