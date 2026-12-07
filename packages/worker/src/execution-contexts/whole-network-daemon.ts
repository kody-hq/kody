import { isOlderCliVersion } from '#universal/execution-contexts.ts'

export const wholeNetworkAskCliVersion = '3.44.0'

export function asksBeforeWholeNetwork(row: {
	client_name: string | null
	client_version: string | null
}) {
	return (
		(row.client_name === 'kody-cli' || row.client_name === '@kodycodes/cli') &&
		row.client_version !== null &&
		/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(row.client_version) &&
		!isOlderCliVersion(row.client_version, wholeNetworkAskCliVersion)
	)
}

export const wholeNetworkDaemonUpgradeMessage = `Whole LAN requires Kody CLI ${wholeNetworkAskCliVersion} or newer. The operator can run \`kody update\` on the machine and let it reconnect.`
