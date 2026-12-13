export function reviewFilename(path: string) {
	return Array.from(path, (character) => {
		const code = character.codePointAt(0)!
		if (character === '\\') return '\\\\'
		if (code >= 0x21 && code <= 0x7e) return character
		return code <= 0xffff
			? `\\u${code.toString(16).padStart(4, '0')}`
			: `\\u{${code.toString(16)}}`
	}).join('')
}
