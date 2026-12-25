import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { formatSourceWithRepoOxfmt } from './check-file-size-ratchet.ts'
import { defaultProductionEntryPath } from './check-origin-production-exports.ts'
import { parseJsonc } from './ci/resource-utils.ts'
import { isExecutedDirectly } from './node-runtime.ts'

const repoRoot = path.resolve(import.meta.dirname, '..')
const configs = [
	'worker',
	'platform-worker',
	'runtime-worker',
	'jobs-worker',
].map((worker) => `packages/${worker}/wrangler.jsonc`)
const manifestRelativePath = 'tools/cross-script-rpc-manifest.json'
const manifestPath = path.join(repoRoot, manifestRelativePath)

type Bindings = {
	main?: string
	name?: string
	services?: Array<{ binding: string; service: string; entrypoint?: string }>
	durable_objects?: {
		bindings: Array<{ name: string; class_name: string; script_name?: string }>
	}
}

type Config = Bindings & {
	main: string
	name: string
	env?: Record<string, Bindings>
}

type RpcKind = 'durable-object' | 'service'

function matchesScriptName(
	config: Config,
	environment: string,
	targetScript: string,
) {
	if (config.name === targetScript) return true
	if (environment === 'default') return false
	const envConfig = config.env?.[environment]
	if (!envConfig) return false
	return (envConfig.name ?? `${config.name}-${environment}`) === targetScript
}

export function findCrossScriptBindings() {
	const scripts = configs.map((configPath) => ({
		configPath,
		origin: configPath === configs[0],
		config: parseJsonc<Config>(
			readFileSync(path.join(repoRoot, configPath), 'utf8'),
		),
	}))

	return scripts.flatMap(({ config }) =>
		[['default', config] as const, ...Object.entries(config.env ?? {})].flatMap(
			([environment, settings]) => {
				const targets = [
					...(settings.durable_objects?.bindings ?? []).flatMap((binding) =>
						binding.script_name
							? [
									{
										binding: binding.name,
										script: binding.script_name,
										exportName: binding.class_name,
										kind: 'durable-object' as const,
									},
								]
							: [],
					),
					...(settings.services ?? []).flatMap((binding) =>
						binding.entrypoint
							? [
									{
										binding: binding.binding,
										script: binding.service,
										exportName: binding.entrypoint,
										kind: 'service' as const,
									},
								]
							: [],
					),
				]
				return targets.flatMap((target) => {
					const owner = scripts.find((script) =>
						matchesScriptName(script.config, environment, target.script),
					)
					if (!owner || owner.config === config) return []
					const main =
						owner.config.env?.[environment]?.main ??
						(owner.origin && ['production', 'preview'].includes(environment)
							? defaultProductionEntryPath
							: owner.config.main)
					return [
						{
							caller: config.name,
							environment,
							...target,
							entry: path.posix.join(
								path.posix.dirname(owner.configPath),
								main,
							),
						},
					]
				})
			},
		),
	)
}

const durableObjectHooks = new Set([
	'alarm',
	'connect',
	'webSocketMessage',
	'webSocketClose',
	'webSocketError',
])

function withTypeReferences(text: string, references: Array<string>) {
	return references.length
		? `${text} /* resolves: ${references.join(', ')} */`
		: text
}

function collectRpcTypes(program: ts.Program, root: string) {
	// The same signature text can point to a changed project-owned payload type.
	const checker = program.getTypeChecker()
	const printer = ts.createPrinter({ removeComments: true })
	const types = new Map<string, Array<string>>()
	const seen = new Set<ts.Type>()

	function resolveSymbol(symbol: ts.Symbol | undefined) {
		return symbol && symbol.flags & ts.SymbolFlags.Alias
			? checker.getAliasedSymbol(symbol)
			: symbol
	}

	function projectSymbolKey(symbol: ts.Symbol, declaration: ts.Declaration) {
		const file = declaration.getSourceFile()
		const relativePath = path
			.relative(root, file.fileName)
			.split(path.sep)
			.join('/')
		if (
			file.isDeclarationFile ||
			relativePath.startsWith('../') ||
			relativePath.includes('node_modules/')
		) {
			return
		}
		return `${relativePath}:${checker.getFullyQualifiedName(symbol).replace(/^"[^"]+"\./, '')}`
	}

	function visitSymbol(symbol: ts.Symbol | undefined) {
		symbol = resolveSymbol(symbol)
		const declarations = symbol?.declarations?.filter(
			(node) =>
				ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node),
		)
		const first = declarations?.[0]
		if (!symbol || !first || !declarations) return
		const key = projectSymbolKey(symbol, first)
		if (!key) return
		if (!types.has(key)) {
			const snapshots: Array<string> = []
			types.set(key, snapshots)
			for (const declaration of declarations) {
				const references: Array<string> = []
				ts.forEachChild(declaration, (node) => visitNode(node, references))
				snapshots.push(
					withTypeReferences(
						printer.printNode(
							ts.EmitHint.Unspecified,
							declaration,
							declaration.getSourceFile(),
						),
						references,
					),
				)
			}
		}
		return key
	}

	function valueQueryKey(name: ts.EntityName): string | undefined {
		if (ts.isQualifiedName(name)) {
			// A member declaration may be shared by distinct instances of a generic.
			const parent = valueQueryKey(name.left)
			if (parent) return `${parent}.${name.right.text}`
		}
		const symbol = resolveSymbol(checker.getSymbolAtLocation(name))
		const declaration = symbol?.valueDeclaration
		if (symbol && declaration && !ts.isSourceFile(declaration)) {
			return projectSymbolKey(symbol, declaration)
		}
	}

	function visitNode(node: ts.Node, references: Array<string>) {
		if (ts.isTypeReferenceNode(node)) {
			const key = visitSymbol(checker.getSymbolAtLocation(node.typeName))
			if (key) references.push(key)
		} else if (ts.isExpressionWithTypeArguments(node)) {
			const key = visitSymbol(checker.getSymbolAtLocation(node.expression))
			if (key) references.push(key)
		} else if (ts.isTypeQueryNode(node)) {
			const name = valueQueryKey(node.exprName)
			if (name) {
				const key = `typeof ${name}`
				references.push(key)
				if (!types.has(key)) {
					const type = checker.getTypeAtLocation(node)
					const constructors = type.getConstructSignatures()
					types.set(key, [
						checker.typeToString(
							type,
							node,
							ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias,
						),
						...constructors.map((signature) =>
							checker.signatureToString(
								signature,
								node,
								ts.TypeFormatFlags.NoTruncation,
								ts.SignatureKind.Construct,
							),
						),
					])
					constructors.forEach(visitSignature)
					visitType(type)
				}
			}
		}
		ts.forEachChild(node, (child) => visitNode(child, references))
	}

	function visitType(type: ts.Type) {
		if (seen.has(type)) return
		seen.add(type)
		visitSymbol(type.aliasSymbol)
		visitSymbol(type.getSymbol())
		type.aliasTypeArguments?.forEach(visitType)
		if (type.isUnionOrIntersection()) type.types.forEach(visitType)
		if (type.flags & ts.TypeFlags.Object) {
			const object = type as ts.ObjectType
			if (object.objectFlags & ts.ObjectFlags.Reference) {
				checker.getTypeArguments(object as ts.TypeReference).forEach(visitType)
			} else if (
				!type.aliasSymbol &&
				object.objectFlags & (ts.ObjectFlags.Anonymous | ts.ObjectFlags.Mapped)
			) {
				for (const member of type.getProperties()) {
					visitType(checker.getTypeOfSymbol(member))
				}
				for (const index of checker.getIndexInfosOfType(type)) {
					visitType(index.type)
				}
			}
		}
	}

	function visitSignature(signature: ts.Signature) {
		const references: Array<string> = []
		const declaration = signature.getDeclaration()
		if (declaration?.type) visitNode(declaration.type, references)
		for (const parameter of declaration?.parameters ?? []) {
			if (parameter.type) visitNode(parameter.type, references)
		}
		for (const parameter of declaration?.typeParameters ?? []) {
			visitNode(parameter, references)
		}
		signature
			.getParameters()
			.forEach((parameter) => visitType(checker.getTypeOfSymbol(parameter)))
		visitType(signature.getReturnType())
		signature.getTypeParameters()?.forEach((parameter) => {
			const constraint = parameter.getConstraint()
			if (constraint) visitType(constraint)
		})
		return references
	}

	return {
		visitSignature,
		getTypes: () =>
			Object.fromEntries(
				[...types.keys()].sort().map((key) => [key, types.get(key)]),
			),
	}
}

function hasRuntimeExport(
	checker: ts.TypeChecker,
	module: ts.Symbol,
	name: string,
	seen = new Set<ts.Symbol>(),
): boolean {
	if (seen.has(module)) return false
	seen.add(module)
	const source = module.valueDeclaration
	if (!source || !ts.isSourceFile(source)) return false
	if (module.exports?.has(ts.escapeLeadingUnderscores(name))) {
		return Boolean(
			checker.getTypeOfSymbolAtLocation(module, source).getProperty(name),
		)
	}
	if (name === 'default') return false
	return source.statements.some((node) => {
		if (
			!ts.isExportDeclaration(node) ||
			node.isTypeOnly ||
			node.exportClause ||
			!node.moduleSpecifier
		) {
			return false
		}
		const target = checker.getSymbolAtLocation(node.moduleSpecifier)
		return target ? hasRuntimeExport(checker, target, name, seen) : false
	})
}

export function readRpcMethods(
	program: ts.Program,
	entry: string,
	exportName: string,
	kind: RpcKind,
	visitSignature?: (signature: ts.Signature) => Array<string>,
) {
	const checker = program.getTypeChecker()
	const module = program.getSourceFile(entry)
	const moduleSymbol = module && checker.getSymbolAtLocation(module)
	const exported =
		moduleSymbol &&
		checker
			.getExportsOfModule(moduleSymbol)
			.find((symbol) => symbol.name === exportName)
	const target =
		exported && exported.flags & ts.SymbolFlags.Alias
			? checker.getAliasedSymbol(exported)
			: exported
	const declaration = target?.valueDeclaration
	const constructor =
		target &&
		declaration &&
		checker
			.getTypeOfSymbolAtLocation(target, declaration)
			.getConstructSignatures()[0]
	if (
		!constructor ||
		!moduleSymbol ||
		!hasRuntimeExport(checker, moduleSymbol, exportName)
	) {
		throw new Error(`${entry} must export an RPC class named ${exportName}`)
	}

	const instance = constructor.getReturnType()
	return Object.fromEntries(
		instance
			.getProperties()
			.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
			.flatMap((member) => {
				if (
					member.name.startsWith('__@') ||
					(kind === 'durable-object' && durableObjectHooks.has(member.name))
				)
					return []
				const method = member.valueDeclaration
				if (
					!method ||
					!ts.isMethodDeclaration(method) ||
					ts.getCombinedModifierFlags(method) &
						(ts.ModifierFlags.Private | ts.ModifierFlags.Protected) ||
					ts.isPrivateIdentifier(method.name) ||
					(method.parent &&
						ts.isClassDeclaration(method.parent) &&
						method.parent.getSourceFile().isDeclarationFile &&
						['DurableObject', 'WorkerEntrypoint'].includes(
							method.parent.name?.text ?? '',
						))
				)
					return []
				const signatures = checker.getTypeOfSymbol(member).getCallSignatures()
				if (!signatures?.length) return []
				return [
					[
						member.name,
						signatures.map((signature) => {
							return withTypeReferences(
								checker.signatureToString(
									signature,
									method,
									ts.TypeFormatFlags.NoTruncation |
										ts.TypeFormatFlags.WriteTypeArgumentsOfSignature,
								),
								visitSignature?.(signature) ?? [],
							)
						}),
					] as const,
				]
			}),
	)
}

export function readRpcContract(
	program: ts.Program,
	root: string,
	bindings: ReturnType<typeof findCrossScriptBindings>,
) {
	const { visitSignature, getTypes } = collectRpcTypes(program, root)
	const contracts: Record<string, ReturnType<typeof readRpcMethods>> = {}
	const manifestBindings = bindings.map(({ entry, exportName, ...binding }) => {
		const contract = `${entry}:${exportName}`
		contracts[contract] ??= readRpcMethods(
			program,
			path.join(root, entry),
			exportName,
			binding.kind,
			visitSignature,
		)
		return { ...binding, contract }
	})
	return { bindings: manifestBindings, contracts, types: getTypes() }
}

function createManifest() {
	const bindings = findCrossScriptBindings()
	const config = ts.getParsedCommandLineOfConfigFile(
		path.join(repoRoot, 'packages/worker/tsconfig-worker.json'),
		{},
		{
			...ts.sys,
			onUnRecoverableConfigFileDiagnostic(diagnostic) {
				throw new Error(
					ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
				)
			},
		},
	)
	if (!config) throw new Error('Unable to load the worker TypeScript config')
	const entries = [...new Set(bindings.map((binding) => binding.entry))]
	const program = ts.createProgram({
		rootNames: [
			...entries.map((entry) => path.join(repoRoot, entry)),
			...config.fileNames.filter((file) => file.endsWith('.d.ts')),
		],
		options: config.options,
	})
	return readRpcContract(program, repoRoot, bindings)
}

// TypeScript prints `import("...")` paths relative to the declaring file, and
// pnpm installs dependency declarations at a depth that follows its store
// layout, sometimes through its `.pnpm` store path. Pin both to one form so the
// manifest tracks signatures only.
function normalizeInstallDepthPaths(text: string) {
	return text
		.replace(
			/import\(\\"(?:\.\.\/)+packages\//g,
			'import(\\"../../../packages/',
		)
		.replace(/import\(\\"\.pnpm\/[^/]+\/node_modules\//g, 'import(\\"')
}

async function main() {
	const manifest = await formatSourceWithRepoOxfmt(
		manifestRelativePath,
		normalizeInstallDepthPaths(JSON.stringify(createManifest())),
	)
	if (process.argv[2] === '--write') {
		writeFileSync(manifestPath, manifest)
		console.log('Updated tools/cross-script-rpc-manifest.json')
		return
	}
	if (readFileSync(manifestPath, 'utf8') !== manifest) {
		console.error(
			'Cross-script RPC manifest drifted. Removing or changing an RPC signature can break callers on separately deployed workers. Keep the old contract during a rolling deploy. For intentional updates, run pnpm run cross-script-rpc:generate and review the manifest diff.',
		)
		process.exitCode = 1
		return
	}
	console.log(
		'Cross-script RPC manifest matches the Wrangler bindings and worker exports.',
	)
}

if (isExecutedDirectly(import.meta.url)) await main()
