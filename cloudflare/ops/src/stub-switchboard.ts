// The Switchboard SDK needs Node APIs. The hosted keeper runs without a
// Switchboard source (the reference is the staked publishers' median), so
// the SDK is replaced by this stub in the Worker bundle.
const unavailable = () => { throw new Error("Switchboard is not available in the Worker"); };
export const AnchorUtils = { loadProgramFromConnection: unavailable };
export class PullFeed { constructor() { unavailable(); } }
