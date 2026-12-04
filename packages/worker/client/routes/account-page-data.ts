import type {
	AccountConnectionsLoaderData,
	AccountProfileLoaderData,
} from '#universal/loader-data.ts'

export type AccountPagePayloads = {
	accountProfile: AccountProfileLoaderData
	accountConnections: AccountConnectionsLoaderData | null
}
