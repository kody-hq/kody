const { readFileSync, writeFileSync, mkdirSync, rmSync } = require('node:fs')
const { dirname } = require('node:path')
const os = require('node:os')

// Facts only: Electron reports Rosetta (macOS) and Windows on Arm emulation
// through runningUnderARM64Translation; Node reports the host machine on
// Linux. Anything else is treated as a matching install.
function architectureMismatch({
	platform = process.platform,
	arch = process.arch,
	translated = false,
	machine = os.machine(),
} = {}) {
	if (arch === 'arm64') return null
	const hostIsArm64 =
		translated === true ||
		(platform === 'linux' && ['aarch64', 'arm64'].includes(machine))
	if (!hostIsArm64) return null
	return {
		arch,
		native: 'arm64',
		platform,
		// Only the macOS zip updater can replace the bundle with another
		// architecture. MSIX and Linux packages are tied to the one they shipped.
		selfUpdate: platform === 'darwin',
	}
}

const downloadPlatforms = { darwin: 'mac', win32: 'win', linux: 'linux' }

function nativeDownloadUrl(appOrigin, mismatch) {
	const url = new URL('/download', appOrigin)
	url.searchParams.set('platform', downloadPlatforms[mismatch.platform])
	url.searchParams.set('arch', mismatch.native)
	return url.href
}

// One swap attempt per installed version: a failed or interrupted swap is
// remembered so later launches show the banner instead of retrying.
function createSwapRecord(path) {
	return {
		read() {
			try {
				const saved = JSON.parse(readFileSync(path, 'utf8'))
				return typeof saved?.version === 'string' &&
					['installing', 'failed'].includes(saved.state)
					? saved
					: null
			} catch {
				return null
			}
		},
		write(record) {
			try {
				mkdirSync(dirname(path), { recursive: true })
				writeFileSync(path, JSON.stringify(record))
			} catch (error) {
				console.warn('Kody could not save the architecture swap record.', error)
			}
		},
		clear() {
			try {
				rmSync(path, { force: true })
			} catch (error) {
				console.warn(
					'Kody could not clear the architecture swap record.',
					error,
				)
			}
		},
	}
}

function swapAlreadyTried(record, version) {
	return record?.version === version
}

module.exports = {
	architectureMismatch,
	createSwapRecord,
	nativeDownloadUrl,
	swapAlreadyTried,
}
