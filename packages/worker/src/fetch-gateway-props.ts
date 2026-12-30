import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { CredentialCallMapJson } from '#worker/credentials/credential-call-map.ts'
import type { ExecutedPackage } from '#worker/credentials/reported-caller.ts'
import type {
	PackageAppAuthorityScope,
	PackageAppVisitorGrantScope,
} from '#worker/package-runtime/package-app-authority.ts'
import type { PackageAppSelfFetch } from '#worker/package-runtime/package-app-self-fetch.ts'
import type { StorageContext } from '#worker/storage-context.ts'

export type FetchGatewayProps = {
	reportedCallerModules?: Readonly<Record<string, ExecutedPackage>>
	/**
	 * Run whose non-idempotent writes are counted (a workflow step attempt, or
	 * an execution-context run under one), so a failed step is not retried.
	 */
	workflowStepRunId?: string | null
	baseUrl: string
	userId: OwnerId | null
	/**
	 * Acting user's account email when the caller context carries one.
	 * Backs the entitlement plan lookup for the outbound fetch allowance;
	 * when absent, the gateway reverse-resolves the account from the
	 * stable userId so the caller's real plan still binds.
	 */
	email: string | null
	/** The run's request; sealed secret providers inherit it. */
	request: RequestContext | null
	storageContext: StorageContext | null
	/**
	 * Bundler/host provenance ids that may be named as secret authority
	 * (run package plus static/dynamic deps). Same set as
	 * `collectPackageStorageGrantIds`. Omitted outside bundled runs.
	 */
	grantedSecretAuthorityPackageIds?: ReadonlyArray<string>
	/**
	 * CapabilityProxy / CLI `--local`: the package id the client claims, after
	 * the proxy verified `package:execute`. It binds package-scoped buckets and
	 * package rules but never skips the actor's Use (`claimed` stamp). Hosted
	 * runs leave this unset; their `storageContext.packageId` and grant set are
	 * attested.
	 */
	claimedPackageId?: string | null
	/**
	 * Trusted per-package binding (GHSA-5fv3). The host mints one gateway
	 * binding per package in the run's grant set and sets this prop on it;
	 * only that package's module-bound `fetch` holds the binding. Package
	 * secret identity comes from this host-set prop, never from a request
	 * header or any value sandbox code can set, read, replace, or nest.
	 * Must name a package in `grantedSecretAuthorityPackageIds`.
	 */
	boundPackageId?: string | null
	/** Shared globals a package app's bound fetch reported as changed. */
	changedIntrinsics?: ReadonlyArray<string> | null
	/**
	 * The run (or CapabilityProxy credential) `credential()` client handles
	 * must be bound to. Without it, a client fetch is refused.
	 */
	credentialClientBinding?: string | null
	/**
	 * Host-validated picks, used only for the legacy compatibility period.
	 * Permanent: rows written before this field existed keep null; there is no backfill.
	 */
	legacyCredentialPicks?: CredentialCallMapJson | null
	/**
	 * Package-app runs only (ADR 0068 amendment 2026-10-24): placeholders
	 * resolve as the app's runs-as person, and `credential()` handles carry
	 * who they act as. `request` stays the visitor for usage attribution.
	 */
	packageAppAuthority?: {
		scope: PackageAppAuthorityScope
		grantScope: PackageAppVisitorGrantScope | null
	} | null
	/**
	 * An outside-org visitor's own request, from an executor-only visit
	 * ticket. Only resolves their executor credential handles; `request`
	 * stays null so nothing else acts as them.
	 */
	executorVisitorRequest?: RequestContext | null
	/**
	 * Per-run HMAC key for package-scoped `packageSecrets.get` placeholders
	 * (GHSA-5fv3). Omitted outside bundled sandbox runs.
	 */
	packageSecretRefKey?: string | null
	/**
	 * One id per execution: its gateway calls reuse feature-flag reads (see
	 * `runInFeatureFlagExecution`), and the next execution reads again.
	 */
	executionId?: string | null
	/**
	 * Package-app runs only: audience used to verify a per-request visit
	 * ticket. Omitted outside package-app serving.
	 */
	visitAudience?: {
		host: string
		packageId: string
		kodyId: string
		sourceId: string
		publishedCommit: string | null
	} | null
	/**
	 * Package-app runs only: the app's own `<assetBasePath>/…` reads go to
	 * this script's package-app HTTP handler in process instead of leaving
	 * through the outbound path. See `package-app-self-fetch.ts`.
	 */
	packageAppSelfFetch?: PackageAppSelfFetch | null
}
