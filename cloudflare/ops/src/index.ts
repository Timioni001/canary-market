/**
 * Canary Markets operator Worker: keeper, trading agents and indexer in one
 * Durable Object (see operator.ts), always on.
 *
 *   GET  /health, /keeper/health   loop, task and agent status
 *   GET  /live, /stream, REST       the indexer API the app reads
 *   POST /proof/hold, /proof       Proof of Risk hand-off from the prover job
 *
 * The object's alarm reschedules itself after every tick, and any request
 * re-arms it if it is missing (the app's Status page polls /health).
 */
import { Operator, type Env } from "./operator.ts";

export { Operator };

const stub = (env: Env) => env.OPS.get(env.OPS.idFromName("operator"));

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST" } });
    }
    return stub(env).fetch(req);
  },
} satisfies ExportedHandler<Env>;
