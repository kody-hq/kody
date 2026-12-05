const levels = [
	{ action: 'use', label: 'Use' },
	{ action: 'view', label: 'See metadata' },
	{ action: 'write', label: 'Update' },
	{ action: 'read', label: 'Reveal' },
	{ action: 'manage_access', label: 'Modify permissions' },
] as const

export function credentialPermissionLevels(family: 'secret' | 'integration') {
	return levels
		.map(({ action, label }) => ({
			permission:
				action === 'read'
					? family === 'secret'
						? ('secret:read' as const)
						: null
					: (`${family}:${action}` as const),
			label,
		}))
		.flatMap(({ permission, label }) =>
			permission === null ? [] : [{ permission, label }],
		)
}

export function credentialPermissionLabel(permission: string) {
	const [family, action] = permission.split(':')
	if (family !== 'secret' && family !== 'integration') return null
	return levels.find((level) => level.action === action)?.label ?? null
}
