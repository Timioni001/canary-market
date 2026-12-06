import { handle, type ApiEnv } from "./app.ts";
import { sendDrip } from "./faucet.ts";

export default {
  fetch(request: Request, env: ApiEnv): Promise<Response> {
    return handle(request, env, { fetch: (input, init) => fetch(input, init), sendDrip });
  },
};
