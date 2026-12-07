import { test } from "node:test";
import assert from "node:assert/strict";
import { handle, type ApiEnv, type Deps } from "./app.ts";
import { SITEVERIFY } from "./turnstile.ts";

const WALLET = "Do79iFRbevRysecYwooX3Km42qjDxp2GW9zZV54nYCX";
const ORIGIN = "https://canary.example";

function setup(over: Partial<ApiEnv> = {}, opts: { human?: boolean; limited?: boolean; sendFails?: boolean; pricesFail?: boolean } = {}) {
  const store = new Map<string, string>();
  const sent: string[] = [];
  const verified: unknown[] = [];
  const env: ApiEnv = {
    ALLOWED_ORIGINS: `${ORIGIN}, http://localhost:3000`,
    USDC_MINT: "So11111111111111111111111111111111111111112",
    FAUCET_USDC: "10000",
    FAUCET_LAMPORTS: "50000000",
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    FAUCET_SECRET_KEY: "[1]",
    RPC_URL: "https://rpc.example",
    KV: {
      get: async (k) => store.get(k) ?? null,
      put: async (k, v) => void store.set(k, v),
      delete: async (k) => void store.delete(k),
    },
    IP_LIMIT: { limit: async () => ({ success: !opts.limited }) },
    ...over,
  };
  const deps: Deps = {
    fetch: (async (url: string, init: RequestInit) => {
      assert.equal(url, SITEVERIFY);
      verified.push(JSON.parse(String(init.body)));
      return Response.json({ success: opts.human !== false, "error-codes": opts.human === false ? ["invalid-input-response"] : [] });
    }) as typeof fetch,
    sendDrip: async (_cfg, wallet) => {
      if (opts.sendFails) throw new Error("rpc down");
      sent.push(wallet);
      return "sig123";
    },
    quotes: async (apiKey) => {
      if (opts.pricesFail) throw new Error("hermes down");
      assert.equal(apiKey, "pyth-key");
      return { t: 1, prices: { SOL: [62.1, 0.02, 1] } };
    },
  };
  const call = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    handle(new Request(`https://api.example${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin: ORIGIN, "cf-connecting-ip": "203.0.113.7", "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, deps);
  return { env, store, sent, verified, call };
}

test("health reports whether the faucet and prices are configured", async () => {
  assert.deepEqual(await (await setup().call("/health")).json(), { ok: true, faucet: true, prices: false, solvency: false });
  assert.deepEqual(await (await setup({ USDC_MINT: "", PYTH_API_KEY: "pyth-key" }).call("/health")).json(), { ok: true, faucet: false, prices: true, solvency: false });
});

test("prices need the Pyth key, skip the per-IP limit and allow listed origins", async () => {
  assert.equal((await setup().call("/prices")).status, 503);
  const s = setup({ PYTH_API_KEY: "pyth-key" }, { limited: true });
  const r = await s.call("/prices");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { t: 1, prices: { SOL: [62.1, 0.02, 1] } });
  assert.equal(r.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(r.headers.get("cache-control"), "public, max-age=2");
  assert.equal((await s.call("/prices", undefined, { origin: "https://evil.example" })).status, 403);
  assert.equal((await setup({ PYTH_API_KEY: "pyth-key" }, { pricesFail: true }).call("/prices")).status, 502);
});

test("faucet drips once per wallet and passes the visitor IP to Turnstile", async () => {
  const s = setup();
  const r = await s.call("/faucet", { wallet: WALLET, token: "t" });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, signature: "sig123", usdc: 10000, sol: 0.05 });
  assert.equal(r.headers.get("access-control-allow-origin"), ORIGIN);
  assert.deepEqual(s.verified[0], { secret: "1x0000000000000000000000000000000AA", response: "t", remoteip: "203.0.113.7" });
  const again = await s.call("/faucet", { wallet: WALLET, token: "t" });
  assert.equal(again.status, 429);
  assert.equal((await again.json()).error, "cooldown");
  assert.deepEqual(s.sent, [WALLET]);
});

test("faucet rejects bad wallets, failed checks and unknown origins before sending", async () => {
  const s = setup();
  assert.equal((await s.call("/faucet", { wallet: "not-a-wallet", token: "t" })).status, 400);
  assert.equal((await setup({}, { human: false }).call("/faucet", { wallet: WALLET, token: "t" })).status, 403);
  assert.equal((await setup({}, { human: false }).call("/faucet", { wallet: WALLET })).status, 403);
  assert.equal((await s.call("/faucet", { wallet: WALLET, token: "t" }, { origin: "https://evil.example" })).status, 403);
  assert.deepEqual(s.sent, []);
});

test("faucet is closed until configured and limited per IP", async () => {
  assert.equal((await setup({ FAUCET_SECRET_KEY: undefined }).call("/faucet", { wallet: WALLET, token: "t" })).status, 503);
  assert.equal((await setup({}, { limited: true }).call("/faucet", { wallet: WALLET, token: "t" })).status, 429);
  const s = setup();
  s.store.set("faucet:ip:203.0.113.7", "3");
  assert.equal((await s.call("/faucet", { wallet: WALLET, token: "t" })).status, 429);
});

test("a failed send releases the wallet cooldown so the visitor can retry", async () => {
  const s = setup({}, { sendFails: true });
  const r = await s.call("/faucet", { wallet: WALLET, token: "t" });
  assert.equal(r.status, 502);
  assert.equal(s.store.has(`faucet:wallet:${WALLET}`), false);
});

test("waitlist stores a normalized email once and answers the same either way", async () => {
  const s = setup();
  const a = await s.call("/waitlist", { email: "  Ada@Example.com ", token: "t" });
  const b = await s.call("/waitlist", { email: "ada@example.com", token: "t" });
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.deepEqual([...s.store.keys()], ["waitlist:ada@example.com"]);
  assert.equal((await s.call("/waitlist", { email: "nope", token: "t" })).status, 400);
  assert.equal((await setup({}, { human: false }).call("/waitlist", { email: "a@b.co", token: "t" })).status, 403);
});

test("preflight allows listed origins only; unknown routes are 404", async () => {
  const s = setup();
  const ok = await s.call("/faucet", undefined, {});
  assert.equal(ok.status, 404);
  const pre = await handle(new Request("https://api.example/faucet", { method: "OPTIONS", headers: { origin: ORIGIN } }), s.env, {} as Deps);
  assert.equal(pre.status, 204);
  const bad = await handle(new Request("https://api.example/faucet", { method: "OPTIONS", headers: { origin: "https://evil.example" } }), s.env, {} as Deps);
  assert.equal(bad.status, 403);
});

test("solvency tree: only the keeper's token may publish, anyone may read", async () => {
  const s = setup({ SOLVENCY_PUBLISH_TOKEN: "t0ken" });
  const tree = { root: "ab".repeat(32), snapshotSlot: 5, signature: "sig", leaves: [{ kind: 0, account: WALLET, owner: WALLET, amount: "-12" }] };
  assert.equal((await s.call("/solvency")).status, 404);
  assert.equal((await s.call("/solvency", tree)).status, 401, "no token");
  assert.equal((await s.call("/solvency", tree, { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await s.call("/solvency", { ...tree, root: "xyz" }, { authorization: "Bearer t0ken" })).status, 400);
  assert.equal((await s.call("/solvency", { ...tree, leaves: [{ kind: 0, account: "nope", owner: WALLET, amount: "1" }] }, { authorization: "Bearer t0ken" })).status, 400);
  const ok = await s.call("/solvency", tree, { authorization: "Bearer t0ken" });
  assert.deepEqual(await ok.json(), { ok: true, leaves: 1 });
  const got = await s.call("/solvency");
  assert.equal(got.status, 200);
  assert.deepEqual(await got.json(), tree);
  assert.match(got.headers.get("cache-control") ?? "", /max-age=30/);
  // Without the secret configured nobody can publish.
  assert.equal((await setup().call("/solvency", tree, { authorization: "Bearer " })).status, 401);
});
