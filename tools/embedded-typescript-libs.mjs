import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'

// Embed the exact declarations pinned by worker-bundler in both the offline
// publish builder and the deferred cloud checker. No registry fetch at runtime.
const typescriptLibsPackage = 'publish-builder-typescript-libs'
const typescriptLibMapPattern =
	/async function createDefaultTypeScriptLibMap\(\) \{\n[\s\S]*?version: "([^"]+)",[\s\S]*?\n\treturn result;\n\}/

export function embeddedTypescriptLibMapSource(bundlerSource, compressed) {
	const match = typescriptLibMapPattern.exec(bundlerSource)
	if (!match) {
		throw new Error(
			'@cloudflare/worker-bundler no longer defines createDefaultTypeScriptLibMap the way tools/embedded-typescript-libs.mjs expects. Update the build to keep both checkers offline.',
		)
	}
	const require = createRequire(import.meta.url)
	const libsPackageJson = require.resolve(
		`${typescriptLibsPackage}/package.json`,
	)
	const { version } = JSON.parse(readFileSync(libsPackageJson, 'utf8'))
	if (version !== match[1]) {
		throw new Error(
			`@cloudflare/worker-bundler typechecks with TypeScript ${match[1]} lib files, but ${typescriptLibsPackage} is ${version}. Set the root devDependency ${typescriptLibsPackage} to npm:typescript@${match[1]}.`,
		)
	}
	const libDir = path.join(path.dirname(libsPackageJson), 'lib')
	const files = Object.fromEntries(
		readdirSync(libDir)
			.filter((name) => name.startsWith('lib.') && name.endsWith('.d.ts'))
			.sort()
			.map((name) => [name, readFileSync(path.join(libDir, name), 'utf8')]),
	)

	const json = JSON.stringify(files)
	if (!compressed)
		return bundlerSource.replace(
			typescriptLibMapPattern,
			() =>
				`async function createDefaultTypeScriptLibMap() {\n\treturn new Map(Object.entries(${json}));\n}`,
		)
	// Only the completed, read-only declarations survive a request. A pending
	// decompression stream belongs to the request that created it in workerd.
	const encoded = gzipSync(json, { level: 9 }).toString('base64')
	return bundlerSource.replace(
		typescriptLibMapPattern,
		() => `
	let embeddedLibs;
	async function createDefaultTypeScriptLibMap() {
		if(embeddedLibs)return embeddedLibs;
		const binary = atob("${encoded}");
		const bytes = new Uint8Array(binary.length);
		for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
		const stream = new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"));
		const files = await new Response(stream).json();
		return embeddedLibs = new Map(Object.entries(files));
	}`,
	)
}

export function embeddedTypescriptLibsPlugin({ compressed }) {
	return {
		name: 'embedded-typescript-libs',
		setup(pluginBuild) {
			pluginBuild.onLoad(
				{
					filter: /@cloudflare[\\/]worker-bundler[\\/]dist[\\/]typescript\.js$/,
				},
				(args) => ({
					contents: embeddedTypescriptLibMapSource(
						readFileSync(args.path, 'utf8'),
						compressed,
					),
					loader: 'js',
				}),
			)
		},
	}
}
