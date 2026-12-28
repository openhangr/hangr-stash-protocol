use crate::errors::StashError;
use crate::types::{BuyerLeg, StashAgreement, StashStatus};

pub const BPS_DENOMINATOR: i128 = 10_000;
pub const MIN_DEPOSIT_BPS: i128 = 3_334;

/// Computes the dynamic delivery deposit for buyer `buyer_index` (0-indexed):
/// `core_bps(k) = max(3_334, ceil(30_000 / (k + 3)))`
/// (`100% -> 75% -> 60% -> 50% -> 42.86% -> 37.5% -> 33.34%` floor).
/// Outer-ring buyers scale by `outer_fee_bps / 10_000`, capped at `100%`.
pub fn compute_delivery_deposit(
    rider_base_fee: i128,
    buyer_index: u32,
    in_outer_ring: bool,
    outer_fee_bps: u32,
) -> Result<i128, StashError> {
    let denom = (buyer_index as i128)
        .checked_add(3)
        .ok_or(StashError::MathOverflow)?;
    let raw_core_bps = (30_000i128
        .checked_add(denom - 1)
        .ok_or(StashError::MathOverflow)?)
        / denom;
    let core_bps = if raw_core_bps < MIN_DEPOSIT_BPS {
        MIN_DEPOSIT_BPS
    } else {
        raw_core_bps
    };

    let deposit_bps = if in_outer_ring {
        let scaled = core_bps
            .checked_mul(outer_fee_bps as i128)
            .ok_or(StashError::MathOverflow)?
            .checked_add(BPS_DENOMINATOR - 1)
            .ok_or(StashError::MathOverflow)?
            / BPS_DENOMINATOR;
        if scaled > BPS_DENOMINATOR {
            BPS_DENOMINATOR
        } else {
            scaled
        }
    } else {
        core_bps
    };

    let deposit = rider_base_fee
        .checked_mul(deposit_bps)
        .ok_or(StashError::MathOverflow)?
        .checked_add(BPS_DENOMINATOR - 1)
        .ok_or(StashError::MathOverflow)?
        / BPS_DENOMINATOR;

    if deposit > rider_base_fee {
        Ok(rider_base_fee)
    } else {
        Ok(deposit)
    }
}

/// Computes a buyer's exact finalized `actual_delivery_fee` in O(1) without any loops.
/// Distributes integer-division remainder dust (+1 stroop to buyers `0..remainder`)
/// so `sum(actual_delivery_fee) == rider_base_fee` deterministically for any N.
pub fn compute_actual_delivery_fee(
    stash: &StashAgreement,
    leg: &BuyerLeg,
) -> Result<i128, StashError> {
    if stash.buyer_count == 0 || stash.total_weight == 0 {
        return Err(StashError::InsufficientDeliveryPool);
    }

    let total_weight = stash.total_weight as i128;
    let outer_weight = stash.to_zone.outer_fee_bps as i128;
    let core_count = (stash.buyer_count - stash.outer_count) as i128;
    let outer_count = stash.outer_count as i128;

    let core_floor = stash
        .rider_base_fee
        .checked_mul(BPS_DENOMINATOR)
        .ok_or(StashError::MathOverflow)?
        / total_weight;
    let outer_floor = stash
        .rider_base_fee
        .checked_mul(outer_weight)
        .ok_or(StashError::MathOverflow)?
        / total_weight;

    let allocated = core_count
        .checked_mul(core_floor)
        .ok_or(StashError::MathOverflow)?
        .checked_add(
            outer_count
                .checked_mul(outer_floor)
                .ok_or(StashError::MathOverflow)?,
        )
        .ok_or(StashError::MathOverflow)?;

    let remainder = stash
        .rider_base_fee
        .checked_sub(allocated)
        .ok_or(StashError::MathOverflow)?;

    let base = if leg.in_outer_ring {
        outer_floor
    } else {
        core_floor
    };
    let dust = if (leg.index as i128) < remainder { 1 } else { 0 };
    let fee = base.checked_add(dust).ok_or(StashError::MathOverflow)?;

    if fee > leg.delivery_deposit {
        return Err(StashError::DeliveryFeeExceedsDeposit);
    }
    Ok(fee)
}

/// Populates lazy `actual_delivery_fee` on a `BuyerLeg` for read views once locked.
pub fn resolve_buyer_leg(
    stash: &StashAgreement,
    mut leg: BuyerLeg,
) -> Result<BuyerLeg, StashError> {
    match stash.status {
        StashStatus::Locked | StashStatus::Completed | StashStatus::PartiallySettled => {
            leg.actual_delivery_fee = compute_actual_delivery_fee(stash, &leg)?;
        }
        StashStatus::Cancelled => {
            if stash.total_weight > 0 && stash.total_delivery_deposited >= stash.rider_base_fee {
                leg.actual_delivery_fee = compute_actual_delivery_fee(stash, &leg)?;
            }
        }
        StashStatus::Pooling => {}
    }
    Ok(leg)
}

/// Transitions the Stash to `Locked` in strictly O(1) time (zero loops).
/// Per-buyer `actual_delivery_fee` values are computed lazily in O(1) from
/// `(rider_base_fee, buyer_count, outer_count, total_weight, leg.index)`.
pub fn finalize_lock(stash: &mut StashAgreement) -> Result<(), StashError> {
    if stash.buyer_count == 0 || stash.total_weight == 0 {
        return Err(StashError::InsufficientDeliveryPool);
    }
    stash.status = StashStatus::Locked;
    Ok(())
}
