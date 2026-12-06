// Request handling for the API Worker. Runtime-agnostic: bindings and
// network calls come in as arguments, so the tests run under Node.
//
// POST /faucet   { wallet, token }  devnet SOL and test USDC, once per wallet per day
// POST /waitlist { email, token }   join the waitlist
// GET  /prices                      { t, prices: { SOL: [price, conf, publishTime] } } for every market
// GET  /health                      { ok, faucet, prices } where each flag says whether it is configured

import { isAddress } from "@solana/kit";
import { verifyTurnstile } from "./turnstile.ts";
import type { FaucetConfig } from "./faucet.ts";
import type { Quote } from "./prices.ts";

export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}
export interface Limiter { limit(options: { key: string }): Promise<{ success: boolean }> }

export interface ApiEnv {
  ALLOWED_ORIGINS: string;
  USDC_MINT: string;
  FAUCET_USDC: string;
  FAUCET_LAMPORTS: string;
  KV: KV;
  IP_LIMIT: Limiter;
  TURNSTILE_SECRET_KEY?: string;
  FAUCET_SECRET_KEY?: string;
  RPC_URL?: string;
  PYTH_API_KEY?: string;
}

export interface Deps {
  fetch: typeof fetch;
  sendDrip: (cfg: FaucetConfig, wallet: string) => Promise<string>;
  /** Latest prices for the whole catalog, cached briefly (see prices.ts). */
  quotes: (apiKey: string) => Promise<{ t: number; prices: Record<string, Quote> }>;
}

const DAY = 86_400;
const MAX_BODY = 4_096;
const IP_DRIPS_PER_DAY = 3;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;

export async function handle(req: Request, env: ApiEnv, deps: Deps): Promise<Response> {
  const path = new URL(req.url).pathname;
  const origin = req.headers.get("origin");
  const allowed = origin && env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).includes(origin) ? origin : null;
  const cors: Record<string, string> = allowed ? { "access-control-allow-origin": allowed, vary: "origin" } : { vary: "origin" };
  const json = (status: number, body: unknown) => Response.json(body, { status, headers: { ...cors, "cache-control": "no-store" } });

  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: allowed ? 204 : 403,
      headers: { ...cors, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" },
    });
  }
  if (req.method === "GET" && path === "/health") return json(200, { ok: true, faucet: faucetReady(env), prices: Boolean(env.PYTH_API_KEY) });
  if (req.method === "GET" && path === "/prices") {
    // Polled every few seconds by every open app, so it skips the per-IP limit;
    // the quote cache keeps calls to Pyth to one batch per instance per 2 seconds.
    if (origin && !allowed) return json(403, { error: "origin_not_allowed" });
    if (!env.PYTH_API_KEY) return json(503, { error: "prices_offline", message: "Prices for every market need a Pyth API key on this Worker." });
    try {
      return Response.json(await deps.quotes(env.PYTH_API_KEY), { headers: { ...cors, "cache-control": "public, max-age=2" } });
    } catch (e) {
      console.error("prices failed", e instanceof Error ? e.message : e);
      return json(502, { error: "upstream", message: "Prices are unavailable right now." });
    }
  }
  if (req.method !== "POST" || (path !== "/faucet" && path !== "/waitlist")) return json(404, { error: "not_found" });
  if (origin && !allowed) return json(403, { error: "origin_not_allowed" });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json(413, { error: "too_large" });

  const ip = req.headers.get("cf-connecting-ip");
  if (!(await env.IP_LIMIT.limit({ key: `${path}:${ip ?? "unknown"}` })).success) {
    return json(429, { error: "rate_limited", message: "Too many requests. Try again in a minute." });
  }
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json(400, { error: "bad_json" });
  }

  if (path === "/waitlist") {
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!EMAIL.test(email)) return json(400, { error: "bad_email", message: "Enter a valid email address." });
    if (!(await human(env, body.token, ip, deps))) return json(403, { error: "turnstile_failed", message: "The check did not pass. Try again." });
    const key = `waitlist:${email}`;
    if (!(await env.KV.get(key))) await env.KV.put(key, JSON.stringify({ at: new Date().toISOString() }));
    // Same answer whether or not the address was already on the list.
    return json(200, { ok: true });
  }

  // /faucet
  const wallet = typeof body.wallet === "string" ? body.wallet.trim() : "";
  if (!isAddress(wallet)) return json(400, { error: "bad_wallet", message: "That is not a Solana wallet address." });
  if (!faucetReady(env)) return json(503, { error: "faucet_offline", message: "The faucet opens once the programs are live on devnet." });
  if (!(await human(env, body.token, ip, deps))) return json(403, { error: "turnstile_failed", message: "The check did not pass. Try again." });

  const walletKey = `faucet:wallet:${wallet}`;
  const ipKey = `faucet:ip:${ip ?? "unknown"}`;
  if (await env.KV.get(walletKey)) return json(429, { error: "cooldown", message: "This wallet already received test funds today." });
  const ipCount = Number((await env.KV.get(ipKey)) ?? 0);
  if (ipCount >= IP_DRIPS_PER_DAY) return json(429, { error: "cooldown", message: "Daily limit reached for this network. Try again tomorrow." });

  // Claim the cooldown before sending so two quick requests cannot both drip.
  await env.KV.put(walletKey, "1", { expirationTtl: DAY });
  try {
    const drip = { usdc: Number(env.FAUCET_USDC), lamports: BigInt(env.FAUCET_LAMPORTS) };
    const signature = await deps.sendDrip({ rpcUrl: env.RPC_URL!, secretKey: env.FAUCET_SECRET_KEY!, mint: env.USDC_MINT, drip }, wallet);
    await env.KV.put(ipKey, String(ipCount + 1), { expirationTtl: DAY });
    return json(200, { ok: true, signature, usdc: drip.usdc, sol: Number(drip.lamports) / 1e9 });
  } catch (e) {
    await env.KV.delete(walletKey);
    console.error("faucet send failed", e instanceof Error ? e.message : e);
    return json(502, { error: "send_failed", message: "The faucet could not send right now. Try again shortly." });
  }
}

function faucetReady(env: ApiEnv): boolean {
  return Boolean(env.USDC_MINT && env.FAUCET_SECRET_KEY && env.RPC_URL && env.TURNSTILE_SECRET_KEY);
}

async function human(env: ApiEnv, token: unknown, ip: string | null, deps: Deps): Promise<boolean> {
  if (!env.TURNSTILE_SECRET_KEY) return false;
  return (await verifyTurnstile(env.TURNSTILE_SECRET_KEY, token, ip, deps.fetch)).ok;
}
