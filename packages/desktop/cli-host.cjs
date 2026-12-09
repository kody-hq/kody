const { pathToFileURL } = require('node:url')

const { bindOwnerLifetime } = require('./owner-lifetime.cjs')
bindOwnerLifetime()

async function main() {
	const { runCli, requestDesktopGrant } = await import(
		pathToFileURL(require.resolve('@kodycodes/cli')).href
	)
	if (process.connected && process.argv[2] === 'desktop-grant') {
		const [, , , origin, challenge] = process.argv
		try {
			const code = await requestDesktopGrant({ origin, challenge })
			process.send({ code }, (error) => process.exit(error ? 1 : 0))
		} catch {
			process.exit(1)
		}
		return
	}
	const code = await runCli(process.argv.slice(2))
	process.exit(code)
}
main().catch((error) => {
	process.stderr.write(`${error.message}\n`)
	process.exit(1)
})
