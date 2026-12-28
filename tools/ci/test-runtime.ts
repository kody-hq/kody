import { readFileSync } from 'node:fs'
import { release } from 'node:os'
import { isExecutedDirectly } from '../node-runtime.ts'

// Nx runs this on both sides of a restore. A Linux provider must use the
// same OS image, architecture and Node installation as the GitHub job.
function distro() {
	if (process.platform === 'linux') {
		try {
			return readFileSync('/etc/os-release', 'utf8')
				.split('\n')
				.filter((line) => /^(ID|VERSION_ID)=/.test(line))
				.sort()
		} catch {
			// Minimal images without os-release still have a libc and kernel.
			return [release()]
		}
	}
	return [release()]
}

export function testRuntime() {
	return JSON.stringify([
		process.platform,
		process.arch,
		distro(),
		process.versions.node,
	])
}

if (isExecutedDirectly(import.meta.url)) console.log(testRuntime())
