/**
 * Verification of the MiConnect (Authentik) ID token: signature against the provider's published
 * keys, issuer, audience and expiry. Decoding a token without this says nothing about who wrote it.
 *
 * The keys come from the discovery document of the CONFIGURED issuer, whose own `issuer` must be
 * that same one (a document naming another provider is refused). `RS256` only: the provider signs
 * with it, and a list of one leaves no algorithm for a forger to choose. The nonce is the caller's
 * (`nonceMatches`, #lib/auth-flow.ts), since only it knows the flow.
 */
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { createLogger } from '#lib/server/logger.ts';
import { OUTBOUND_BUDGET_MS } from '#lib/server/outbound.ts';

const log = createLogger('id-token');

const ID_TOKEN_ALGORITHMS = ['RS256'];

/** How far this server's clock and MiConnect's may disagree on `exp`. */
const CLOCK_TOLERANCE = '60s';

interface Provider {
  issuer: string;
  keys: ReturnType<typeof createRemoteJWKSet>;
}

/** Read once per issuer (the key set caches and refreshes its keys); a failed read is not kept. */
const providers = new Map<string, Provider>();

const withoutSlash = (url: string): string => url.replace(/\/+$/, '');

async function loadProvider(configuredIssuer: string): Promise<Provider> {
  const wanted = withoutSlash(configuredIssuer);
  const cached = providers.get(wanted);
  if (cached) {
    return cached;
  }

  const url = `${wanted}/.well-known/openid-configuration`;
  log.debug('reading the discovery document', { url });
  const response = await fetch(url, { signal: AbortSignal.timeout(OUTBOUND_BUDGET_MS) });
  if (!response.ok) {
    throw new Error(`discovery answered ${response.status}`);
  }
  const document = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown };
  if (typeof document.issuer !== 'string' || withoutSlash(document.issuer) !== wanted) {
    throw new Error(`discovery names issuer ${String(document.issuer)}, configured is ${wanted}`);
  }
  if (typeof document.jwks_uri !== 'string') {
    throw new Error('discovery names no jwks_uri');
  }

  const provider: Provider = {
    issuer: document.issuer,
    keys: createRemoteJWKSet(new URL(document.jwks_uri), {
      timeoutDuration: OUTBOUND_BUDGET_MS,
    }),
  };
  providers.set(wanted, provider);
  return provider;
}

/**
 * The claims of `idToken` when it is signed by the configured provider and addressed to this
 * client, else null (the refusal is logged). An unreachable provider refuses too: there is no
 * unverified path.
 */
export async function verifyIdToken(
  idToken: string,
  configuredIssuer: string,
  clientId: string
): Promise<JWTPayload | null> {
  try {
    if (!configuredIssuer || !clientId) {
      throw new Error('the issuer or the client id is not configured');
    }
    const { issuer, keys } = await loadProvider(configuredIssuer);
    const { payload } = await jwtVerify(idToken, keys, {
      algorithms: ID_TOKEN_ALGORITHMS,
      issuer,
      audience: clientId,
      clockTolerance: CLOCK_TOLERANCE,
      requiredClaims: ['sub', 'exp', 'iat'],
    });
    return payload;
  } catch (e) {
    log.error('ID token REFUSED, sign-in aborted', {
      reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
    });
    return null;
  }
}
