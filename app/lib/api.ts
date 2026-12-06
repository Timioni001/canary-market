// The Canary Markets API Worker (cloudflare/api): devnet faucet and waitlist.
// Both features stay hidden until the build sets the API URL and Turnstile key.

export const API_URL = process.env.NEXT_PUBLIC_API_URL || "";
export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";
export const API_ENABLED = Boolean(API_URL && TURNSTILE_SITE_KEY);

export interface ApiReply { ok?: boolean; error?: string; message?: string; signature?: string; usdc?: number; sol?: number; faucet?: boolean }

export async function apiPost(path: "/faucet" | "/waitlist", body: Record<string, string>): Promise<{ status: number; data: ApiReply }> {
  try {
    const r = await fetch(`${API_URL}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, data: (await r.json().catch(() => ({}))) as ApiReply };
  } catch {
    return { status: 0, data: { error: "network", message: "Could not reach the server. Check your connection and try again." } };
  }
}

/** Whether the faucet Worker is configured to send real devnet funds. */
export async function faucetLive(): Promise<boolean> {
  if (!API_ENABLED) return false;
  try {
    const r = await fetch(`${API_URL}/health`);
    return ((await r.json()) as ApiReply).faucet === true;
  } catch {
    return false;
  }
}
