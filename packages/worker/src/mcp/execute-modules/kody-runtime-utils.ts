import { mintedClientSource } from '@kody-internal/shared/minted-client-source.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { kodyCallDispatcherName } from '#worker/kody-evaluate-bindings.ts'
import { parseSecretNameOrPlaceholder } from '#worker/secrets/placeholders.ts'
import {
	assertIntegrationHostAllowed,
	IntegrationHostNotAllowedError,
} from '#worker/integrations/integration-host-allowlist.ts'
import {
	isHtmlAuthFailureResponse,
	matchesJsonAuthFailureRule,
	type AuthFailureDetectionRule,
	type JsonAuthFailureRule,
} from '#worker/integrations/auth-failure-detection-match.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { builtInOAuthHostsGuidance } from '#universal/credential-host-link.ts'
import {
	oauthGrantHeaderName,
	oauthGrantLegacyMode,
	oauthGrantSealingUnavailable,
	oauthGrantStructuredMode,
} from '#mcp/oauth-grant-response.ts'

export {
	IntegrationHostNotAllowedError,
	type AuthFailureDetectionRule,
	type JsonAuthFailureRule,
}

type CapabilityResult = unknown
type SecretScope = 'session' | 'package' | 'user'

export type CapabilityArgs = Record<string, unknown>

export type KodyNamespace = Record<
	string,
	(args: CapabilityArgs) => Promise<CapabilityResult>
>

/** Non-secret config the host returns for `createAuthenticatedFetch`. */
export type IntegrationConfig = {
	name: string
	apiBaseUrl?: string | null
	requiredHosts?: Array<string>
	editHostsHref?: string | null
	authFailureDetection?: AuthFailureDetectionRule | null
}

/**
 * Host-side, runtime-only config read: the run org's connection by name,
 * else the actor's own personal connection granted to the run org (the
 * set the integration-token gateway resolves). Not a public capability.
 */
export const INTEGRATION_RUNTIME_CONFIG_TOOL_NAME =
	'__kodyIntegrationRuntimeConfig'

export type ExecuteRequestInput = string | URL | Request

export type BasicAuthSecretHeaderInput = {
	usernameSecret: string
	passwordSecret: string
	scope?: SecretScope | null
}

export type OAuthClientCredentialsInput = {
	tokenUrl: string | URL
	clientIdSecret: string
	clientSecretSecret: string
	scope?: SecretScope | null
	authStyle?: 'basic'
	tokenFormat?: 'legacy' | 'structured' | 'client'
	grantType?: string
	body?: Record<string, string>
	headers?: Record<string, string>
}

export const secretHeaders = {
	basic(input: BasicAuthSecretHeaderInput) {
		const username = parseSecretNameOrPlaceholder(
			input.usernameSecret,
			'usernameSecret',
		)
		const password = parseSecretNameOrPlaceholder(
			input.passwordSecret,
			'passwordSecret',
		)
		return buildBasicAuthSecretPlaceholder({
			usernameSecret: username.name,
			passwordSecret: password.name,
			scope: resolveBasicAuthSecretScope({
				explicitScope: input.scope,
				usernameScope: username.scope,
				passwordScope: password.scope,
			}),
		})
	},
}

const EXECUTE_HELPER_CAPABILITY_NAMES = [
	INTEGRATION_RUNTIME_CONFIG_TOOL_NAME,
	'integrationTokenRefresh',
] as const

/**
 * What host-side `createAuthenticatedFetch` needs from origin: the non-secret
 * config read and the token refresh. Both act as one package stamp fixed when
 * the authority is built (`createHostIntegrationAuthority`), so a refresh can
 * never run as a different package than the request it retries (#4889).
 */
export type HostIntegrationAuthority = {
	readConfig: (providerName: string) => Promise<IntegrationConfig | null>
	refresh: (providerName: string) => Promise<{ ok: true; refreshed: boolean }>
}

async function refreshIntegrationTokensHostSide(
	authority: HostIntegrationAuthority,
	providerName: string,
) {
	const result = await authority.refresh(providerName)
	if (result?.ok !== true) {
		throw new Error(
			`Host-side token refresh for integration "${providerName}" did not succeed.`,
		)
	}
	return result.refreshed !== false
}

export async function createAuthenticatedFetch(
	authority: HostIntegrationAuthority,
	providerName: string,
	options?: {
		/**
		 * Outbound fetch implementation. Cloud / package-app sandboxes omit this
		 * so ambient `fetch` hits the fetch gateway. CapabilityProxy local
		 * execute passes `executeGatewayFetch` so placeholders expand on origin
		 * and long-lived OAuth tokens never enter local workerd.
		 */
		fetch?: typeof globalThis.fetch
		inspectJsonAuthFailure?: typeof inspectJsonAuthFailure
	},
): Promise<
	(input: ExecuteRequestInput, init?: RequestInit) => Promise<Response>
> {
	const integration = await authority.readConfig(providerName)
	if (!integration) {
		throw new McpCallerError(`Integration "${providerName}" was not found.`)
	}
	const doFetch = options?.fetch ?? fetch

	// Both lanes refresh host-side (integrationTokenRefresh) and retry with
	// a placeholder header the gateway resolves to the fresh token, so the
	// raw token never enters the sandbox. The user lane enforces each
	// secret's allowed_hosts against the token URL host-side — the same
	// containment the gateway applied when this refresh ran in-sandbox.
	// Null when the connection has nothing to refresh (non-expiring grant);
	// retrying with the same token would only repeat the failure.
	const retryAuthorizationHeader = async () => {
		const refreshed = await refreshIntegrationTokensHostSide(
			authority,
			providerName,
		)
		return refreshed
			? buildAccessTokenAuthorizationHeader(providerName, integration)
			: null
	}

	return async (input: ExecuteRequestInput, init?: RequestInit) => {
		const resolvedUrl = resolveRequestUrl(input, integration)
		assertIntegrationHostAllowed(providerName, integration, resolvedUrl)

		const request = new Request(resolvedUrl, init)
		const retryRequest: Request = request.clone() as Request
		let response: Response
		try {
			response = await doFetch(
				createBearerRequest(
					request,
					buildAccessTokenAuthorizationHeader(providerName, integration),
				),
			)
		} catch (error) {
			if (!isMissingAccessTokenSecretError(error, providerName)) throw error
			const retryAuthorization = await retryAuthorizationHeader()
			if (!retryAuthorization) throw error
			return doFetch(createBearerRequest(retryRequest, retryAuthorization))
		}
		const inspected = await inspectAuthResponse(
			response,
			integration,
			options?.inspectJsonAuthFailure,
		)
		response = inspected.response
		if (!inspected.authFailure) {
			return response
		}

		const retryAuthorization = await retryAuthorizationHeader()
		if (!retryAuthorization) return response
		await response.body?.cancel()
		return doFetch(createBearerRequest(retryRequest, retryAuthorization))
	}
}

/**
 * Detect auth failures that should trigger host-side refresh and retry.
 * Always treats HTTP 401 as an auth failure. When the integration declares an
 * authFailureDetection rule, also checks HTML response hosts and JSON body
 * rules. Clones before reading JSON so non-auth bodies stay intact on the
 * original response.
 */
async function inspectAuthResponse(
	response: Response,
	integration: IntegrationConfig,
	inspectJson = inspectJsonAuthFailure,
) {
	if (response.status === 401) return { response, authFailure: true }
	const rule = integration.authFailureDetection
	if (!rule) return { response, authFailure: false }
	const contentType = response.headers.get('content-type') ?? ''
	if (
		rule.htmlResponseHosts &&
		isHtmlAuthFailureResponse(response, contentType, rule.htmlResponseHosts)
	) {
		return { response, authFailure: true }
	}
	if (rule.json && contentType.toLowerCase().includes('application/json')) {
		return inspectJson(response, rule.json)
	}
	return { response, authFailure: false }
}

// Transfer the stream before cloning it so the retained branch and parsed
// JSON live together. The retry and all outbound authority stay on origin.
export async function inspectJsonAuthFailure(
	response: Response,
	rule: JsonAuthFailureRule,
) {
	try {
		const body = (await response.clone().json()) as unknown
		return {
			response,
			authFailure: matchesJsonAuthFailureRule(body, rule),
		}
	} catch (error) {
		reportHandledError('response-indicates-auth-failure-json-parse', error)
	}
	return { response, authFailure: false }
}

export async function oauthClientCredentials(
	input: OAuthClientCredentialsInput,
	options?: {
		/**
		 * Outbound fetch implementation. Cloud / package-app sandboxes omit this
		 * so ambient `fetch` hits the fetch gateway. CapabilityProxy local
		 * execute passes `executeGatewayFetch` so secret placeholders expand on
		 * origin and secret values never enter local workerd.
		 */
		fetch?: typeof globalThis.fetch
	},
): Promise<Record<string, unknown>> {
	const authStyle = (input.authStyle ?? 'basic') as string
	if (authStyle !== 'basic') {
		throw new Error(
			`Unsupported OAuth client_credentials authStyle "${authStyle}".`,
		)
	}
	if (
		input.tokenFormat !== undefined &&
		input.tokenFormat !== 'legacy' &&
		input.tokenFormat !== 'structured' &&
		input.tokenFormat !== 'client'
	) {
		throw new Error(
			'OAuth client_credentials tokenFormat must be "legacy", "structured" or "client".',
		)
	}
	const body = new URLSearchParams(input.body ?? {})
	body.set('grant_type', input.grantType ?? 'client_credentials')
	const headers = new Headers(input.headers)
	if (!headers.has('Accept')) {
		headers.set('Accept', 'application/json')
	}
	headers.set('Content-Type', 'application/x-www-form-urlencoded')
	const grantMode =
		input.tokenFormat === 'structured' || input.tokenFormat === 'client'
			? oauthGrantStructuredMode
			: oauthGrantLegacyMode
	headers.set(oauthGrantHeaderName, grantMode)
	headers.set(
		'x-kody-token-helper',
		input.tokenFormat === 'client' ? 'client' : 'oauth',
	)
	headers.set(
		'Authorization',
		secretHeaders.basic({
			usernameSecret: input.clientIdSecret,
			passwordSecret: input.clientSecretSecret,
			scope: input.scope,
		}),
	)
	const doFetch = options?.fetch ?? fetch
	const response = await doFetch(input.tokenUrl, {
		method: 'POST',
		headers,
		body: body.toString(),
	})
	if (!response.ok) {
		throw new Error(
			`OAuth client_credentials request failed with HTTP ${response.status}.`,
		)
	}
	if (response.headers.get(oauthGrantHeaderName) !== grantMode) {
		throw new Error(oauthGrantSealingUnavailable)
	}
	const payload = (await response.json()) as unknown
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		throw new Error('OAuth client_credentials response was not a JSON object.')
	}
	// The fetch gateway sealed access_token and refresh_token (ADR 0068).
	return payload as Record<string, unknown>
}

function buildAccessTokenAuthorizationHeader(
	providerName: string,
	_integration: IntegrationConfig,
) {
	const name = providerName.trim()
	if (!name) {
		throw new Error('Integration name is required.')
	}
	return `Bearer {{integration-token:${name}}}`
}

function createBearerRequest(request: Request, authorization: string) {
	const headers = new Headers(request.headers)
	headers.set('Authorization', authorization)
	return new Request(request, { headers })
}

function isMissingAccessTokenSecretError(error: unknown, providerName: string) {
	return (
		error instanceof Error &&
		error.message ===
			`Integration "${providerName}" does not have a stored access token.`
	)
}

function buildBasicAuthSecretPlaceholder(input: {
	usernameSecret: string
	passwordSecret: string
	scope?: SecretScope | null
}) {
	return input.scope
		? `{{secret-basic:username=${input.usernameSecret},password=${input.passwordSecret}|scope=${input.scope}}}`
		: `{{secret-basic:username=${input.usernameSecret},password=${input.passwordSecret}}}`
}

function normalizeOptionalSecretScope(scope: SecretScope | null | undefined) {
	if (scope == null) return null
	if (scope === 'package' || scope === 'session' || scope === 'user')
		return scope
	throw new Error(`Unsupported secret scope "${scope}".`)
}

function resolveBasicAuthSecretScope(input: {
	explicitScope: SecretScope | null | undefined
	usernameScope: SecretScope | null
	passwordScope: SecretScope | null
}) {
	const explicit = normalizeOptionalSecretScope(input.explicitScope)
	if (explicit != null) return explicit
	const { usernameScope, passwordScope } = input
	if (usernameScope == null) return passwordScope
	if (passwordScope == null) return usernameScope
	if (usernameScope !== passwordScope) {
		throw new Error(
			'usernameSecret and passwordSecret opaque refs disagree on scope. Pass scope explicitly or use matching refs.',
		)
	}
	return usernameScope
}

function resolveRequestUrl(
	input: ExecuteRequestInput,
	integration: IntegrationConfig,
) {
	if (typeof input === 'string' && input.startsWith('/')) {
		return resolveRelativeUrl(input, integration)
	}
	if (input instanceof URL) return input
	if (typeof input === 'string') return input
	if (input instanceof Request) {
		const relativePath = getRelativePathFromRequest(input, integration)
		if (relativePath) {
			return new Request(resolveRelativeUrl(relativePath, integration), input)
		}
	}
	return input
}

function getRelativePathFromRequest(
	input: Request,
	integration: IntegrationConfig,
): string | null {
	const requestUrl = new URL(input.url)
	if (isUnderApiBaseUrl(requestUrl, integration)) return null
	const runtimeOrigin = getRuntimeOrigin()
	if (!runtimeOrigin || requestUrl.origin !== runtimeOrigin) {
		return null
	}
	return `${requestUrl.pathname}${requestUrl.search}${requestUrl.hash}`
}

function getRuntimeOrigin() {
	const runtimeLocation = (
		globalThis as typeof globalThis & {
			location?: { origin?: string | null }
		}
	).location
	const origin = runtimeLocation?.origin ?? null
	return typeof origin === 'string' && origin.length > 0 ? origin : null
}

function isUnderApiBaseUrl(url: URL, integration: IntegrationConfig) {
	if (!integration.apiBaseUrl) return false
	const base = new URL(integration.apiBaseUrl)
	if (url.origin !== base.origin) return false
	const basePath = base.pathname.replace(/\/+$/, '')
	return (
		!basePath ||
		url.pathname === basePath ||
		url.pathname.startsWith(`${basePath}/`)
	)
}

function getNormalizedApiBaseUrl(integration: IntegrationConfig) {
	if (!integration.apiBaseUrl) return null
	return integration.apiBaseUrl.endsWith('/')
		? integration.apiBaseUrl.slice(0, -1)
		: integration.apiBaseUrl
}

export function resolveRelativeUrl(
	pathname: string,
	integration: IntegrationConfig,
) {
	const normalizedBase = getNormalizedApiBaseUrl(integration)
	if (!normalizedBase) {
		throw new Error(
			`Integration "${integration.name}" does not define apiBaseUrl for relative requests.`,
		)
	}
	return new URL(`${normalizedBase}${pathname}`)
}

export function getExecuteHelperCapabilityNames() {
	return [...EXECUTE_HELPER_CAPABILITY_NAMES]
}

export function createExecuteHelperPrelude() {
	return `
${mintedClientSource}
const __kodyOauthEditHostsHint = (href) => href === null ? ${JSON.stringify(builtInOAuthHostsGuidance)} : href ? 'Open Edit hosts for this OAuth connection: ' + href : 'In Credentials, open this OAuth connection and select Edit hosts.';
class IntegrationHostNotAllowedError extends Error {
  constructor(integrationName, disallowedHost, editHostsHref) {
    super(
      \`Integration "\${integrationName}" does not allow requests to host "\${disallowedHost}". \` +
        __kodyOauthEditHostsHint(editHostsHref)
    );
    this.name = 'IntegrationHostNotAllowedError';
    this.integrationName = integrationName;
    this.disallowedHost = disallowedHost;
  }
}
const __kodyGetIntegrationAllowedHosts = (integration) => {
  const hosts = new Set();
  if (integration.requiredHosts) {
    for (const host of integration.requiredHosts) {
      const normalized = host.trim().toLowerCase();
      if (normalized) hosts.add(normalized);
    }
  }
  if (integration.apiBaseUrl) {
    const apiHost = new URL(integration.apiBaseUrl).hostname.trim().toLowerCase();
    if (apiHost) hosts.add(apiHost);
  }
  return Array.from(hosts);
};
const __kodyAssertIntegrationHostAllowed = (integrationName, integration, url) => {
  let resolvedUrl;
  if (typeof url === 'string') {
    if (url.startsWith('//')) {
      resolvedUrl = \`https:\${url}\`;
    } else if (url.startsWith('/')) {
      return;
    } else {
      resolvedUrl = url;
    }
  } else if (url instanceof URL) {
    resolvedUrl = url.href;
  } else if (url instanceof Request) {
    resolvedUrl = url.url;
  } else {
    return;
  }
  let requestHost;
  try {
    requestHost = new URL(resolvedUrl).hostname.trim().toLowerCase();
  } catch {
    return;
  }
  if (!requestHost) return;
  const allowedHosts = __kodyGetIntegrationAllowedHosts(integration);
  if (allowedHosts.length === 0) {
    throw new Error(
      \`Integration "\${integrationName}" has no allowed hosts configured (requiredHosts and apiBaseUrl are both empty). \` +
        __kodyOauthEditHostsHint(integration.editHostsHref)
    );
  }
  if (!allowedHosts.includes(requestHost)) {
    throw new IntegrationHostNotAllowedError(integrationName, requestHost, integration.editHostsHref);
  }
};
const __kodyBuildAccessTokenAuthorizationHeader = (providerName, _integration) => {
  const name = String(providerName ?? '').trim();
  if (!name) {
    throw new Error('Integration name is required.');
  }
  return \`Bearer {{integration-token:\${name}}}\`;
};
const __kodyCreateBearerRequest = (request, authorization) => {
  const headers = new Headers(request.headers);
  headers.set('Authorization', authorization);
  return new Request(request, { headers });
};
const __kodyIsMissingAccessTokenSecretError = (error, providerName) => {
  return (
    error instanceof Error &&
    error.message ===
      \`Integration "\${providerName}" does not have a stored access token.\`
  );
};
const __kodyParseSecretNameOrPlaceholder = (value, fieldName) => {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) {
    throw new Error(
      \`\${fieldName} is required.\`,
    );
  }
  if (trimmed.startsWith('{{') && trimmed.endsWith('}}')) {
    const match = /^\\{\\{secret:([a-zA-Z0-9._-]+)(?:\\|scope=(session|package|user))?\\}}$/.exec(trimmed);
    if (!match) {
      throw new Error(
        \`\${fieldName} must be a saved secret name or a single {{secret:…}} opaque ref.\`,
      );
    }
    const scope = match[2];
    return {
      name: match[1],
      scope:
        scope === 'package' || scope === 'session' || scope === 'user'
          ? scope
          : null,
    };
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    throw new Error(
      \`\${fieldName} must be a saved secret name using letters, numbers, dots, underscores, or hyphens, or a single {{secret:…}} opaque ref.\`,
    );
  }
  return { name: trimmed, scope: null };
};
const __kodyNormalizeOptionalSecretScope = (scope) => {
  if (scope == null) return null;
  if (scope === 'package' || scope === 'session' || scope === 'user') return scope;
  throw new Error(\`Unsupported secret scope "\${scope}".\`);
};
const __kodyResolveBasicAuthSecretScope = (input) => {
  const explicit = __kodyNormalizeOptionalSecretScope(input.explicitScope);
  if (explicit != null) return explicit;
  const usernameScope = input.usernameScope;
  const passwordScope = input.passwordScope;
  if (usernameScope == null) return passwordScope;
  if (passwordScope == null) return usernameScope;
  if (usernameScope !== passwordScope) {
    throw new Error(
      'usernameSecret and passwordSecret opaque refs disagree on scope. Pass scope explicitly or use matching refs.',
    );
  }
  return usernameScope;
};
const __kodyBuildBasicAuthSecretPlaceholder = (input) => {
  const username = __kodyParseSecretNameOrPlaceholder(input.usernameSecret, 'usernameSecret');
  const password = __kodyParseSecretNameOrPlaceholder(input.passwordSecret, 'passwordSecret');
  const scope = __kodyResolveBasicAuthSecretScope({
    explicitScope: input.scope,
    usernameScope: username.scope,
    passwordScope: password.scope,
  });
  return scope
    ? \`{{secret-basic:username=\${username.name},password=\${password.name}|scope=\${scope}}}\`
    : \`{{secret-basic:username=\${username.name},password=\${password.name}}}\`;
};
const secretHeaders = {
  basic(input) {
    return __kodyBuildBasicAuthSecretPlaceholder(input);
  },
};
const __kodyReadIntegrationConfig = async (providerName) => {
  const result = await ${kodyCallDispatcherName}(${JSON.stringify(INTEGRATION_RUNTIME_CONFIG_TOOL_NAME)}, { name: providerName });
  const integration = result?.integration ?? null;
  if (!integration) {
    throw new Error(\`Integration "\${providerName}" was not found.\`);
  }
  return integration;
};
const __kodyGetNormalizedApiBaseUrl = (integration) => {
  if (!integration.apiBaseUrl) return null;
  return integration.apiBaseUrl.endsWith('/')
    ? integration.apiBaseUrl.slice(0, -1)
    : integration.apiBaseUrl;
};
const __kodyGetRuntimeOrigin = () => {
  const origin = globalThis.location?.origin ?? null;
  return typeof origin === 'string' && origin.length > 0 ? origin : null;
};
const __kodyResolveRelativeUrl = (pathname, integration) => {
  const normalizedBase = __kodyGetNormalizedApiBaseUrl(integration);
  if (!normalizedBase) {
    throw new Error(
      \`Integration "\${integration.name}" does not define apiBaseUrl for relative requests.\`,
    );
  }
  return new URL(\`\${normalizedBase}\${pathname}\`);
};
const __kodyIsUnderApiBaseUrl = (url, integration) => {
  if (!integration.apiBaseUrl) return false;
  const base = new URL(integration.apiBaseUrl);
  if (url.origin !== base.origin) return false;
  const basePath = base.pathname.replace(/\\/+$/, '');
  return (
    !basePath ||
    url.pathname === basePath ||
    url.pathname.startsWith(\`\${basePath}/\`)
  );
};
const __kodyGetRelativePathFromRequest = (input, integration) => {
  const requestUrl = new URL(input.url);
  if (__kodyIsUnderApiBaseUrl(requestUrl, integration)) return null;
  const runtimeOrigin = __kodyGetRuntimeOrigin();
  if (!runtimeOrigin || requestUrl.origin !== runtimeOrigin) {
    return null;
  }
  return \`\${requestUrl.pathname}\${requestUrl.search}\${requestUrl.hash}\`;
};
const __kodyResolveRequestUrl = (input, integration) => {
  if (typeof input === 'string' && input.startsWith('/')) {
    return __kodyResolveRelativeUrl(input, integration);
  }
  if (input instanceof URL) return input;
  if (typeof input === 'string') return input;
  if (input instanceof Request) {
    const relativePath = __kodyGetRelativePathFromRequest(input, integration);
    if (relativePath) {
      return new Request(__kodyResolveRelativeUrl(relativePath, integration), input);
    }
  }
  return input;
};
const __kodyRefreshIntegrationTokensHostSide = async (providerName) => {
  const result = await ${kodyCallDispatcherName}('integrationTokenRefresh', { name: providerName });
  if (result?.ok !== true) {
    throw new Error(
      \`Host-side token refresh for integration "\${providerName}" did not succeed.\`,
    );
  }
  return result.refreshed !== false;
};
const __kodyCreateAuthenticatedFetch = async (providerName) => {
  const integration = await __kodyReadIntegrationConfig(providerName);
  // Both lanes refresh host-side and retry with a placeholder header the
  // gateway resolves to the fresh token, so the raw token never enters the
  // sandbox.
  const retryAuthorizationHeader = async () => {
    const refreshed = await __kodyRefreshIntegrationTokensHostSide(providerName);
    return refreshed
      ? __kodyBuildAccessTokenAuthorizationHeader(providerName, integration)
      : null;
  };
  return async (input, init) => {
    const resolvedUrl = __kodyResolveRequestUrl(input, integration);
    __kodyAssertIntegrationHostAllowed(providerName, integration, resolvedUrl);
    const request = new Request(resolvedUrl, init);
    const retryRequest = request.clone();
    let response;
    try {
      response = await fetch(
        __kodyCreateBearerRequest(
          request,
          __kodyBuildAccessTokenAuthorizationHeader(providerName, integration),
        ),
      );
    } catch (error) {
      if (!__kodyIsMissingAccessTokenSecretError(error, providerName)) throw error;
      const retryAuthorization = await retryAuthorizationHeader();
      if (!retryAuthorization) throw error;
      return fetch(__kodyCreateBearerRequest(retryRequest, retryAuthorization));
    }
    if (!(await __kodyResponseIndicatesAuthFailure(response, integration))) {
      return response;
    }
    const retryAuthorization = await retryAuthorizationHeader();
    if (!retryAuthorization) return response;
    await response.body?.cancel();
    return fetch(__kodyCreateBearerRequest(retryRequest, retryAuthorization));
  };
};
const __kodyMatchesJsonAuthFailureRule = (body, rule) => {
  if (!rule || !body || typeof body !== 'object' || Array.isArray(body)) return false;
  let hasCondition = false;
  if (rule.equals && typeof rule.equals === 'object' && !Array.isArray(rule.equals)) {
    for (const [key, expected] of Object.entries(rule.equals)) {
      hasCondition = true;
      if (!Object.hasOwn(body, key) || body[key] !== expected) return false;
    }
  }
  if (
    typeof rule.field === 'string' &&
    rule.field.length > 0 &&
    Array.isArray(rule.values) &&
    rule.values.length > 0
  ) {
    hasCondition = true;
    if (!Object.hasOwn(body, rule.field)) return false;
    const actual = body[rule.field];
    if (typeof actual !== 'string' || !rule.values.includes(actual)) return false;
  }
  return hasCondition;
};
const __kodyIsHtmlAuthFailureResponse = (response, contentType, hosts) => {
  if (!Array.isArray(hosts) || hosts.length === 0) return false;
  if (!String(contentType).toLowerCase().includes('text/html')) return false;
  let responseHost;
  try {
    responseHost = new URL(response.url).hostname.trim().toLowerCase();
  } catch {
    return false;
  }
  if (!responseHost) return false;
  return hosts.some((host) => String(host ?? '').trim().toLowerCase() === responseHost);
};
const __kodyResponseIndicatesAuthFailure = async (response, integration) => {
  if (response.status === 401) return true;
  const rule = integration?.authFailureDetection;
  if (!rule || typeof rule !== 'object') return false;
  const contentType = response.headers.get('content-type') ?? '';
  if (__kodyIsHtmlAuthFailureResponse(response, contentType, rule.htmlResponseHosts)) return true;
  if (!rule.json || !contentType.toLowerCase().includes('application/json')) return false;
  try {
    const body = await response.clone().json();
    return __kodyMatchesJsonAuthFailureRule(body, rule.json);
  } catch {
    return false;
  }
};
const __kodyOauthClientCredentials = async (input) => {
  const authStyle = input.authStyle ?? 'basic';
  if (authStyle !== 'basic') {
    throw new Error(\`Unsupported OAuth client_credentials authStyle "\${authStyle}".\`);
  }
  if (input.tokenFormat !== undefined && input.tokenFormat !== 'legacy' && input.tokenFormat !== 'structured' && input.tokenFormat !== 'client') {
    throw new Error('OAuth client_credentials tokenFormat must be "legacy", "structured" or "client".');
  }
  const body = new URLSearchParams(input.body ?? {});
  body.set('grant_type', input.grantType ?? 'client_credentials');
  const headers = new Headers(input.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  headers.set('Content-Type', 'application/x-www-form-urlencoded');
  const grantMode = input.tokenFormat === 'structured' || input.tokenFormat === 'client'
    ? ${JSON.stringify(oauthGrantStructuredMode)}
    : ${JSON.stringify(oauthGrantLegacyMode)};
  headers.set(${JSON.stringify(oauthGrantHeaderName)}, grantMode);
  headers.set('x-kody-token-helper',input.tokenFormat==='client'?'client':'oauth');
  headers.set(
    'Authorization',
    secretHeaders.basic({
      usernameSecret: input.clientIdSecret,
      passwordSecret: input.clientSecretSecret,
      scope: input.scope,
    }),
  );
  const response = await fetch(input.tokenUrl, {
    method: 'POST',
    headers,
    body: body.toString(),
  });
  if (!response.ok) {
    throw new Error(
      \`OAuth client_credentials request failed with HTTP \${response.status}.\`,
    );
  }
  if (response.headers.get(${JSON.stringify(oauthGrantHeaderName)}) !== grantMode) {
    throw new Error(${JSON.stringify(oauthGrantSealingUnavailable)});
  }
  const payload = await response.json();
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('OAuth client_credentials response was not a JSON object.');
  }
  // The fetch gateway sealed access_token and refresh_token (ADR 0068).
  return input.tokenFormat === 'client'
    ? __kodyMintedClient(payload.access_token, fetch)
    : payload;
};
const createAuthenticatedFetch = async (providerName) =>
  __kodyCreateAuthenticatedFetch(providerName);
const oauthClientCredentials = async (input) =>
  __kodyOauthClientCredentials(input);
`.trim()
}
