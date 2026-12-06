// Server-side Turnstile check, per developers.cloudflare.com/turnstile/
// get-started/server-side-validation. The widget alone protects nothing:
// every token must be redeemed here, once, within five minutes.

export const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileResult { ok: boolean; codes: string[] }

export async function verifyTurnstile(secret: string, token: unknown, ip: string | null, doFetch: typeof fetch = fetch): Promise<TurnstileResult> {
  if (typeof token !== "string" || !token || token.length > 2048) return { ok: false, codes: ["missing-input-response"] };
  try {
    const r = await doFetch(SITEVERIFY, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
    });
    const body = (await r.json()) as { success?: boolean; "error-codes"?: string[] };
    return { ok: body.success === true, codes: body["error-codes"] ?? [] };
  } catch {
    return { ok: false, codes: ["internal-error"] };
  }
}
