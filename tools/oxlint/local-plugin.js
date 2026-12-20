import {
	noDirectQueueSettlementRule,
	noFloatingPromiseRule,
	noSwallowedErrorRule,
	requireOutboundDeadlineRule,
} from './request-path-safety.js'
import { noStringUrlParsingRule } from './string-url-parsing.js'
import {
	findOversizedOfficialGuideSections,
	isOfficialGuideCatalogFile,
} from './guide-section-budget.js'
import {
	findTautologicalAbsenceMatches,
	isTestPath,
	loadTautologicalAbsenceCorpus,
	locForRange,
	otherContentsFromCorpus,
	repoRelativePath,
} from './tautological-absence.js'

const EXAMPLE_IDENTIFIER = '__oxlint_plugin_example__'
const CLIENT_ROUTE_FILE_PATTERN =
	/(^|\/)packages\/worker\/client\/routes\/.+\.(ts|tsx)$/
const PAGE_READ_ROUTE_FILE_PATTERN =
	/(^|\/)packages\/worker\/start\/routes\/.+\.(ts|tsx)$/
const TEST_FILE_PATTERN = /\.(?:test|spec)\.[^.]+$/
const SHARED_LOADER_DATA_TYPE_NAMES = new Set([
	'AccountSecretListItem',
	'AccountSecretDetail',
	'AccountSecretsLoaderData',
	'AccountPackagesLoaderData',
	'AccountIntegrationsLoaderData',
	'AccountIntegrationListItem',
])

const noExampleIdentifierRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Demonstrates how to author a custom oxlint JS plugin rule in this repo.',
		},
		schema: [],
		messages: {
			avoidExampleIdentifier:
				'Avoid using __oxlint_plugin_example__. This identifier exists only to verify the custom oxlint rule example.',
		},
	},
	createOnce(context) {
		return {
			Identifier(node) {
				if (node.name !== EXAMPLE_IDENTIFIER) return
				context.report({ node, messageId: 'avoidExampleIdentifier' })
			},
		}
	},
}

function isLiteralFrameSrc(value) {
	if (!value) return false
	if (value.type === 'Literal' && typeof value.value === 'string') return true
	if (value.type !== 'JSXExpressionContainer') return false
	const expression = value.expression
	if (expression.type === 'Literal' && typeof expression.value === 'string') {
		return true
	}
	return expression.type === 'TemplateLiteral'
}

function normalizeFilePath(filename) {
	return typeof filename === 'string' ? filename.replaceAll('\\', '/') : ''
}

function isClientRouteFile(filename) {
	return CLIENT_ROUTE_FILE_PATTERN.test(normalizeFilePath(filename))
}

function isTestFile(filename) {
	return TEST_FILE_PATTERN.test(normalizeFilePath(filename))
}

function shouldImportSharedLoaderDataType(typeName) {
	if (!typeName) return false
	return (
		typeName.endsWith('LoaderData') ||
		SHARED_LOADER_DATA_TYPE_NAMES.has(typeName)
	)
}

function getDeclaredTypeName(node) {
	if (!node?.id || node.id.type !== 'Identifier') return null
	return node.id.name
}

const noLiteralFrameSrcRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Require typed route href() expressions for Remix Frame src props.',
		},
		schema: [],
		messages: {
			useRoutesHref:
				'<Frame src> must use routes.<name>.href(...) instead of a string or template literal.',
		},
	},
	createOnce(context) {
		return {
			JSXOpeningElement(node) {
				if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'Frame') {
					return
				}

				for (const attribute of node.attributes) {
					if (attribute.type !== 'JSXAttribute') continue
					if (
						attribute.name.type !== 'JSXIdentifier' ||
						attribute.name.name !== 'src'
					) {
						continue
					}
					if (!isLiteralFrameSrc(attribute.value)) continue
					context.report({ node: attribute, messageId: 'useRoutesHref' })
				}
			},
		}
	},
}

const preferLoaderDataTypesRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Require client routes to import shared loader-data payload types instead of redeclaring them locally.',
		},
		schema: [],
		messages: {
			importFromLoaderData:
				'Import shared payload types from #universal/loader-data.ts instead of redeclaring this type in a client route.',
		},
	},
	createOnce(context) {
		let shouldCheckCurrentFile = false

		function reportIfNeeded(node) {
			if (!shouldCheckCurrentFile) return
			const typeName = getDeclaredTypeName(node)
			if (!shouldImportSharedLoaderDataType(typeName)) return
			context.report({ node, messageId: 'importFromLoaderData' })
		}

		return {
			Program() {
				shouldCheckCurrentFile = isClientRouteFile(context.filename)
			},
			TSTypeAliasDeclaration(node) {
				reportIfNeeded(node)
			},
			TSInterfaceDeclaration(node) {
				reportIfNeeded(node)
			},
		}
	},
}

/**
 * Enforced import direction between worker layers. `#app/*` is the HTTP/UI
 * layer, `#mcp/*` is the capability layer beneath it, `#universal/*` is the
 * client-safe contract layer both the browser bundle and the worker may
 * import, and the rest of `#worker/*` holds server primitives. Imports may
 * only point downward, so shared code has to be extracted into a neutral
 * `#worker/*` or `#universal/*` module instead of growing a cycle.
 *
 * Each boundary lists the `allowedSpecifiers` that still cross it. Add to a
 * list only with a `reason` explaining why the edge cannot be extracted yet —
 * a new violation should fail lint, not quietly join the list.
 */
export const importBoundaries = [
	{
		id: 'request-auth-to-background-accounts',
		filePattern:
			/(^|\/)packages\/worker\/src\/app\/(auth-session|request-auth-cache|authenticated-user|session-info)\.ts$/,
		forbiddenSpecifierPattern:
			/(^|\/)(account-switch-cookies|browser-account-switch)(\.ts)?$/,
		message:
			'Request auth must not import browser account switching or background cookies.',
		allowedSpecifiers: [],
	},
	{
		id: 'mcp-to-app',
		filePattern: /(^|\/)packages\/worker\/src\/mcp\/.+$/,
		forbiddenPrefixes: ['#app/'],
		message:
			'#mcp/* must not import from #app/*. Extract the shared code into a neutral #worker/* or #universal/* module (see docs/contributing/import-boundaries.md).',
		allowedSpecifiers: [],
		/**
		 * Never allowlisted: request handlers are the top of the app layer, so
		 * a capability that needs handler logic is always the wrong shape.
		 */
		neverAllowedPrefix: '#app/handlers/',
		neverAllowedMessage:
			'#mcp/* must never import an #app/handlers/* request handler. Move the shared logic into a neutral #worker/* or #universal/* module.',
	},
	{
		id: 'package-registry-to-mcp',
		filePattern: /(^|\/)packages\/worker\/src\/package-registry\/.+$/,
		forbiddenPrefixes: ['#mcp/'],
		message:
			'#worker/package-registry/* must not import from #mcp/*. Extract the shared code into a neutral #worker/* or #universal/* module (see docs/contributing/import-boundaries.md).',
		allowedSpecifiers: [],
		neverAllowedPrefix: null,
		neverAllowedMessage: null,
	},
	{
		id: 'primitives-to-mcp',
		filePattern: /(^|\/)packages\/worker\/src\/(secrets|errors)\/.+$/,
		forbiddenPrefixes: ['#mcp/'],
		forbiddenSpecifierPattern: /(^|\/)mcp\//,
		message:
			'#worker/secrets/* and #worker/errors/* are shared primitives and must not import from #mcp/*. Extract the shared code into a neutral #worker/* or #universal/* module (see docs/contributing/import-boundaries.md).',
		allowedSpecifiers: [],
		neverAllowedPrefix: null,
		neverAllowedMessage: null,
	},
	{
		id: 'client-to-server',
		filePattern: /(^|\/)packages\/worker\/(client|universal)\/.+$/,
		forbiddenPrefixes: ['#app/', '#worker/', '#mcp/'],
		message:
			'Client and universal modules must not import #app/*, #worker/*, or #mcp/*. Put the shared contract in #universal/* (see docs/contributing/import-boundaries.md).',
		allowedSpecifiers: [],
		neverAllowedPrefix: null,
		neverAllowedMessage: null,
		skipTestFiles: true,
	},
	{
		id: 'universal-to-client',
		filePattern: /(^|\/)packages\/worker\/universal\/.+$/,
		forbiddenPrefixes: ['#client/'],
		message:
			'#universal/* must not import #client/*. Shared UI tokens and components belong in #universal/* so SSR and the client bundle can both use them.',
		allowedSpecifiers: [],
		neverAllowedPrefix: null,
		neverAllowedMessage: null,
	},
]

function getForbiddenPrefixes(boundary) {
	if (Array.isArray(boundary.forbiddenPrefixes)) {
		return boundary.forbiddenPrefixes
	}
	return boundary.forbiddenPrefix ? [boundary.forbiddenPrefix] : []
}

function findBoundaryViolation(boundary, specifier) {
	specifier = specifier.replace(/^#worker\/(app|mcp)\//u, '#$1/')
	if (
		boundary.neverAllowedPrefix &&
		specifier.startsWith(boundary.neverAllowedPrefix)
	) {
		return boundary.neverAllowedMessage
	}
	const matchesForbidden =
		boundary.forbiddenSpecifierPattern?.test(specifier) ||
		getForbiddenPrefixes(boundary).some((prefix) =>
			specifier.startsWith(prefix),
		)
	if (!matchesForbidden) return null
	const allowed = boundary.allowedSpecifiers.some(
		(entry) => entry.specifier === specifier,
	)
	return allowed ? null : boundary.message
}

/**
 * Boundaries that apply to `filename`. Exported so the rule and its test agree
 * on which files each boundary covers.
 */
export function getImportBoundariesForFile(filename) {
	const normalized = normalizeFilePath(filename)
	return importBoundaries.filter((boundary) => {
		if (boundary.skipTestFiles && isTestFile(normalized)) return false
		return boundary.filePattern.test(normalized)
	})
}

/**
 * The message a boundary would report for `specifier`, or null when the import
 * is allowed. Exported for `import-boundaries.node.test.ts`.
 */
export function findImportBoundaryViolation(filename, specifier) {
	for (const boundary of getImportBoundariesForFile(filename)) {
		const detail = findBoundaryViolation(boundary, specifier)
		if (detail) return detail
	}
	return null
}

let tautologicalAbsenceCorpus = null

function tautologicalAbsenceCorpusFor() {
	if (!tautologicalAbsenceCorpus) {
		tautologicalAbsenceCorpus = loadTautologicalAbsenceCorpus()
	}
	return tautologicalAbsenceCorpus
}

let officialGuideSectionOverflows = null

function officialGuideSectionOverflowsFor() {
	if (!officialGuideSectionOverflows) {
		officialGuideSectionOverflows = findOversizedOfficialGuideSections()
	}
	return officialGuideSectionOverflows
}

const noOversizedGuideSectionRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Reject official guide sections that exceed the search body budget (maxChars minus the entity header) so guide:{id}#{slug} can return the full heading.',
		},
		schema: [],
		messages: {
			oversizedSection:
				'Official guide section "{{file}}#{{slug}}" is {{chars}} characters (limit {{limit}} after the search entity header). Split the heading or move detail so search({ entity: "guide:{id}#{slug}" }) can return the full section.',
		},
	},
	createOnce(context) {
		return {
			Program(node) {
				// createOnce cannot read context.filename at setup. Official
				// guides are markdown, so this visitor reports on the catalog
				// TypeScript haystack after walking docs/guides/.
				if (!isOfficialGuideCatalogFile(context.filename)) return
				for (const overflow of officialGuideSectionOverflowsFor()) {
					context.report({
						node,
						messageId: 'oversizedSection',
						data: {
							file: overflow.file,
							slug: overflow.slug,
							chars: String(overflow.chars),
							limit: String(overflow.limit),
						},
					})
				}
			},
		}
	},
}

const noTautologicalAbsenceRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Reject instructional-copy not.toContain leftovers when the string exists only as that absence assertion.',
		},
		schema: [],
		messages: {
			vanishedCopy:
				'Do not keep a lone not.toContain of copy that no longer exists in the repo ({{needle}}). Fine while deleting; drop the assertion before commit. Keep absence checks that flip state or still appear on another path.',
		},
	},
	createOnce(context) {
		return {
			Program() {
				const relativePath = repoRelativePath(context.filename)
				if (!isTestPath(relativePath)) return
				const source = context.sourceCode.getText()
				const matches = findTautologicalAbsenceMatches({
					relativePath,
					content: source,
					otherContents: otherContentsFromCorpus(
						tautologicalAbsenceCorpusFor(),
						relativePath,
					),
				})
				for (const match of matches) {
					context.report({
						loc: locForRange(source, match.start, match.end),
						messageId: 'vanishedCopy',
						data: { needle: JSON.stringify(match.needle) },
					})
				}
			},
		}
	},
}

const enforceImportBoundariesRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Enforce worker layer import direction so mcp/app, package-registry/mcp, and client/server cycles cannot grow.',
		},
		schema: [],
		messages: {
			crossesBoundary: '{{detail}}',
		},
	},
	createOnce(context) {
		let activeBoundaries = []

		function check(node, specifier) {
			if (typeof specifier !== 'string') return
			for (const boundary of activeBoundaries) {
				const detail = findBoundaryViolation(boundary, specifier)
				if (!detail) continue
				context.report({
					node,
					messageId: 'crossesBoundary',
					data: { detail },
				})
				return
			}
		}

		return {
			Program() {
				activeBoundaries = getImportBoundariesForFile(context.filename)
			},
			ImportDeclaration(node) {
				check(node, node.source.value)
			},
			ExportNamedDeclaration(node) {
				if (!node.source) return
				check(node, node.source.value)
			},
			ExportAllDeclaration(node) {
				check(node, node.source.value)
			},
			ImportExpression(node) {
				if (node.source.type !== 'Literal') return
				check(node, node.source.value)
			},
			// `vi.mock('#app/...')` reaches across the same boundary, so tests
			// cannot route around the rule.
			CallExpression(node) {
				const [first] = node.arguments
				if (first?.type !== 'Literal') return
				if (
					node.callee.type === 'MemberExpression' &&
					node.callee.object.type === 'Identifier' &&
					node.callee.object.name === 'vi' &&
					node.callee.property.type === 'Identifier' &&
					(node.callee.property.name === 'mock' ||
						node.callee.property.name === 'unmock')
				) {
					check(node, first.value)
				}
			},
		}
	},
}

/**
 * The Workflows engine stops retrying a step only when the thrown error's name
 * is `NonRetryableError` (it cannot use `instanceof` across RPC). The
 * constructor's optional second argument overrides that name, so any second
 * argument silently turns a terminal failure into a retried one.
 */
const noNonRetryableErrorNameRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Forbid passing a custom name to NonRetryableError, which makes the Workflows engine retry the step.',
		},
		schema: [],
		messages: {
			customName:
				'Do not pass a name to NonRetryableError. The Workflows engine only skips retries when the error name is "NonRetryableError", so a custom name makes the step retry. Keep codes in the message instead.',
		},
	},
	createOnce(context) {
		return {
			NewExpression(node) {
				const callee = node.callee
				const calleeName =
					callee.type === 'Identifier'
						? callee.name
						: callee.type === 'MemberExpression' &&
							  !callee.computed &&
							  callee.property.type === 'Identifier'
							? callee.property.name
							: null
				if (calleeName !== 'NonRetryableError') return
				const passesName =
					node.arguments.length > 1 ||
					node.arguments.some((argument) => argument.type === 'SpreadElement')
				if (!passesName) return
				context.report({ node, messageId: 'customName' })
			},
		}
	},
}

const NOT_FOUND_PATTERN = /\bnot found\b/i
const NOT_FOUND_NAME_PATTERN = /NotFound/

function readStaticText(node) {
	if (!node) return ''
	if (node.type === 'Literal' && typeof node.value === 'string') {
		return node.value
	}
	if (node.type === 'TemplateLiteral') {
		return node.quasis.map((quasi) => quasi.value.cooked ?? '').join(' ')
	}
	if (node.type === 'BinaryExpression' && node.operator === '+') {
		return `${readStaticText(node.left)} ${readStaticText(node.right)}`
	}
	return ''
}

function readReferenceName(node) {
	if (!node) return null
	if (node.type === 'Identifier') return node.name
	if (node.type === 'CallExpression') return readReferenceName(node.callee)
	if (
		node.type === 'MemberExpression' &&
		!node.computed &&
		node.property.type === 'Identifier'
	) {
		return node.property.name
	}
	return null
}

/**
 * A plain Error is a server failure: the Open API maps it to a 500 and the MCP
 * reporter sends it to Sentry. An id the caller sent that does not resolve is
 * the caller's to fix, so it must be an McpCallerError (404 not_found).
 */
const noBareNotFoundErrorRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Forbid a plain Error whose message says something was not found.',
		},
		schema: [],
		messages: {
			bareNotFound:
				'A plain Error that says something was not found becomes HTTP 500 and a Sentry issue. When an id the caller sent did not resolve, throw McpCallerError (404 not_found). For a server-side invariant, disable this line with the reason after --.',
		},
	},
	createOnce(context) {
		function check(node) {
			if (node.callee.type !== 'Identifier' || node.callee.name !== 'Error') {
				return
			}
			const message = node.arguments[0]
			if (!message) return
			const name = readReferenceName(message)
			if (
				NOT_FOUND_PATTERN.test(readStaticText(message)) ||
				(name !== null && NOT_FOUND_NAME_PATTERN.test(name))
			) {
				context.report({ node, messageId: 'bareNotFound' })
			}
		}
		return { NewExpression: check, CallExpression: check }
	},
}

const USER_METER_BUDGET_CHECK_ALLOWED_FILES = [
	'packages/worker/src/entitlements/user-meter-client.ts',
	'packages/worker/src/entitlements/user-meter-client.node.test.ts',
	'packages/worker/src/entitlements/user-meter-do.ts',
	'tools/oxlint/local-plugin.js',
	'tools/oxlint/user-meter-budget-check-via-helper.node.test.ts',
]

/**
 * The UserMeter budget check returns denials as data, so a direct call that
 * ignores the result would allow over-budget work. Every caller goes through
 * `checkUserMeterBudgetAndRecord`, which turns a denial into BudgetLimitError.
 */
const userMeterBudgetCheckViaHelperRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Only checkUserMeterBudgetAndRecord may call the UserMeter budget check RPC.',
		},
		schema: [],
		messages: {
			direct:
				'Call checkUserMeterBudgetAndRecord (entitlements/user-meter-client.ts) instead of the UserMeter {{name}} RPC. It refuses on denial and fails closed.',
		},
	},
	createOnce(context) {
		let allowed = false
		function check(node, name) {
			if (allowed || name !== 'checkBudgetAndRecord') return
			context.report({ node, messageId: 'direct', data: { name } })
		}
		return {
			Program() {
				const filename = normalizeFilePath(context.filename)
				allowed = USER_METER_BUDGET_CHECK_ALLOWED_FILES.some((file) =>
					filename.endsWith(file),
				)
			},
			Identifier(node) {
				check(node, node.name)
			},
			Literal(node) {
				if (typeof node.value === 'string') check(node, node.value)
			},
			TemplateElement(node) {
				check(node, node.value.cooked)
			},
		}
	},
}

const noInlineTypeOnlyImportRule = {
	meta: {
		type: 'problem',
		fixable: 'code',
		docs: {
			description:
				'Require `import type` when every specifier is type-only, so the module stays off the Worker startup graph.',
		},
		schema: [],
		messages: {
			inlineTypeOnly:
				'Every specifier is type-only. Use `import type { ... }`: with verbatimModuleSyntax, `import { type X }` compiles to a side-effect import that keeps the module on the Worker startup graph.',
		},
	},
	createOnce(context) {
		return {
			ImportDeclaration(node) {
				if (node.importKind === 'type') return
				const specifiers = node.specifiers
				if (specifiers.length === 0) return
				const allInlineTypes = specifiers.every(
					(specifier) =>
						specifier.type === 'ImportSpecifier' &&
						specifier.importKind === 'type',
				)
				if (!allInlineTypes) return
				context.report({
					node,
					messageId: 'inlineTypeOnly',
					fix(fixer) {
						const importKeywordEnd = node.range[0] + 'import'.length
						return [
							fixer.insertTextAfterRange(
								[node.range[0], importKeywordEnd],
								' type',
							),
							...specifiers.map((specifier) =>
								fixer.removeRange([
									specifier.range[0],
									specifier.imported.range[0],
								]),
							),
						]
					},
				})
			},
		}
	},
}

const pillRadiusValues = new Set(['999px', '9999px', 'var(--radius_full)'])
const buttonLikeTags = new Set(['button', 'a', 'SiteLink'])

function isTypeWrapper(node) {
	return (
		node?.type === 'TSAsExpression' ||
		node?.type === 'TSSatisfiesExpression' ||
		node?.type === 'TSTypeAssertion'
	)
}

function unwrapExpression(node) {
	while (isTypeWrapper(node)) node = node.expression
	return node
}

function outerExpression(node) {
	while (isTypeWrapper(node.parent)) node = node.parent
	return node
}

function isPillRadius(value) {
	if (value.type === 'Literal') return pillRadiusValues.has(value.value)
	return (
		value.type === 'MemberExpression' &&
		value.object.type === 'Identifier' &&
		value.object.name === 'radius' &&
		value.property.type === 'Identifier' &&
		value.property.name === 'full'
	)
}

function propertyName(property) {
	if (property?.type !== 'Property') return null
	if (!property.computed && property.key.type === 'Identifier') {
		return property.key.name
	}
	if (property.key.type === 'Literal') return String(property.key.value)
	return null
}

function isStyleAttribute(attribute) {
	return attribute?.type === 'JSXAttribute' && attribute.name.name === 'style'
}

// Tokenami flattens responsive rules and selectors into the property key.
// Keep their scopes distinct, even when a selector itself contains underscores.
function styleProperty(property) {
	const key = propertyName(property)
	if (!key || key.startsWith('---')) return null
	if (key.startsWith('--')) {
		const start = Math.max(2, key.lastIndexOf('_') + 1)
		return { key, name: key.slice(start), scope: key.slice(2, start) }
	}
	// Native React styles still accept pixel numbers. Plain option objects
	// (e.g. shift({ padding: 8 })) have no styling semantics.
	const container = outerExpression(property.parent).parent
	if (
		container?.type !== 'JSXExpressionContainer' ||
		!isStyleAttribute(container.parent)
	) {
		return null
	}
	return {
		key,
		name: key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
		scope: '',
	}
}

function isComposeCall(node) {
	return (
		node?.type === 'CallExpression' &&
		node.callee.type === 'MemberExpression' &&
		node.callee.object.name === 'css' &&
		node.callee.property.name === 'compose'
	)
}

// Tokenami hashes the complete base at runtime, but its scanner skips
// declarations it cannot read. One skipped property changes the class name.
const staticTokenamiBaseRule = {
	meta: {
		type: 'problem',
		docs: { description: 'Make css.compose bases match the extracted class.' },
		schema: [],
		messages: {
			staticBase:
				'Use literal css.compose declarations. Share styles with includes and pass dynamic overrides to css().',
		},
	},
	createOnce(context) {
		return {
			before() {
				return (
					/\/packages\/worker\/(start|client|universal)\//.test(
						context.filename,
					) && !/\.test\.tsx?$/.test(context.filename)
				)
			},
			CallExpression(node) {
				if (!isComposeCall(node)) return
				const base = unwrapExpression(node.arguments[0])
				if (base?.type !== 'ObjectExpression') {
					context.report({ node, messageId: 'staticBase' })
					return
				}
				for (const property of base.properties) {
					const key = propertyName(property)
					if (key === 'includes' || key === 'variants') continue
					const value = property.value
					if (
						key?.startsWith('--') &&
						!property.computed &&
						((value.type === 'Literal' &&
							['number', 'string'].includes(typeof value.value)) ||
							(value.type === 'UnaryExpression' &&
								value.operator === '-' &&
								typeof value.argument.value === 'number') ||
							(value.type === 'TemplateLiteral' &&
								value.expressions.length === 0))
					)
						continue
					context.report({ node: property, messageId: 'staticBase' })
				}
			},
		}
	},
}

// A css() argument can override earlier arguments. A css.compose() variant
// inherits the defaults from its containing composition.
function baseStyles(node) {
	const object = outerExpression(node)
	const call = object.parent
	if (call?.type === 'CallExpression' && call.callee.name === 'css') {
		return call.arguments.slice(0, call.arguments.indexOf(object))
	}
	if (object.parent?.type !== 'Property') return []
	const group = object.parent.parent
	const variants = group?.parent?.parent
	if (propertyName(variants?.parent) !== 'variants') return []
	const base = variants.parent.parent
	return isComposeCall(outerExpression(base).parent) ? [base] : []
}

function localStyleInitializer(context, identifier) {
	for (
		let scope = context.sourceCode.getScope(identifier);
		scope;
		scope = scope.upper
	) {
		const variable = scope.set.get(identifier.name)
		if (!variable) continue
		const declaration = variable.defs[0]?.node
		return declaration?.type === 'VariableDeclarator' &&
			declaration.id.type === 'Identifier'
			? declaration.init
			: null
	}
	return null
}

// Visit static style inputs in override order. Leave imported identifiers
// and calls intact so a rule can recognize shared primitives.
function* styleEntries(context, object) {
	const active = new Set()
	function* expand(expression) {
		const node = unwrapExpression(expression)
		if (!node || active.has(node)) return
		active.add(node)
		if (node.type === 'ObjectExpression') {
			if (isComposeCall(outerExpression(node).parent)) {
				const includes = node.properties.find(
					(property) => propertyName(property) === 'includes',
				)
				if (includes?.value.type === 'ArrayExpression') {
					for (const item of includes.value.elements) yield* expand(item)
				}
			}
			for (const property of node.properties) {
				if (property.type === 'SpreadElement') yield* expand(property.argument)
				else yield property
			}
		} else if (node.type === 'Identifier') {
			const initializer = localStyleInitializer(context, node)
			if (initializer) yield* expand(initializer)
			else yield node
		} else if (
			(node.type === 'CallExpression' && node.callee.name === 'css') ||
			isComposeCall(node)
		) {
			for (const argument of node.arguments) yield* expand(argument)
		} else {
			yield node
		}
		active.delete(node)
	}
	for (const base of baseStyles(object)) yield* expand(base)
	yield* expand(object)
}

function buttonProperty(property) {
	const style = styleProperty(property)
	return style?.name === 'border-radius' || style?.name === 'cursor'
		? style
		: null
}

function containsButtonCssCall(context, expression) {
	const seen = new Set()
	function check(input) {
		const node = unwrapExpression(input)
		if (!node || seen.has(node)) return false
		seen.add(node)
		if (node.type === 'Identifier') {
			return check(localStyleInitializer(context, node))
		}
		if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
			if (node.callee.name === 'getButtonCss') return true
			return node.callee.name === 'css' && node.arguments.some(check)
		}
		if (node.type === 'MemberExpression' && node.property.name === 'style') {
			return check(node.object)
		}
		if (node.type === 'ObjectExpression') {
			return node.properties.some((property) =>
				property.type === 'SpreadElement'
					? check(property.argument)
					: propertyName(property) === 'style' && check(property.value),
			)
		}
		if (node.type === 'ConditionalExpression') {
			return check(node.consequent) || check(node.alternate)
		}
		if (node.type === 'LogicalExpression') {
			return check(node.left) || check(node.right)
		}
		return false
	}
	return check(expression)
}

const formControlComponentFiles = [
	'/start/components/input.tsx',
	'/start/components/choice-controls.tsx',
]
const nativeOnlyInputTypes = new Set(['hidden', 'file', 'range', 'color'])

function staticJsxAttribute(node, name) {
	for (const attribute of node.attributes) {
		if (
			attribute.type !== 'JSXAttribute' ||
			attribute.name.type !== 'JSXIdentifier' ||
			attribute.name.name !== name
		) {
			continue
		}
		if (attribute.value?.type === 'Literal') return attribute.value.value
		if (
			attribute.value?.type === 'JSXExpressionContainer' &&
			attribute.value.expression.type === 'Literal'
		) {
			return attribute.value.expression.value
		}
		return null
	}
	return undefined
}

const noRawFormControlRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Render form controls through the shared library (start/components/input.tsx, choice-controls.tsx) so they share labels, focus rings, and the field look.',
		},
		schema: [],
		messages: {
			useComponent:
				'Render <{{component}}> from start/components/{{file}} instead of a raw <{{tag}}>. See docs/contributing/ui-components.md.',
		},
	},
	createOnce(context) {
		return {
			JSXOpeningElement(node) {
				if (node.name.type !== 'JSXIdentifier') return
				const tag = node.name.name
				if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return
				const filename = context.filename
				if (!/\/packages\/worker\/(start|client)\//.test(filename)) return
				if (/\.test\.tsx?$/.test(filename)) return
				if (formControlComponentFiles.some((file) => filename.endsWith(file))) {
					return
				}
				let component = 'Input'
				let file = 'input.tsx'
				if (tag === 'select') component = 'Select'
				if (tag === 'textarea') component = 'Textarea'
				if (tag === 'input') {
					const type = staticJsxAttribute(node, 'type')
					if (typeof type === 'string' && nativeOnlyInputTypes.has(type)) return
					if (type === 'checkbox' || type === 'radio') {
						component = type === 'checkbox' ? 'Checkbox' : 'Radio'
						file = 'choice-controls.tsx'
					}
				}
				context.report({
					node,
					messageId: 'useComponent',
					data: { component, file, tag },
				})
			},
		}
	},
}

const noRawDialogRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Render modal dialogs through <Dialog> (start/components/dialog.tsx) so focus trapping, restoration, and dismissal stay consistent.',
		},
		schema: [],
		messages: {
			useDialog:
				'Render <Dialog> from start/components/dialog.tsx instead of a raw <dialog>. See docs/contributing/ui-components.md.',
		},
	},
	createOnce(context) {
		return {
			JSXOpeningElement(node) {
				if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'dialog') {
					return
				}
				const filename = context.filename
				if (!/\/packages\/worker\/(start|client)\//.test(filename)) return
				if (/\.test\.tsx?$/.test(filename)) return
				context.report({ node, messageId: 'useDialog' })
			},
		}
	},
}

const noBareEffectRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Keep useEffect and useLayoutEffect inside start/lib/primitives.ts so effects stay rare and named.',
		},
		schema: [],
		messages: {
			useAlternative:
				'Use a route loader or useQuery for data, useSyncExternalStore for subscriptions, a ref callback with cleanup for DOM work, a key reset or render-time derivation for derived state, or an event handler for user actions. For true external sync, use a hook from start/lib/primitives.ts.',
		},
	},
	createOnce(context) {
		const effectNames = new Set(['useEffect', 'useLayoutEffect'])
		function allowed() {
			const filename = context.filename
			return (
				filename.endsWith('/start/lib/primitives.ts') ||
				/\.test\.tsx?$/.test(filename)
			)
		}
		return {
			ImportDeclaration(node) {
				if (node.source.value !== 'react' || allowed()) return
				for (const specifier of node.specifiers) {
					if (
						specifier.type === 'ImportSpecifier' &&
						effectNames.has(specifier.imported.name)
					)
						context.report({ node: specifier, messageId: 'useAlternative' })
				}
			},
			MemberExpression(node) {
				if (
					node.property.type !== 'Identifier' ||
					!effectNames.has(node.property.name) ||
					node.object.type !== 'Identifier' ||
					node.object.name !== 'React' ||
					allowed()
				)
					return
				context.report({ node, messageId: 'useAlternative' })
			},
		}
	},
}

const noRawTableRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Render data tables through <Table> (start/components/table.tsx) so cell padding, row rules, and header styling stay consistent.',
		},
		schema: [],
		messages: {
			useTable:
				'Render <Table> from start/components/table.tsx instead of a raw <table>. See docs/contributing/ui-components.md.',
		},
	},
	createOnce(context) {
		return {
			JSXOpeningElement(node) {
				if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'table') {
					return
				}
				const filename = context.filename
				if (!/\/packages\/worker\/(start|client)\//.test(filename)) return
				if (/\.test\.tsx?$/.test(filename)) return
				context.report({ node, messageId: 'useTable' })
			},
		}
	},
}

const overlayRoleOwners = {
	menu: 'menu',
	menubar: 'menu',
	menuitem: 'menu',
	menuitemcheckbox: 'menu',
	menuitemradio: 'menu',
	tooltip: 'tooltip',
	tablist: 'tabs',
	tab: 'tabs',
	tabpanel: 'tabs',
}
const overlayModuleOwners = {
	'@base-ui/react/menu': 'menu',
	'@base-ui/react/context-menu': 'menu',
	'@base-ui/react/menubar': 'menu',
	'@base-ui/react/tooltip': 'tooltip',
	'@base-ui/react/tabs': 'tabs',
}

const noRawOverlayRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Build menus, tooltips, and tabs from the shared components so keyboard support, roles, and styling stay consistent.',
		},
		schema: [],
		messages: {
			useShared:
				'Use the shared {{owner}} component from start/components/{{owner}}.tsx instead of a raw {{what}}. See docs/contributing/ui-components.md.',
		},
	},
	createOnce(context) {
		function check(node, owner, what) {
			const filename = context.filename
			if (!/\/packages\/worker\/(start|client)\//.test(filename)) return
			if (/\.test\.tsx?$/.test(filename)) return
			if (filename.endsWith(`/start/components/${owner}.tsx`)) return
			context.report({ node, messageId: 'useShared', data: { owner, what } })
		}
		return {
			ImportDeclaration(node) {
				const owner = overlayModuleOwners[node.source.value]
				if (owner) check(node, owner, `${node.source.value} import`)
			},
			JSXAttribute(node) {
				if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'role') {
					return
				}
				const value = node.value
				if (!value || value.type !== 'Literal') return
				const owner = overlayRoleOwners[value.value]
				if (owner) check(node, owner, `role="${value.value}"`)
			},
		}
	},
}

const noRawButtonStyleRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Keep buttons on the shared <Button>: no full-radius pill on clickable styles and no getButtonCss on raw button elements.',
		},
		schema: [],
		messages: {
			pillRadius:
				'Use <Button> or include controlCorners from start/components/control-corners.ts for a specialized control.',
			useButton:
				'Render <Button> (start/components/button.tsx) instead of putting getButtonCss on a raw <{{tag}}>.',
		},
	},
	createOnce(context) {
		return {
			ObjectExpression(node) {
				if (!node.properties.some(buttonProperty)) return
				const controls = new Map()
				for (const property of styleEntries(context, node)) {
					const style = buttonProperty(property)
					if (!style) continue
					const control = controls.get(style.scope) ?? {}
					control[style.name] = property
					controls.set(style.scope, control)
				}
				for (const { 'border-radius': radius, cursor } of controls.values()) {
					if (!radius || !cursor) continue
					// Don't repeat diagnostics on a variant that changes neither property.
					if (radius.parent !== node && cursor.parent !== node) continue
					if (
						isPillRadius(unwrapExpression(radius.value)) &&
						unwrapExpression(cursor.value).value === 'pointer'
					) {
						context.report({
							node: radius.parent === node ? radius : cursor,
							messageId: 'pillRadius',
						})
					}
				}
			},
			JSXOpeningElement(node) {
				if (node.name.type !== 'JSXIdentifier') return
				const tag = node.name.name
				if (!buttonLikeTags.has(tag)) return
				if (context.filename.endsWith('/start/components/button.tsx')) return
				for (const attribute of node.attributes) {
					const expression =
						attribute.type === 'JSXSpreadAttribute'
							? attribute.argument
							: isStyleAttribute(attribute) && attribute.value?.expression
					if (expression && containsButtonCssCall(context, expression)) {
						context.report({
							node: attribute,
							messageId: 'useButton',
							data: { tag },
						})
					}
				}
			},
		}
	},
}

const SPACING_PROPERTY_PATTERN =
	/^(?:(?:row-|column-)?gap|(?:margin|padding)(?:-(?:top|right|bottom|left|(?:block|inline)(?:-start|-end)?))?)$/
const RAW_LENGTH_PATTERN = /(-?\d*\.?\d+)(rem|em|px)\b/g
// 1px and 2px hairlines (border compensation, focus offsets) sit below the
// smallest token, so they stay literal.
const HAIRLINE_PX = 2

function isStartOrClientSource(filename) {
	return (
		/\/packages\/worker\/(start|client)\//.test(filename) &&
		!/\.test\.tsx?$/.test(filename)
	)
}

function rawSpacingValue(expression, key) {
	const value = unwrapExpression(expression)
	// Numbers in Tokenami are grid multiples, even for negative margins.
	if (!key.startsWith('--')) {
		const number =
			value.type === 'UnaryExpression' &&
			value.operator === '-' &&
			value.argument.type === 'Literal'
				? -value.argument.value
				: value.value
		if (typeof number === 'number' && Math.abs(number) > HAIRLINE_PX) {
			return String(number)
		}
	}
	for (const text of staticTexts(value)) {
		for (const match of text.matchAll(RAW_LENGTH_PATTERN)) {
			const amount = Math.abs(Number(match[1]))
			const px = match[2] === 'px' ? amount : amount * 16
			if (px > HAIRLINE_PX) return match[0]
		}
	}
}

const preferSpacingTokensRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Use spacing tokens, Tokenami grid multiples or Stack/Inline gaps for spacing.',
		},
		schema: [],
		messages: {
			useToken:
				'Use spacing tokens, Tokenami grid multiples or a Stack/Inline gap instead of {{value}} on {{property}}. See docs/contributing/ui-components.md.',
		},
	},
	createOnce(context) {
		return {
			before() {
				return isStartOrClientSource(context.filename)
			},
			Property(node) {
				const style = styleProperty(node)
				if (!style || !SPACING_PROPERTY_PATTERN.test(style.name)) return
				const value = rawSpacingValue(node.value, style.key)
				if (value === undefined) return
				context.report({
					node: node.value,
					messageId: 'useToken',
					data: { value, property: style.key },
				})
			},
		}
	},
}

// The two corners each side border touches, in physical terms.
const ACCENT_EDGE_SIDE_CORNERS = {
	'border-left': ['topLeft', 'bottomLeft'],
	'border-right': ['topRight', 'bottomRight'],
	'border-top': ['topLeft', 'topRight'],
	'border-bottom': ['bottomLeft', 'bottomRight'],
	'border-inline-start': ['topLeft', 'bottomLeft'],
	'border-inline-end': ['topRight', 'bottomRight'],
	'border-block-start': ['topLeft', 'topRight'],
	'border-block-end': ['bottomLeft', 'bottomRight'],
}
const ACCENT_EDGE_CORNER_RADII = {
	'border-radius': ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'],
	'border-top-left-radius': ['topLeft'],
	'border-start-start-radius': ['topLeft'],
	'border-top-right-radius': ['topRight'],
	'border-start-end-radius': ['topRight'],
	'border-bottom-right-radius': ['bottomRight'],
	'border-end-end-radius': ['bottomRight'],
	'border-bottom-left-radius': ['bottomLeft'],
	'border-end-start-radius': ['bottomLeft'],
}
// Shared surfaces that are rounded, so spreading one makes the element round.
const ROUNDED_SURFACE_NAMES = new Set([
	'cardCss',
	'insetCardCss',
	'surfaceCardCss',
	'getSurfaceCardCss',
	'getCardCss',
	'getInsetCardCss',
	'getAccentCalloutCss',
])
const ACCENT_EDGE_PRIMITIVE_FILE =
	/\/packages\/worker\/universal\/styles\/style-primitives\.ts$/

function isAccentEdgeSource(filename) {
	return (
		/\/packages\/worker\/(start|client|universal)\//.test(filename) &&
		!/\.test\.tsx?$/.test(filename) &&
		!ACCENT_EDGE_PRIMITIVE_FILE.test(filename)
	)
}

function staticTexts(expression) {
	const node = unwrapExpression(expression)
	if (!node || typeof node !== 'object') return []
	if (node.type === 'Literal') {
		return node.value === null || node.value === undefined
			? []
			: [String(node.value)]
	}
	if (node.type === 'TemplateLiteral') {
		return [
			node.quasis
				.map((quasi) => quasi.value.cooked ?? quasi.value.raw)
				.join(' '),
		]
	}
	if (node.type === 'ConditionalExpression') {
		return [...staticTexts(node.consequent), ...staticTexts(node.alternate)]
	}
	if (node.type === 'LogicalExpression') {
		return [...staticTexts(node.left), ...staticTexts(node.right)]
	}
	return []
}

function isThickWidthText(text) {
	if (/\b(medium|thick)\b/.test(text)) return true
	const match = /^\s*(\d*\.?\d+)(px)?\s*$/.exec(text)
	return match ? Number(match[1]) >= 2 : false
}

function isThickSideBorder(property) {
	return staticTexts(property.value).some((text) => {
		if (/\bnone\b/.test(text)) return false
		const width = /(\d*\.?\d+)px\b/.exec(text)
		if (width) return Number(width[1]) >= 2
		return /\b(medium|thick)\b/.test(text)
	})
}

/** Whether each listed radius token is rounded (not a literal zero). */
function roundedRadiusTokens(node) {
	if (node.type === 'Literal') {
		if (typeof node.value === 'number') return [node.value !== 0]
		const [horizontal = ''] = String(node.value).split('/')
		return horizontal
			.trim()
			.split(/\s+/)
			.map((token) => !/^0(px|rem|em|%)?$/.test(token))
	}
	if (node.type === 'TemplateLiteral') {
		const text = node.quasis
			.map((quasi) => quasi.value.cooked ?? quasi.value.raw)
			.join(' X ')
		const [horizontal = ''] = text.split('/')
		return horizontal
			.trim()
			.split(/\s+/)
			.filter(Boolean)
			.map((token) => !/^0(px|rem|em|%)?$/.test(token))
	}
	if (
		node.type === 'ConditionalExpression' ||
		node.type === 'LogicalExpression'
	) {
		const [a, b] =
			node.type === 'ConditionalExpression'
				? [node.consequent, node.alternate]
				: [node.left, node.right]
		const left = expandRadiusTokens(roundedRadiusTokens(a))
		const right = expandRadiusTokens(roundedRadiusTokens(b))
		return left.map((value, index) => value || right[index])
	}
	return [true]
}

/** Expands `border-radius` shorthand tokens to top-left, top-right, bottom-right, bottom-left. */
function expandRadiusTokens(tokens) {
	const [tl = false, tr = tl, br = tl, bl = tr] = tokens
	return [tl, tr, br, bl]
}

function spreadCalleeName(argument) {
	if (argument.type === 'Identifier') return argument.name
	if (
		argument.type === 'CallExpression' &&
		argument.callee.type === 'Identifier'
	) {
		return argument.callee.name
	}
	return null
}

function roundedCorners(context, object) {
	const corners = new Map()
	for (const property of styleEntries(context, object)) {
		if (ROUNDED_SURFACE_NAMES.has(spreadCalleeName(property))) {
			for (const corner of ACCENT_EDGE_CORNER_RADII['border-radius']) {
				corners.set(corner, true)
			}
			continue
		}
		const style = styleProperty(property)
		if (!style?.name.startsWith('border-')) continue
		const targets = ACCENT_EDGE_CORNER_RADII[style.name]
		if (!targets) continue
		const tokens = roundedRadiusTokens(unwrapExpression(property.value))
		if (targets.length === 4) {
			expandRadiusTokens(tokens).forEach((rounded, index) => {
				corners.set(style.scope + targets[index], rounded)
			})
		} else {
			corners.set(style.scope + targets[0], tokens.some(Boolean))
		}
	}
	return corners
}

const noRoundedAccentEdgeRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'A thick single-side border on a rounded element goes through the accent-edge primitive, so the bold edge is square instead of curving at the corners.',
		},
		schema: [],
		messages: {
			useAccentEdge:
				'{{property}} draws a thick single-side border on a rounded element, so the bold edge curves at the corners. Use getAccentEdgeCss({ side, tone }) or the accentEdge option of getCardCss / getInsetCardCss / getSurfaceCardCss from #universal/styles/style-primitives.ts.',
		},
	},
	createOnce(context) {
		return {
			before() {
				return isAccentEdgeSource(context.filename)
			},
			ObjectExpression(object) {
				const sideBorders = []
				const colorNames = new Set()
				for (const property of object.properties) {
					const style = styleProperty(property)
					if (!style?.name.startsWith('border-')) continue
					const side = style.name.replace(/-(width|color)$/, '')
					const touched = ACCENT_EDGE_SIDE_CORNERS[side]
					if (!touched) continue
					const key = style.scope + side
					if (style.name.endsWith('-color')) {
						colorNames.add(key)
					} else if (style.name.endsWith('-width')) {
						if (staticTexts(property.value).some(isThickWidthText)) {
							sideBorders.push({ property, style, touched, needsColor: key })
						}
					} else if (isThickSideBorder(property)) {
						sideBorders.push({ property, style, touched })
					}
				}
				if (sideBorders.length === 0) return
				const corners = roundedCorners(context, object)
				for (const { property, style, touched, needsColor } of sideBorders) {
					if (needsColor && !colorNames.has(needsColor)) continue
					if (!touched.some((corner) => corners.get(style.scope + corner))) {
						continue
					}
					context.report({
						node: property,
						messageId: 'useAccentEdge',
						data: { property: style.key },
					})
				}
			},
		}
	},
}

const preferSharedButtonRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Actions render through the shared squircle <Button> so they share size, focus ring, and variants.',
		},
		schema: [],
		messages: {
			useButton:
				'Render <Button> from start/components/button.tsx for actions (variant="ghost" for quiet ones, iconOnly for icons). For a row hit target or a control a shared primitive owns, disable this rule on the line and say why.',
		},
	},
	createOnce(context) {
		return {
			JSXOpeningElement(node) {
				if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'button') {
					return
				}
				const filename = context.filename
				if (!isStartOrClientSource(filename)) return
				if (filename.endsWith('/start/components/button.tsx')) return
				context.report({ node, messageId: 'useButton' })
			},
		}
	},
}

const NON_PRODUCTION_PATH_PATTERN =
	/(?:^|\/)(?:test|tests|__tests__|test-support|e2e|fixtures|mock-servers)\/|(?:\.|-)(?:test|spec|fixture)\.[^/]+$|-test-support\.[^/]+$|(?:^|\/)vitest[^/]*\.[^/]+$|(?:^|\/)tools\/vitest-[^/]+$/
const TEST_HOOK_NAME_PATTERN = /[a-z0-9](?:ForTests?|ForTesting)$/
const TEST_RUNNER_ENV_NAMES = new Set(['VITEST', 'vitest', 'JEST_WORKER_ID'])
const TEST_MODE_ENV_NAMES = new Set(['NODE_ENV', 'MODE'])

function memberPropertyName(node) {
	if (node?.type !== 'MemberExpression') return null
	if (!node.computed && node.property.type === 'Identifier') {
		return node.property.name
	}
	if (node.computed && node.property.type === 'Literal') {
		return typeof node.property.value === 'string' ? node.property.value : null
	}
	return null
}

function isTestModeComparison(node) {
	if (!['==', '===', '!=', '!=='].includes(node.operator)) return false
	const pairs = [
		[node.left, node.right],
		[node.right, node.left],
	]
	return pairs.some(
		([member, literal]) =>
			TEST_MODE_ENV_NAMES.has(memberPropertyName(member) ?? '') &&
			literal.type === 'Literal' &&
			literal.value === 'test',
	)
}

const noTestHooksInProductionRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Keep production code identical under tests: no *ForTests helpers and no test-runner checks.',
		},
		schema: [],
		messages: {
			testHookName:
				'Keep `{{name}}` out of production code. Hold per-isolate caches in `isolateState`/`isolateCollection` from `@kody-internal/shared/isolate-state.ts` (tests call `resetIsolateState()`), inject the dependency, or move the helper to a test-support module.',
			testRunnerCheck:
				'Production code runs the same under tests. Inject the dependency (an option or env binding) or mock it from a test-support setup file instead of checking the test runner.',
		},
	},
	createOnce(context) {
		let skip = false
		function reportName(id) {
			if (skip || id?.type !== 'Identifier') return
			if (!TEST_HOOK_NAME_PATTERN.test(id.name)) return
			context.report({
				node: id,
				messageId: 'testHookName',
				data: { name: id.name },
			})
		}
		return {
			before() {
				skip = NON_PRODUCTION_PATH_PATTERN.test(
					repoRelativePath(context.filename),
				)
			},
			FunctionDeclaration(node) {
				reportName(node.id)
			},
			VariableDeclarator(node) {
				reportName(node.id)
			},
			MethodDefinition(node) {
				reportName(node.key)
			},
			PropertyDefinition(node) {
				reportName(node.key)
			},
			MemberExpression(node) {
				if (skip) return
				if (!TEST_RUNNER_ENV_NAMES.has(memberPropertyName(node) ?? '')) return
				context.report({ node, messageId: 'testRunnerCheck' })
			},
			BinaryExpression(node) {
				if (skip || !isTestModeComparison(node)) return
				context.report({ node, messageId: 'testRunnerCheck' })
			},
		}
	},
}

const EXIT_CONDITION_TOPIC_PATTERN =
	/\b(?:legacy|compat|compatibility|back(?:wards?)?[- ]compat\w*|for now|temporar(?:y|ily) (?:fix|workaround|shim|hack|path|alias|bridge|branch|copy|redirect|lane|support))\b/i
const EXIT_CONDITION_MARKER_PATTERN = /\b(?:Remove when|Permanent):[ \t]*[^\s*]/

function commentGroups(comments, sourceText) {
	const groups = []
	for (const comment of comments) {
		const previous = groups.at(-1)?.at(-1)
		const between = previous
			? sourceText.slice(previous.range[1], comment.range[0])
			: null
		const adjacent =
			previous &&
			previous.type === 'Line' &&
			comment.type === 'Line' &&
			/^[ \t]*\r?\n[ \t]*$/.test(between)
		if (adjacent) groups.at(-1).push(comment)
		else groups.push([comment])
	}
	return groups
}

const requireExitConditionCommentRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Comments about legacy, compatibility, or temporary paths state how the path ends.',
		},
		schema: [],
		messages: {
			missingExitCondition:
				'Say how this path ends: add `Remove when: <issue or metric>` to this comment, or `Permanent: <why>` when the behavior stays. If the condition already holds, delete the path instead.',
		},
	},
	createOnce(context) {
		return {
			Program() {
				if (
					NON_PRODUCTION_PATH_PATTERN.test(repoRelativePath(context.filename))
				) {
					return
				}
				const sourceText = context.sourceCode.getText()
				const comments = context.sourceCode.getAllComments()
				for (const group of commentGroups(comments, sourceText)) {
					const text = group
						.map((comment) => comment.value)
						.join('\n')
						.replaceAll(/`[^`\n]*`/g, '')
						.replaceAll(/\s*\n[\s*]*/g, ' ')
					if (/oxlint-disable|eslint-disable/.test(text)) continue
					if (!EXIT_CONDITION_TOPIC_PATTERN.test(text)) continue
					const raw = group
						.map((comment) => comment.value)
						.join('\n')
						.replaceAll(/\s*\n[\s*]*/g, ' ')
					if (EXIT_CONDITION_MARKER_PATTERN.test(raw)) continue
					context.report({
						loc: {
							start: context.sourceCode.getLocFromIndex(group[0].range[0]),
							end: context.sourceCode.getLocFromIndex(group.at(-1).range[1]),
						},
						messageId: 'missingExitCondition',
					})
				}
			},
		}
	},
}

const ISOLATE_PROMISE_MEMO_EXEMPT_PATH_PATTERN =
	/(?:^|\/)(?:packages\/(?:cli|desktop)|packages\/worker\/client|tools)\//

function containsPromiseType(node) {
	if (!node || typeof node !== 'object') return false
	if (Array.isArray(node)) return node.some(containsPromiseType)
	if (
		node.type === 'TSTypeReference' &&
		node.typeName?.type === 'Identifier' &&
		node.typeName.name === 'Promise'
	) {
		return true
	}
	return Object.entries(node).some(
		([key, child]) => key !== 'parent' && containsPromiseType(child),
	)
}

function isPromiseValuedMapType(type) {
	return (
		type?.type === 'TSTypeReference' &&
		type.typeName?.type === 'Identifier' &&
		type.typeName.name === 'Map' &&
		containsPromiseType(
			(type.typeArguments ?? type.typeParameters)?.params?.[1],
		)
	)
}

function promiseValuedMap(init) {
	if (init?.type === 'CallExpression') {
		return init.arguments.some((argument) => promiseValuedMap(argument))
	}
	if (
		init?.type !== 'NewExpression' ||
		init.callee.type !== 'Identifier' ||
		init.callee.name !== 'Map'
	) {
		return false
	}
	const valueType = (init.typeArguments ?? init.typeParameters)?.params?.[1]
	return containsPromiseType(valueType)
}

const noIsolatePromiseMemoRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Module-scope promise memos hand later requests a promise that can never settle once its request ends.',
		},
		schema: [],
		messages: {
			isolatePromiseMemo:
				'A promise belongs to the request that created it, so a module-scope `{{name}}` wedges the isolate once that request ends. Use `isolateMemo`/`isolateMemoByKey` from `#worker/isolate-memo.ts` or `PromiseLruCache`.',
		},
	},
	createOnce(context) {
		let skip = false
		function check(declaration) {
			if (declaration?.type !== 'VariableDeclaration') return
			for (const declarator of declaration.declarations) {
				const memoType =
					declaration.kind !== 'const' &&
					containsPromiseType(declarator.id.typeAnnotation)
				const mapType =
					isPromiseValuedMapType(
						declarator.id.typeAnnotation?.typeAnnotation,
					) || promiseValuedMap(declarator.init)
				if (!memoType && !mapType) continue
				context.report({
					node: declarator,
					messageId: 'isolatePromiseMemo',
					data: { name: declarator.id.name ?? 'memo' },
				})
			}
		}
		return {
			before() {
				const relativePath = repoRelativePath(context.filename)
				skip =
					NON_PRODUCTION_PATH_PATTERN.test(relativePath) ||
					ISOLATE_PROMISE_MEMO_EXEMPT_PATH_PATTERN.test(relativePath)
			},
			Program(node) {
				if (skip) return
				for (const statement of node.body) {
					check(
						statement.type === 'ExportNamedDeclaration'
							? statement.declaration
							: statement,
					)
				}
			},
		}
	},
}

const pageReadsStartInLoaderRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'First-paint reads in Start routes must start in the loader and render through PageSection.',
		},
		schema: [],
		messages: {
			routeIsServer:
				'Do not branch page reads with `isServer` in a route. Start them in `loadPageQuery` sections and render with `PageSection`; see docs/contributing/app-performance.md.',
			routeUseQuery:
				'Start first-paint reads in `loadPageQuery` sections and render them with `PageSection`; see docs/contributing/app-performance.md.',
		},
	},
	createOnce(context) {
		let checkFile = false
		return {
			Program() {
				checkFile = PAGE_READ_ROUTE_FILE_PATTERN.test(
					repoRelativePath(context.filename),
				)
			},
			ImportDeclaration(node) {
				if (!checkFile || node.source.value !== '@tanstack/react-query') {
					return
				}
				for (const specifier of node.specifiers) {
					if (
						specifier.type === 'ImportSpecifier' &&
						specifier.imported.name === 'isServer'
					) {
						context.report({
							node: specifier,
							messageId: 'routeIsServer',
						})
					}
				}
			},
			CallExpression(node) {
				if (
					checkFile &&
					node.callee.type === 'Identifier' &&
					node.callee.name === 'useQuery'
				) {
					context.report({ node, messageId: 'routeUseQuery' })
				}
			},
		}
	},
}

const LAYOUT_TOKEN_VALUES = new Map([
	['48rem', 'layoutMaxWidths.narrow'],
	['64rem', 'layoutMaxWidths.content'],
	['72rem', 'layoutMaxWidths.extended'],
	['96rem', 'layoutMaxWidths.wide'],
	['43rem', 'articleMeasure'],
	['clamp(1.25rem, 4vw, 2.5rem)', 'pageGutter'],
])
const LAYOUT_TOKEN_SOURCE = 'packages/worker/universal/styles/tokens.ts'

const noHandCopiedLayoutTokenRule = {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Require page containers to import layout widths and gutters from the token module instead of copying the values.',
		},
		schema: [],
		messages: {
			useLayoutToken:
				"`{{value}}` is a layout token. Import `{{token}}` from '#universal/styles/tokens.ts' so the page stays aligned with the site header.",
		},
	},
	createOnce(context) {
		let skip = false
		function check(node, value) {
			if (skip) return
			const token = LAYOUT_TOKEN_VALUES.get(value.trim())
			if (!token) return
			context.report({
				node,
				messageId: 'useLayoutToken',
				data: { value: value.trim(), token },
			})
		}
		return {
			before() {
				skip =
					repoRelativePath(context.filename) === LAYOUT_TOKEN_SOURCE ||
					NON_PRODUCTION_PATH_PATTERN.test(repoRelativePath(context.filename))
			},
			Literal(node) {
				if (typeof node.value === 'string') check(node, node.value)
			},
			TemplateLiteral(node) {
				if (node.expressions.length === 0) {
					check(node, node.quasis[0]?.value.cooked ?? '')
				}
			},
		}
	},
}

const noDescribeRule = {
	meta: {
		type: 'suggestion',
		docs: {
			description:
				'Keep tests flat: one test(...) per workflow, no describe blocks.',
		},
		schema: [],
		messages: {
			flatTest:
				'Write a flat `test(...)` and put the scenario in its title instead of grouping with `describe`.',
		},
	},
	createOnce(context) {
		return {
			CallExpression(node) {
				const callee =
					node.callee.type === 'MemberExpression'
						? node.callee.object
						: node.callee
				if (callee.type !== 'Identifier' || callee.name !== 'describe') return
				context.report({ node: node.callee, messageId: 'flatTest' })
			},
		}
	},
}

const plugin = {
	meta: { name: 'kody-custom' },
	rules: {
		'enforce-import-boundaries': enforceImportBoundariesRule,
		'page-reads-start-in-loader': pageReadsStartInLoaderRule,
		'no-describe': noDescribeRule,
		'no-example-identifier': noExampleIdentifierRule,
		'no-floating-promise': noFloatingPromiseRule,
		'no-hand-copied-layout-token': noHandCopiedLayoutTokenRule,
		'no-isolate-promise-memo': noIsolatePromiseMemoRule,
		'no-inline-type-only-import': noInlineTypeOnlyImportRule,
		'no-literal-frame-src': noLiteralFrameSrcRule,
		'no-nonretryable-error-name': noNonRetryableErrorNameRule,
		'no-bare-not-found-error': noBareNotFoundErrorRule,
		'no-oversized-guide-section': noOversizedGuideSectionRule,
		'no-raw-button-style': noRawButtonStyleRule,
		'prefer-shared-button': preferSharedButtonRule,
		'prefer-spacing-tokens': preferSpacingTokensRule,
		'static-tokenami-base': staticTokenamiBaseRule,
		'no-bare-effect': noBareEffectRule,
		'no-raw-dialog': noRawDialogRule,
		'no-raw-overlay': noRawOverlayRule,
		'no-raw-table': noRawTableRule,
		'no-rounded-accent-edge': noRoundedAccentEdgeRule,
		'no-raw-form-control': noRawFormControlRule,
		'no-string-url-parsing': noStringUrlParsingRule,
		'no-swallowed-error': noSwallowedErrorRule,
		'no-tautological-absence': noTautologicalAbsenceRule,
		'no-test-hooks-in-production': noTestHooksInProductionRule,
		'require-exit-condition-comment': requireExitConditionCommentRule,
		'require-outbound-deadline': requireOutboundDeadlineRule,
		'no-direct-queue-settlement': noDirectQueueSettlementRule,
		'prefer-loader-data-types': preferLoaderDataTypesRule,
		'user-meter-budget-check-via-helper': userMeterBudgetCheckViaHelperRule,
	},
}

export default plugin
