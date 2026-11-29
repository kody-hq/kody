export function capabilityAllowanceExample(names: ReadonlyArray<string>) {
	return `"kody": { "app": { "capabilities": [${names.map((name) => JSON.stringify(name)).join(', ')}] } }`
}
