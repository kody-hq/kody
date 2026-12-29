/** Hydrate only inside the calling isolate. Functions cannot cross the JSON bridge. */
export const mintedClientSource = `
function __kodyMintedClient(handle, send, placement = {kind: 'bearer'}) {
  if (handle?.kind !== 'sealed-token' || typeof handle.token !== 'string' ||
      !handle.token.startsWith('kody-sealed.')) {
    throw new Error('The token issuer did not return a sealed credential.');
  }
  const envelope = JSON.stringify({ handle, placement });
  return Object.freeze({
    __proto__: null,
    async fetch(input, init) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (headers.has('authorization') || headers.has('x-kody-credential-client')) {
        throw new Error('A minted credential client supplies its own authorization.');
      }
      headers.set('x-kody-credential-client', envelope);
      return await send(input, { ...init, headers, redirect: 'manual' });
    },
  });
}
async function __kodyMintJwt(input, call, send) {
  if (input?.tokenFormat !== 'client') {
    const result = await call(input);
    if (result?.jwt) console.warn("Sealed JWT strings are deprecated. Use tokenFormat: 'client' and client.fetch().");
    return result;
  }
  const {placement, ...args} = input;
  const signed = await call(args);
  if (typeof signed?.fetch === 'function') return signed;
  if (signed.warning) console.warn(signed.warning);
  return __kodyMintedClient(signed.jwt_handle, send, placement);
}
async function __kodyLocalGrant(input, call, send) {
  if (input?.tokenFormat === 'client') {
    const grant = await call(input);
    return __kodyMintedClient(grant.access_token, send);
  }
  const grant = await call(input);
  if (typeof grant?.access_token === 'string' && grant.access_token.startsWith('{{integration-token:kody-sealed.')) {
    console.warn("Sealed token strings are deprecated. Use tokenFormat: 'client' and client.fetch().");
  }
  return grant;
}
`
