/**
 * Sizes of accounts the client must pre-allocate before `init_market`
 * (`#[account(zero)]`). Pinned by perp_engine's `layout::account_sizes` test.
 */
export const ORDER_BOOK_SIZE = 9_272;
export const EVENT_QUEUE_SIZE = 13_368;
export const BOOK_DEPTH = 64;
export const QUEUE_LEN = 128;
export const MAX_MATCHES = 12;

export const ORDER_TYPE = { Limit: 0, Market: 1, PostOnly: 2, Ioc: 3 } as const;
export const SIDE = { Bid: 0, Ask: 1 } as const;
export const RISK_STATES = ["Normal", "Elevated", "Critical", "Halted"] as const;
export const LIMIT_FIELDS = ["max_leverage", "oi_cap", "account_cap", "margin_mult", "reduce_only"] as const;
