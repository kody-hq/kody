import { join } from 'node:path'
import { disposableE2ePersistPath } from './check-stale-local-migrations.ts'

export function e2ePersistPath(env = process.env) {
	return env.KODY_E2E_SLOT_DIR
		? join(env.KODY_E2E_SLOT_DIR, disposableE2ePersistPath)
		: disposableE2ePersistPath
}
