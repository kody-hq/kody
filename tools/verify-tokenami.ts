import { readFileSync } from 'node:fs'

// The CLI and Vite plugin can report success and return an error overlay
// instead of CSS. Check the sheet that will actually be served, including
// the theme references shared with the script-free host documents.
export function verifyTokenami(css: string, marketing = false) {
	const failure = css.match(/Error generating stylesheet:[^'"]+/)?.[0]
	if (failure) throw new Error(failure)
	// In the pinned release, extracted classes begin with .t- or .tx-.
	// Utility classes (.t...) in a second sheet can change cascade order
	// depending on which route the user visited first.
	if (marketing && /(?:^|[{,}])\s*\.t[a-z0-9]+(?=[\s:{,])/m.test(css)) {
		throw new Error('Keep css() utilities in the shared Tokenami stylesheet.')
	}
	for (const rule of marketing
		? [/@layer tk\s*\{/, /---business-green:/, /@layer tkc\s*\{/]
		: [
				/@layer tk\s*\{/,
				/--color_primary:\s*var\(--color-primary\)/,
				/--space_sm:\s*var\(--spacing-sm\)/,
				/@keyframes inline-spinner-spin\b/,
			]) {
		if (!rule.test(css)) {
			throw new Error(`Incomplete Tokenami stylesheet. Missing ${rule.source}`)
		}
	}
}

if (import.meta.main) {
	verifyTokenami(
		readFileSync('packages/worker/.generated/tokenami.css', 'utf8'),
	)
	verifyTokenami(
		readFileSync('packages/worker/.generated/tokenami-marketing.css', 'utf8'),
		true,
	)
}
