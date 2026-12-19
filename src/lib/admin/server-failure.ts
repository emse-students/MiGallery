import { m } from '#lib/paraglide/messages.js';

/**
 * The error to throw for a refused admin call: what the user reads is a translated sentence with
 * the status, never the server's body (a JSON blob or a stack is not for them). The body goes to
 * the console, where a developer looks for it.
 */
export async function serverFailure(res: Response, where: string): Promise<Error> {
  const body = await res.text().catch(() => res.statusText);
  console.warn(`[${where}] the server refused`, { status: res.status, body });
  return new Error(m.adm_server_error({ status: res.status }));
}
