export function identityIconLeafName(name: string) {
	const trimmed = name.trim()
	if (!trimmed) return 'repo'
	if (trimmed.startsWith('@')) {
		const slash = trimmed.lastIndexOf('/')
		if (slash >= 0) {
			const leaf = trimmed.slice(slash + 1).trim()
			if (leaf) return leaf
		}
	}
	return trimmed
}

export function workspaceWorkName(name: string) {
	const leaf = identityIconLeafName(name)
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(leaf)) return leaf
	return leaf.charAt(0).toUpperCase() + leaf.slice(1).replaceAll('-', ' ')
}

export function identityIconMonogramLetter(name: string) {
	const leaf = identityIconLeafName(name)
	for (const character of leaf) {
		if (/\p{L}|\p{N}/u.test(character)) return character.toUpperCase()
	}
	return '?'
}
