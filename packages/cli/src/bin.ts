#!/usr/bin/env node
import { resolveCommand, runCli } from './cli.js'

const code = await runCli()
// After an interrupt a stalled pipe may never drain. Let library callers
// keep control of their process, but let a CLI tail stop on the first Ctrl-C.
if (
	code === 130 &&
	process.stdout.writableLength > 0 &&
	resolveCommand(process.argv.slice(2)).command === 'chat'
)
	process.exit(code)
process.exitCode = code
