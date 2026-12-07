// IDLs copied from target/idl by `npm run idl` (anchor build output is not committed).
import type { Idl } from "../../../client/anchor.ts";
import type { ProgramName } from "../../../client/programs.ts";
import oracle_aggregator from "../idl/oracle_aggregator.json";
import canary from "../idl/canary.json";
import risk_controller from "../idl/risk_controller.json";
import perp_engine from "../idl/perp_engine.json";
import protection from "../idl/protection.json";
import keeper_registry from "../idl/keeper_registry.json";

export const IDLS = { oracle_aggregator, canary, risk_controller, perp_engine, protection, keeper_registry } as unknown as Record<ProgramName, Idl>;
