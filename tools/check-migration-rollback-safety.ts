const migrationApproval =
	/^\s*--\s*rollback-safety:\s*(?:expand|contract)\s+\S.*$/m
const destructiveSchema =
	/\b(?:DROP\s+TABLE\b|ALTER\s+TABLE\s+(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[\w.]+)\s+(?:DROP|RENAME)\b)/i
const permissionWrite =
	/\b(?:UPDATE\s+(?:OR\s+\w+\s+)?(?:grant_permissions|api_tokens|cli_credential_bootstrap_codes|enablements|invites|package_app_authority)\b|DELETE\s+FROM\s+grant_permissions\b)/i
const permissionAtom = /'\s*[a-z_]+:[a-z_]+\s*'/i

export function migrationRollbackSafetyError(filename: string, source: string) {
	if (migrationApproval.test(source)) return null
	const sql = source.replace(/--[^\r\n]*|\/\*[\s\S]*?\*\//g, ' ')
	if (
		!destructiveSchema.test(sql) &&
		!(permissionWrite.test(sql) && permissionAtom.test(sql))
	)
		return null
	return `Migration "${filename}" may break Worker rollback (DROP/RENAME or permission-atom rewrite). Split it into expand and contract releases, or document the verified compatibility window with "-- rollback-safety: expand <why safe>" or "-- rollback-safety: contract <why prior versions need no rollback>".`
}
