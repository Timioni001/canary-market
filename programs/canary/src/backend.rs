//! Which market maker prices a pool. Every handler loads and stores pool
//! state through this module, so the curve is chosen in one place.
//!
//! Today there is one backend, [`AMM_NATIVE_PM`]: Canary Markets' own
//! implementation of Paradigm's published pm-AMM design for outcome tokens,
//! with its state stored on the pool account. [`AMM_EXTERNAL`] is reserved
//! for an external outcome-token program (for example the official $PREDICT
//! pm-AMM program) that holds the curve state itself. To add it: implement
//! `canary_math::amm::PoolCurve` for an adapter over that program, return it
//! from [`load`] when `amm_kind == AMM_EXTERNAL`, and pass the program in
//! `amm_program`. Pool accounting (`book.rs`), settlement, redemption and the
//! risk controller's reads do not change.

use anchor_lang::prelude::*;

use crate::book::Book;
use crate::{CanaryError, Pool};

/// Native pm-AMM, state on the pool account.
pub const AMM_NATIVE_PM: u8 = 0;
/// Reserved: an external outcome-token AMM program, named by `amm_program`.
pub const AMM_EXTERNAL: u8 = 1;

/// The pool's book, priced by its configured backend.
pub fn load(pool: &Pool) -> Result<Book> {
    match pool.amm_kind {
        AMM_NATIVE_PM => Ok(pool.load_book()),
        _ => err!(CanaryError::AmmBackendUnavailable),
    }
}

/// Write the book back through the pool's backend.
pub fn store(pool: &mut Pool, book: &Book) -> Result<()> {
    match pool.amm_kind {
        AMM_NATIVE_PM => {
            pool.store(book);
            Ok(())
        }
        _ => err!(CanaryError::AmmBackendUnavailable),
    }
}
