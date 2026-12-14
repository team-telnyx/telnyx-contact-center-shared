import { randomUUID } from 'node:crypto';
import { errors } from 'oidc-provider';

const httpsCallback = /^https:\/\/[a-zA-Z0-9.:[\]-]+(?:[/?]|$)/;
const loopbackCallback = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?]|$)/i;

function callback(value) {
  const url = typeof value === 'string' && value.length <= 2048 && URL.parse(value);
  // Only accept unambiguous ASCII authorities. The original string is registered
  // verbatim, including its path, trailing slash and any query parameters.
  if (!url || /[\s\\#*\p{Cc}\p{Cf}]/u.test(value) || !(httpsCallback.test(value) || loopbackCallback.test(value))) {
    throw new errors.InvalidClientMetadata('redirect_uris must use HTTPS or HTTP on loopback');
  }
  return url;
}

export function clientRegistration() {
  let resetAt = 0,
    registrations = 0;
  return {
    enabled: true,
    issueRegistrationAccessToken: false,
    idFactory(ctx) {
      const {
        redirect_uris: uris,
        token_endpoint_auth_method: method = 'client_secret_basic',
        grant_types: grants = ['authorization_code'],
        response_types: responses = ['code'],
      } = ctx.oidc.body;
      if (!Array.isArray(uris) || !uris.length || uris.length > 8)
        throw new errors.InvalidClientMetadata('redirect_uris must contain one to eight callbacks');
      const urls = uris.map(callback);
      if (
        !['none', 'client_secret_basic', 'client_secret_post'].includes(method) ||
        !Array.isArray(grants) ||
        grants.length > 2 ||
        !grants.includes('authorization_code') ||
        !grants.every((g) => ['authorization_code', 'refresh_token'].includes(g)) ||
        !Array.isArray(responses) ||
        responses.length !== 1 ||
        responses[0] !== 'code'
      )
        throw new errors.InvalidClientMetadata('Only authorization code with PKCE and optional refresh is supported');

      // Bound anonymous writes per issuer process. Unused registrations expire in the adapter.
      const now = Date.now();
      if (now >= resetAt) {
        resetAt = now + 60_000;
        registrations = 0;
      }
      if (++registrations > 60) {
        ctx.set('Retry-After', String(Math.ceil((resetAt - now) / 1000)));
        throw new errors.InvalidRequest('Too many registrations', 429);
      }
      // oidc-provider copies the request after idFactory. Never import arbitrary
      // metadata (including names, remote keys or sector identifier URLs).
      ctx.oidc.body = {
        application_type: urls.some((url) => url.protocol === 'http:') ? 'native' : 'web',
        redirect_uris: uris,
        token_endpoint_auth_method: method,
        grant_types: grants,
        response_types: responses,
      };
      return 'cc-mcp-' + randomUUID();
    },
  };
}
