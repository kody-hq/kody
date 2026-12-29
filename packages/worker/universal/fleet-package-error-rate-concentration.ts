const fleetPackageErrorRateConcentrationKinds = [
	'one_account',
	'few_accounts',
	'fleet',
] as const

export type FleetPackageErrorRateConcentrationKind =
	(typeof fleetPackageErrorRateConcentrationKinds)[number]

/** Share of recent-window errors that counts as concentrated. */
const fleetPackageErrorRateConcentrationShare = 0.8

/** How many leading accounts can still count as "a few" rather than fleet-wide. */
export const fleetPackageErrorRateFewAccountLimit = 3

export const fleetPackageErrorRateMaxNamedOwners = 3
export const fleetPackageErrorRateMaxNamedPackages = 5

type FleetPackageErrorRateConcentrationPackage = {
	kody_id: string
}

type FleetPackageErrorRateConcentrationOwner = {
	username: string
	error_share: number
	packages: Array<FleetPackageErrorRateConcentrationPackage>
}

/**
 * Operator-facing concentration of a fleet error-rate elevation.
 * Names usernames and package name leaves only — no emails, user ids, or
 * package UUIDs.
 */
export type FleetPackageErrorRateConcentration = {
	kind: FleetPackageErrorRateConcentrationKind
	recent_errors: number
	owner_count: number
	package_count: number
	top_owner_share: number
	owners: Array<FleetPackageErrorRateConcentrationOwner>
}

export function isFleetPackageErrorRateConcentrationKind(
	value: string,
): value is FleetPackageErrorRateConcentrationKind {
	return (
		fleetPackageErrorRateConcentrationKinds as ReadonlyArray<string>
	).includes(value)
}

export function classifyFleetPackageErrorRateConcentrationKind(input: {
	topOwnerShare: number
	topFewShare: number
}): FleetPackageErrorRateConcentrationKind {
	if (input.topOwnerShare >= fleetPackageErrorRateConcentrationShare) {
		return 'one_account'
	}
	if (input.topFewShare >= fleetPackageErrorRateConcentrationShare) {
		return 'few_accounts'
	}
	return 'fleet'
}
