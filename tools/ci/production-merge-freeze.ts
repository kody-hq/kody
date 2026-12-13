import { spawnSync } from 'node:child_process'
import { isExecutedDirectly } from '../node-runtime.ts'

const freezeRef = 'refs/heads/deploy-state/merge-freeze'
const storageRunnerTransferRef =
	'refs/heads/deploy-state/storage-runner-transfer'

function productionStateRefExists(refName: string) {
	const remote = spawnSync(
		'git',
		['ls-remote', '--exit-code', 'origin', refName],
		{
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'inherit'],
		},
	)
	if (remote.status === 2) return false
	const [oid, ref] = remote.stdout?.trim().split('\t') ?? []
	if (
		remote.status !== 0 ||
		!/^[0-9a-f]{40}$/.test(oid ?? '') ||
		ref !== refName
	) {
		if (remote.stdout) process.stdout.write(remote.stdout)
		throw new Error(`Could not read production state ref ${refName}.`)
	}
	return true
}

export function freezeProductionMerges() {
	if (productionStateRefExists(freezeRef)) return
	const result = spawnSync('git', ['push', 'origin', `HEAD:${freezeRef}`], {
		stdio: 'inherit',
	})
	if (result.status !== 0)
		throw new Error('Could not set the repository merge freeze flag.')
	console.log('Set the repository merge freeze flag.')
}

export function assertNoStorageRunnerTransfer() {
	if (productionStateRefExists(storageRunnerTransferRef))
		throw new Error(
			'Production topology changes are locked for a StorageRunner transfer.',
		)
}

if (isExecutedDirectly(import.meta.url)) {
	const operation = process.argv[2]
	if (operation === 'check') {
		if (productionStateRefExists(freezeRef))
			throw new Error(
				'Production merges are frozen. See docs/contributing/rollback.md#production-freeze.',
			)
	} else if (operation === 'check-storage-runner-transfer') {
		assertNoStorageRunnerTransfer()
	} else if (
		operation === 'set' &&
		process.env.GITHUB_ACTIONS === 'true' &&
		process.env.GITHUB_REF === 'refs/heads/main'
	)
		freezeProductionMerges()
	else
		throw new Error(
			'Expected check, check-storage-runner-transfer, or set from main-branch CI.',
		)
}
