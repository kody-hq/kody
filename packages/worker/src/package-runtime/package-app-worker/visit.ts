import * as workers from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { config, platform } from "./config.ts";
import {
  jsonParseCaptured,
  objectFreezeCaptured,
  reflectApplyCaptured,
  stringStartsWithCaptured,
} from "./intrinsics.ts";

type WaitUntil = (work: unknown) => void;

/**
 * The request's visit ticket and its waitUntil. Scoped to the request by
 * AsyncLocalStorage; never module state another request could read.
 */
export const visitStorage = new AsyncLocalStorage<{
  ticket: string | null;
  waitUntil: WaitUntil;
}>();

const identityOnlyOrgSlug = config.identityOnlyOrgSlug;

export function packageAppWaitUntil(work: unknown) {
  const waitUntil =
    visitStorage.getStore()?.waitUntil ??
    (workers as unknown as { waitUntil: WaitUntil }).waitUntil;
  return waitUntil(work);
}

export function currentVisitTicket(): string | null {
  try {
    return visitStorage.getStore()?.ticket ?? null;
  } catch {
    return null;
  }
}

// An anonymous ticket only scopes credential clients to this request; it
// names nobody, so the identity-only shortcut below still applies.
export function ticketNamesVisitor(ticket: unknown) {
  if (typeof ticket !== "string" || !ticket) return false;
  try {
    return !reflectApplyCaptured(stringStartsWithCaptured, ticket, [
      platform.anonymousVisitTicketPrefix,
    ]);
  } catch {
    return true;
  }
}

export function readVisitTicket(request: Request): string | null {
  try {
    const ticket = request?.headers?.get(platform.visitTicketHeaderName);
    return typeof ticket === "string" && ticket ? ticket : null;
  } catch {
    return null;
  }
}

export type IdentityOnlyVisitor = Readonly<{
  user_id: string;
  username: string;
  email: string;
  display_name: string;
  org: Readonly<{ slug: string }>;
  profile: Readonly<{ id: string; name: string }> | null;
  scopes: Array<string>;
}>;

type VisitorHeader = {
  userId?: unknown;
  username?: unknown;
  profile?: { id?: unknown; name?: unknown } | null;
  scopes?: unknown;
};

// An anonymous build serves signed-in people who cannot run the app as
// anonymous visitors. The platform names them in the visitor header (inbound
// X-Kody-* headers are stripped before it is set), so metaGetCurrentUser can
// say who is visiting. That answer is the only thing the header changes: it
// grants no storage, credentials, or capability. A ticket that names a
// visitor means they act as themselves; skip this shortcut.
export function readIdentityOnlyVisitor(request: Request) {
  if (identityOnlyOrgSlug === null) return null;
  let raw = null;
  try {
    raw = request?.headers?.get(platform.visitorHeaderName) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return identityOnlyVisitor(jsonParseCaptured(raw));
  } catch {
    return null;
  }
}

export function identityOnlyVisitor(
  parsed: VisitorHeader | null | undefined,
): IdentityOnlyVisitor | null {
  if (identityOnlyOrgSlug === null) return null;
  if (
    !parsed ||
    typeof parsed.userId !== "string" ||
    !parsed.userId ||
    typeof parsed.username !== "string"
  ) {
    return null;
  }
  return objectFreezeCaptured({
    user_id: parsed.userId,
    username: parsed.username,
    email: "",
    display_name: parsed.username,
    org: objectFreezeCaptured({ slug: identityOnlyOrgSlug }),
    profile:
      parsed.profile &&
      typeof parsed.profile.id === "string" &&
      typeof parsed.profile.name === "string"
        ? objectFreezeCaptured({
            id: parsed.profile.id,
            name: parsed.profile.name,
          })
        : null,
    scopes: Array.isArray(parsed.scopes)
      ? parsed.scopes.filter((scope) => typeof scope === "string")
      : [],
  });
}

export function hasScope(request: Request, scope: unknown) {
  if (typeof scope !== "string") return false;
  try {
    const raw = request?.headers?.get(platform.visitorHeaderName);
    if (!raw) return false;
    const visitor = jsonParseCaptured(raw) as VisitorHeader | null;
    return (
      typeof visitor?.userId === "string" &&
      visitor.userId.length > 0 &&
      Array.isArray(visitor.scopes) &&
      visitor.scopes.includes(scope)
    );
  } catch {
    return false;
  }
}

export function identityOnlyAnswer(
  identity: IdentityOnlyVisitor | null,
  name: unknown,
) {
  if (!identity || name !== "metaGetCurrentUser") return null;
  return {
    user_id: identity.user_id,
    username: identity.username,
    email: identity.email,
    display_name: identity.display_name,
    org: { slug: identity.org.slug },
    profile: identity.profile
      ? { id: identity.profile.id, name: identity.profile.name }
      : null,
    scopes: identity.scopes,
  };
}
