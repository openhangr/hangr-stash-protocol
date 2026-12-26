#![no_std]

pub mod errors;
pub mod geo;
pub mod types;

#[cfg(test)]
mod test;

use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{contract, contractimpl, token, Address, Bytes, BytesN, Env, Vec};

use crate::errors::StashError;
use crate::geo::{classify_point, validate_zone, Ring};
use crate::types::{BuyerLeg, DataKey, GeoZone, StashAgreement, StashScope, StashStatus};

const BPS_DENOMINATOR: i128 = 10_000;
const MIN_DEPOSIT_BPS: i128 = 3_334;

#[contract]
pub struct StashContract;

#[contractimpl]
impl StashContract {
    /// 1. Create a new zero-admin geo-corridor Stash agreement.
    #[allow(clippy::too_many_arguments)]
    pub fn create_stash(
        env: Env,
        scope: StashScope,
        token: Address,
        from_zone: GeoZone,
        to_zone: GeoZone,
        supplier: Address,
        rider: Address,
        distributor: Address,
        distributor_bps: u32,
        rider_base_fee: i128,
        max_buyers: u32,
        pooling_deadline: u64,
        delivery_deadline: u64,
        grace_deadline: u64,
    ) -> Result<u64, StashError> {
        validate_zone(&from_zone)?;
        validate_zone(&to_zone)?;

        if distributor_bps > 10_000 {
            return Err(StashError::InvalidBps);
        }
        if rider_base_fee <= 0 {
            return Err(StashError::InvalidAmount);
        }
        if max_buyers == 0 {
            return Err(StashError::InvalidMaxBuyers);
        }

        let now = env.ledger().timestamp();
        if pooling_deadline <= now
            || delivery_deadline <= pooling_deadline
            || grace_deadline < delivery_deadline
        {
            return Err(StashError::InvalidDeadlines);
        }

        let next_id: u64 = env
            .storage()
            .persistent()
            .get(&DataKey::StashCount)
            .unwrap_or(0u64)
            .checked_add(1)
            .ok_or(StashError::MathOverflow)?;

        let agreement = StashAgreement {
            id: next_id,
            scope,
            token,
            from_zone,
            to_zone,
            supplier,
            rider,
            distributor,
            distributor_bps,
            rider_base_fee,
            max_buyers,
            pooling_deadline,
            delivery_deadline,
            grace_deadline,
            total_goods: 0,
            total_delivery_deposited: 0,
            origin_handover_attested: false,
            origin_handover_released: false,
            buyers: Vec::new(&env),
            status: StashStatus::Pooling,
        };

        env.storage()
            .persistent()
            .set(&DataKey::StashCount, &next_id);
        env.storage()
            .persistent()
            .set(&DataKey::Stash(next_id), &agreement);

        Ok(next_id)
    }

    /// 2. Join a pooling Stash within the destination geo-fence and deposit
    /// `goods_amount + delivery_deposit`, where `delivery_deposit` is computed
    /// on-chain from the dynamic pooling curve (`quote_delivery_deposit`).
    /// Auto-locks if `max_buyers` is reached and `total_delivery_deposited >= rider_base_fee`.
    #[allow(clippy::too_many_arguments)]
    pub fn join_and_fund(
        env: Env,
        stash_id: u64,
        buyer: Address,
        lat_e6: i64,
        lon_e6: i64,
        goods_amount: i128,
        passkey_pk: Option<BytesN<65>>,
    ) -> Result<StashStatus, StashError> {
        buyer.require_auth();

        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Pooling {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.pooling_deadline {
            return Err(StashError::PoolingClosed);
        }
        if stash.buyers.len() >= stash.max_buyers {
            return Err(StashError::StashFull);
        }
        if goods_amount <= 0 {
            return Err(StashError::InvalidAmount);
        }

        // Prevent duplicate buyer entries.
        for leg in stash.buyers.iter() {
            if leg.buyer == buyer {
                return Err(StashError::BuyerAlreadyJoined);
            }
        }

        // If a passkey public key is provided, require uncompressed SEC1 prefix (0x04).
        if let Some(ref pk) = passkey_pk {
            if pk.get(0) != Some(0x04) {
                return Err(StashError::InvalidPasskeySignature);
            }
        }

        let ring = classify_point(&stash.to_zone, lat_e6, lon_e6)?;
        let in_outer_ring = ring == Ring::Outer;
        let delivery_deposit = compute_delivery_deposit(
            stash.rider_base_fee,
            stash.buyers.len(),
            in_outer_ring,
            stash.to_zone.outer_fee_bps,
        )?;

        let total_deposit = goods_amount
            .checked_add(delivery_deposit)
            .ok_or(StashError::MathOverflow)?;

        let new_total_goods = stash
            .total_goods
            .checked_add(goods_amount)
            .ok_or(StashError::MathOverflow)?;
        let new_total_delivery = stash
            .total_delivery_deposited
            .checked_add(delivery_deposit)
            .ok_or(StashError::MathOverflow)?;

        // Pull combined goods + delivery deposit into the contract.
        let token_client = token::Client::new(&env, &stash.token);
        token_client.transfer(&buyer, &env.current_contract_address(), &total_deposit);

        stash.buyers.push_back(BuyerLeg {
            buyer,
            lat_e6,
            lon_e6,
            in_outer_ring,
            goods_amount,
            delivery_deposit,
            actual_delivery_fee: 0,
            savings_claimed: false,
            delivered_attested: false,
            delivery_released: false,
            refunded: false,
            passkey_pk,
        });
        stash.total_goods = new_total_goods;
        stash.total_delivery_deposited = new_total_delivery;

        // Auto-lock when full and delivery pool covers rider_base_fee.
        if stash.buyers.len() == stash.max_buyers
            && stash.total_delivery_deposited >= stash.rider_base_fee
        {
            finalize_lock(&mut stash)?;
        }

        save_stash(&env, &stash);
        Ok(stash.status)
    }

    /// 3. Permissionlessly lock a Stash once full or after `pooling_deadline`.
    /// Transitions to `Locked` (computing weighted per-buyer delivery fees) if
    /// `total_delivery_deposited >= rider_base_fee`, or `Cancelled` after deadline
    /// if the delivery pool fell short.
    pub fn lock_stash(env: Env, stash_id: u64) -> Result<StashStatus, StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Pooling {
            return Err(StashError::InvalidStatus);
        }

        let now = env.ledger().timestamp();
        let is_full = stash.buyers.len() >= stash.max_buyers;

        if !is_full && now <= stash.pooling_deadline {
            return Err(StashError::PoolingNotEnded);
        }

        if stash.total_delivery_deposited < stash.rider_base_fee {
            if now > stash.pooling_deadline {
                stash.status = StashStatus::Cancelled;
                save_stash(&env, &stash);
                return Ok(StashStatus::Cancelled);
            }
            return Err(StashError::InsufficientDeliveryPool);
        }

        finalize_lock(&mut stash)?;
        save_stash(&env, &stash);
        Ok(StashStatus::Locked)
    }

    /// 4. Claim excess delivery deposit (`delivery_deposit - actual_delivery_fee`)
    /// immediately after the Stash is locked.
    pub fn claim_savings(env: Env, stash_id: u64, buyer: Address) -> Result<i128, StashError> {
        buyer.require_auth();

        let mut stash = load_stash(&env, stash_id)?;
        match stash.status {
            StashStatus::Locked | StashStatus::Completed | StashStatus::PartiallySettled => {}
            _ => return Err(StashError::InvalidStatus),
        }

        let idx = find_buyer_index(&stash.buyers, &buyer).ok_or(StashError::BuyerNotFound)?;
        let mut leg = stash.buyers.get(idx).ok_or(StashError::BuyerNotFound)?;

        if leg.savings_claimed {
            return Err(StashError::SavingsAlreadyClaimed);
        }

        let excess = leg
            .delivery_deposit
            .checked_sub(leg.actual_delivery_fee)
            .ok_or(StashError::MathOverflow)?;
        if excess <= 0 {
            return Err(StashError::NoSavingsToClaim);
        }

        // Checks-effects-interactions: mark claimed and persist before token transfer.
        leg.savings_claimed = true;
        stash.buyers.set(idx, leg);
        save_stash(&env, &stash);

        let token_client = token::Client::new(&env, &stash.token);
        token_client.transfer(&env.current_contract_address(), &buyer, &excess);

        Ok(excess)
    }

    /// 5. Rider attests that all goods were handed over at the origin zone.
    /// Must occur before `grace_deadline`.
    pub fn attest_origin_handover(env: Env, stash_id: u64) -> Result<(), StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        stash.rider.require_auth();

        if stash.status != StashStatus::Locked {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.grace_deadline {
            return Err(StashError::DeliveryWindowClosed);
        }
        if stash.origin_handover_attested {
            return Err(StashError::OriginHandoverAlreadyAttested);
        }

        stash.origin_handover_attested = true;
        save_stash(&env, &stash);
        Ok(())
    }

    /// 6. Permissionlessly release `total_goods` to the supplier once origin handover
    /// has been attested by the rider. Allowed in `Locked` or `PartiallySettled` so
    /// obligations attested before `grace_deadline` can always be settled.
    pub fn release_origin_handover(env: Env, stash_id: u64) -> Result<i128, StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        match stash.status {
            StashStatus::Locked | StashStatus::PartiallySettled => {}
            _ => return Err(StashError::InvalidStatus),
        }
        if !stash.origin_handover_attested {
            return Err(StashError::OriginHandoverNotAttested);
        }
        if stash.origin_handover_released {
            return Err(StashError::OriginHandoverAlreadyReleased);
        }

        let payout = stash.total_goods;

        // Checks-effects-interactions: update state before transferring tokens.
        stash.origin_handover_released = true;
        if stash.status == StashStatus::Locked && all_deliveries_released(&stash.buyers) {
            stash.status = StashStatus::Completed;
        }
        save_stash(&env, &stash);

        if payout > 0 {
            let token_client = token::Client::new(&env, &stash.token);
            token_client.transfer(&env.current_contract_address(), &stash.supplier, &payout);
        }

        Ok(payout)
    }

    /// 7. Buyer attests receipt of their delivery leg using their Stellar wallet.
    /// Must occur before `grace_deadline`.
    pub fn attest_buyer_delivery(
        env: Env,
        stash_id: u64,
        buyer: Address,
    ) -> Result<(), StashError> {
        buyer.require_auth();

        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Locked {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.grace_deadline {
            return Err(StashError::DeliveryWindowClosed);
        }

        let idx = find_buyer_index(&stash.buyers, &buyer).ok_or(StashError::BuyerNotFound)?;
        let mut leg = stash.buyers.get(idx).ok_or(StashError::BuyerNotFound)?;

        if leg.delivered_attested {
            return Err(StashError::DeliveryAlreadyAttested);
        }

        leg.delivered_attested = true;
        stash.buyers.set(idx, leg);
        save_stash(&env, &stash);
        Ok(())
    }

    /// 8. Buyer attests receipt of their delivery leg using a native WebAuthn P-256
    /// passkey signature verified on-chain via Soroban's `secp256r1_verify`.
    /// Must occur before `grace_deadline`.
    #[allow(clippy::too_many_arguments)]
    pub fn attest_buyer_delivery_passkey(
        env: Env,
        stash_id: u64,
        buyer: Address,
        nonce: u64,
        authenticator_data: Bytes,
        client_data_json: Bytes,
        signature: BytesN<64>,
    ) -> Result<(), StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Locked {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.grace_deadline {
            return Err(StashError::DeliveryWindowClosed);
        }

        let idx = find_buyer_index(&stash.buyers, &buyer).ok_or(StashError::BuyerNotFound)?;
        let mut leg = stash.buyers.get(idx).ok_or(StashError::BuyerNotFound)?;

        if leg.delivered_attested {
            return Err(StashError::DeliveryAlreadyAttested);
        }

        let pk = leg
            .passkey_pk
            .clone()
            .ok_or(StashError::PasskeyNotRegistered)?;

        let nonce_key = DataKey::UsedNonce(stash_id, buyer.clone(), nonce);
        if env.storage().persistent().has(&nonce_key) {
            return Err(StashError::NonceAlreadyUsed);
        }

        // WebAuthn authenticatorData must be at least 37 bytes (rpIdHash[32] + flags[1] + signCount[4])
        // with the User Present (UP = 0x01) flag set.
        if authenticator_data.len() < 37 {
            return Err(StashError::InvalidPasskeySignature);
        }
        let flags = authenticator_data
            .get(32)
            .ok_or(StashError::InvalidPasskeySignature)?;
        if (flags & 0x01) == 0 {
            return Err(StashError::InvalidPasskeySignature);
        }

        // Verify clientDataJSON contains the exact base64url challenge bound to
        // (contract_id, stash_id, buyer, nonce).
        let expected_challenge = compute_passkey_challenge(&env, stash_id, &buyer, nonce);
        let b64_challenge = base64url_encode_32(&expected_challenge.to_array());
        if !client_data_contains_challenge(&client_data_json, &b64_challenge) {
            return Err(StashError::InvalidPasskeySignature);
        }

        // Verify WebAuthn P-256 signature over sha256(authenticatorData || sha256(clientDataJSON)).
        let client_data_hash = env.crypto().sha256(&client_data_json);
        let mut signed_payload = authenticator_data;
        signed_payload.extend_from_slice(&client_data_hash.to_array());
        let digest = env.crypto().sha256(&signed_payload);
        env.crypto().secp256r1_verify(&pk, &digest, &signature);

        // Effects: record used nonce and mark buyer leg attested.
        env.storage().persistent().set(&nonce_key, &true);
        leg.delivered_attested = true;
        stash.buyers.set(idx, leg);
        save_stash(&env, &stash);
        Ok(())
    }

    /// 9. Permissionlessly release a buyer's `actual_delivery_fee` to the rider
    /// and distributor once that buyer has attested delivery. Allowed in `Locked`
    /// or `PartiallySettled` so deliveries attested before `grace_deadline` can
    /// always be settled even after other buyers claim refunds.
    pub fn release_buyer_delivery(
        env: Env,
        stash_id: u64,
        buyer: Address,
    ) -> Result<i128, StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        match stash.status {
            StashStatus::Locked | StashStatus::PartiallySettled => {}
            _ => return Err(StashError::InvalidStatus),
        }

        let idx = find_buyer_index(&stash.buyers, &buyer).ok_or(StashError::BuyerNotFound)?;
        let mut leg = stash.buyers.get(idx).ok_or(StashError::BuyerNotFound)?;

        if !leg.delivered_attested {
            return Err(StashError::DeliveryNotAttested);
        }
        if leg.delivery_released {
            return Err(StashError::DeliveryAlreadyReleased);
        }

        let fee = leg.actual_delivery_fee;
        let dist_share = fee
            .checked_mul(stash.distributor_bps as i128)
            .ok_or(StashError::MathOverflow)?
            / BPS_DENOMINATOR;
        let rider_share = fee
            .checked_sub(dist_share)
            .ok_or(StashError::MathOverflow)?;

        // Checks-effects-interactions: persist state before transferring tokens.
        leg.delivery_released = true;
        stash.buyers.set(idx, leg);
        if stash.status == StashStatus::Locked
            && stash.origin_handover_released
            && all_deliveries_released(&stash.buyers)
        {
            stash.status = StashStatus::Completed;
        }
        save_stash(&env, &stash);

        let token_client = token::Client::new(&env, &stash.token);
        let self_addr = env.current_contract_address();
        if rider_share > 0 {
            token_client.transfer(&self_addr, &stash.rider, &rider_share);
        }
        if dist_share > 0 {
            token_client.transfer(&self_addr, &stash.distributor, &dist_share);
        }

        Ok(fee)
    }

    /// 10. Claim eligible refund for a buyer when a Stash is `Cancelled`
    /// (failed pooling or zero attestations past `grace_deadline`) or
    /// `PartiallySettled` (some legs attested before `grace_deadline`).
    pub fn claim_refund(env: Env, stash_id: u64, buyer: Address) -> Result<i128, StashError> {
        buyer.require_auth();

        let mut stash = load_stash(&env, stash_id)?;
        let idx = find_buyer_index(&stash.buyers, &buyer).ok_or(StashError::BuyerNotFound)?;
        let mut leg = stash.buyers.get(idx).ok_or(StashError::BuyerNotFound)?;

        if leg.refunded {
            return Err(StashError::AlreadyRefunded);
        }

        let now = env.ledger().timestamp();
        match stash.status {
            StashStatus::Pooling => {
                if now > stash.pooling_deadline
                    && stash.total_delivery_deposited < stash.rider_base_fee
                {
                    stash.status = StashStatus::Cancelled;
                } else {
                    return Err(StashError::InvalidStatus);
                }
            }
            StashStatus::Locked => {
                if now <= stash.grace_deadline {
                    return Err(StashError::DeliveryDeadlineNotPassed);
                }
                if !stash.origin_handover_attested && !any_delivery_attested(&stash.buyers) {
                    stash.status = StashStatus::Cancelled;
                } else {
                    stash.status = StashStatus::PartiallySettled;
                }
            }
            StashStatus::Cancelled | StashStatus::PartiallySettled => {}
            StashStatus::Completed => return Err(StashError::NothingToRefund),
        }

        let refund_amount = match stash.status {
            StashStatus::Cancelled => {
                // If the buyer already claimed delivery savings while Locked before
                // zero-attestation expiry, only actual_delivery_fee remains in escrow.
                let remaining_delivery = if leg.savings_claimed {
                    leg.actual_delivery_fee
                } else {
                    leg.delivery_deposit
                };
                leg.goods_amount
                    .checked_add(remaining_delivery)
                    .ok_or(StashError::MathOverflow)?
            }
            StashStatus::PartiallySettled => {
                let unattested_goods = if !stash.origin_handover_attested {
                    leg.goods_amount
                } else {
                    0
                };
                let unattested_delivery = if !leg.delivered_attested {
                    leg.actual_delivery_fee
                } else {
                    0
                };
                let unclaimed_savings = if !leg.savings_claimed {
                    leg.delivery_deposit
                        .checked_sub(leg.actual_delivery_fee)
                        .ok_or(StashError::MathOverflow)?
                } else {
                    0
                };
                unattested_goods
                    .checked_add(unattested_delivery)
                    .ok_or(StashError::MathOverflow)?
                    .checked_add(unclaimed_savings)
                    .ok_or(StashError::MathOverflow)?
            }
            _ => return Err(StashError::InvalidStatus),
        };

        if refund_amount <= 0 {
            return Err(StashError::NothingToRefund);
        }

        // Checks-effects-interactions: mark refunded (and savings settled) before transfer.
        leg.refunded = true;
        leg.savings_claimed = true;
        stash.buyers.set(idx, leg);
        save_stash(&env, &stash);

        let token_client = token::Client::new(&env, &stash.token);
        token_client.transfer(&env.current_contract_address(), &buyer, &refund_amount);

        Ok(refund_amount)
    }

    /// 11. Read a StashAgreement by ID.
    pub fn get_stash(env: Env, stash_id: u64) -> Result<StashAgreement, StashError> {
        load_stash(&env, stash_id)
    }

    /// 12. Read the total number of created Stashes.
    pub fn get_stash_count(env: Env) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::StashCount)
            .unwrap_or(0u64)
    }

    /// View helper: returns the 32-byte WebAuthn challenge digest bound to
    /// `(contract_id, stash_id, buyer, nonce)`.
    pub fn get_passkey_challenge(
        env: Env,
        stash_id: u64,
        buyer: Address,
        nonce: u64,
    ) -> BytesN<32> {
        compute_passkey_challenge(&env, stash_id, &buyer, nonce)
    }

    /// View helper: quotes the exact `delivery_deposit` the next joining buyer
    /// at `(lat_e6, lon_e6)` will pay under the dynamic pooling curve.
    pub fn quote_delivery_deposit(
        env: Env,
        stash_id: u64,
        lat_e6: i64,
        lon_e6: i64,
    ) -> Result<i128, StashError> {
        let stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Pooling {
            return Err(StashError::InvalidStatus);
        }
        if stash.buyers.len() >= stash.max_buyers {
            return Err(StashError::StashFull);
        }
        let ring = classify_point(&stash.to_zone, lat_e6, lon_e6)?;
        compute_delivery_deposit(
            stash.rider_base_fee,
            stash.buyers.len(),
            ring == Ring::Outer,
            stash.to_zone.outer_fee_bps,
        )
    }
}

/// Computes the dynamic delivery deposit for buyer `buyer_index` (0-indexed):
/// `core_bps(k) = max(3_334, ceil(30_000 / (k + 3)))`
/// (`100% -> 75% -> 60% -> 50% -> 42.86% -> 37.5% -> 33.34%` floor).
/// Outer-ring buyers scale by `outer_fee_bps / 10_000`, capped at `100%`.
fn compute_delivery_deposit(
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

fn load_stash(env: &Env, stash_id: u64) -> Result<StashAgreement, StashError> {
    env.storage()
        .persistent()
        .get(&DataKey::Stash(stash_id))
        .ok_or(StashError::StashNotFound)
}

fn save_stash(env: &Env, stash: &StashAgreement) {
    env.storage()
        .persistent()
        .set(&DataKey::Stash(stash.id), stash);
}

fn find_buyer_index(buyers: &Vec<BuyerLeg>, buyer: &Address) -> Option<u32> {
    for (i, leg) in buyers.iter().enumerate() {
        if leg.buyer == *buyer {
            return Some(i as u32);
        }
    }
    None
}

fn all_deliveries_released(buyers: &Vec<BuyerLeg>) -> bool {
    if buyers.is_empty() {
        return false;
    }
    for leg in buyers.iter() {
        if !leg.delivery_released {
            return false;
        }
    }
    true
}

fn any_delivery_attested(buyers: &Vec<BuyerLeg>) -> bool {
    for leg in buyers.iter() {
        if leg.delivered_attested {
            return true;
        }
    }
    false
}

fn compute_passkey_challenge(
    env: &Env,
    stash_id: u64,
    buyer: &Address,
    nonce: u64,
) -> BytesN<32> {
    let mut preimage = Bytes::new(env);
    preimage.append(&env.current_contract_address().to_xdr(env));
    preimage.extend_from_slice(&stash_id.to_be_bytes());
    preimage.append(&buyer.to_xdr(env));
    preimage.extend_from_slice(&nonce.to_be_bytes());
    env.crypto().sha256(&preimage).into()
}

/// Encodes 32 raw bytes into 43 unpadded RFC 4648 §5 base64url ASCII bytes.
fn base64url_encode_32(input: &[u8; 32]) -> [u8; 43] {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0u8; 43];
    let mut i = 0;
    while i < 10 {
        let b0 = input[3 * i];
        let b1 = input[3 * i + 1];
        let b2 = input[3 * i + 2];
        out[4 * i] = TABLE[(b0 >> 2) as usize];
        out[4 * i + 1] = TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize];
        out[4 * i + 2] = TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize];
        out[4 * i + 3] = TABLE[(b2 & 0x3f) as usize];
        i += 1;
    }
    let b0 = input[30];
    let b1 = input[31];
    out[40] = TABLE[(b0 >> 2) as usize];
    out[41] = TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize];
    out[42] = TABLE[((b1 & 0x0f) << 2) as usize];
    out
}

/// Checks whether `client_data_json` contains `"challenge":"<43-byte-b64url>"`.
fn client_data_contains_challenge(client_data_json: &Bytes, b64_challenge: &[u8; 43]) -> bool {
    const PREFIX: &[u8; 13] = b"\"challenge\":\"";
    let mut needle = [0u8; 57];
    let mut k = 0;
    while k < 13 {
        needle[k] = PREFIX[k];
        k += 1;
    }
    while k < 56 {
        needle[k] = b64_challenge[k - 13];
        k += 1;
    }
    needle[56] = b'"';

    let hay_len = client_data_json.len();
    if hay_len < 57 {
        return false;
    }

    let max_start = hay_len - 57;
    let mut start = 0u32;
    while start <= max_start {
        let mut matched = true;
        let mut j = 0u32;
        while j < 57 {
            if client_data_json.get(start + j) != Some(needle[j as usize]) {
                matched = false;
                break;
            }
            j += 1;
        }
        if matched {
            return true;
        }
        start += 1;
    }
    false
}

/// Computes weighted per-buyer `actual_delivery_fee` summing exactly to `rider_base_fee`
/// and transitions the Stash to `Locked`.
fn finalize_lock(stash: &mut StashAgreement) -> Result<(), StashError> {
    let count = stash.buyers.len();
    if count == 0 {
        return Err(StashError::InsufficientDeliveryPool);
    }

    let outer_weight = stash.to_zone.outer_fee_bps as i128;
    let mut total_weight: i128 = 0;
    for leg in stash.buyers.iter() {
        let w = if leg.in_outer_ring {
            outer_weight
        } else {
            BPS_DENOMINATOR
        };
        total_weight = total_weight
            .checked_add(w)
            .ok_or(StashError::MathOverflow)?;
    }

    if total_weight <= 0 {
        return Err(StashError::MathOverflow);
    }

    // First pass: floor share per buyer.
    let mut allocated: i128 = 0;
    for i in 0..count {
        let mut leg = stash.buyers.get(i).ok_or(StashError::BuyerNotFound)?;
        let w = if leg.in_outer_ring {
            outer_weight
        } else {
            BPS_DENOMINATOR
        };
        let share = stash
            .rider_base_fee
            .checked_mul(w)
            .ok_or(StashError::MathOverflow)?
            / total_weight;

        if share > leg.delivery_deposit {
            return Err(StashError::DeliveryFeeExceedsDeposit);
        }

        leg.actual_delivery_fee = share;
        allocated = allocated
            .checked_add(share)
            .ok_or(StashError::MathOverflow)?;
        stash.buyers.set(i, leg);
    }

    // Second pass: assign integer division remainder dust (+1 per buyer with headroom)
    // so sum(actual_delivery_fee) == rider_base_fee deterministically.
    let mut remainder = stash
        .rider_base_fee
        .checked_sub(allocated)
        .ok_or(StashError::MathOverflow)?;

    for i in 0..count {
        if remainder == 0 {
            break;
        }
        let mut leg = stash.buyers.get(i).ok_or(StashError::BuyerNotFound)?;
        if leg.actual_delivery_fee < leg.delivery_deposit {
            leg.actual_delivery_fee = leg
                .actual_delivery_fee
                .checked_add(1)
                .ok_or(StashError::MathOverflow)?;
            stash.buyers.set(i, leg);
            remainder -= 1;
        }
    }

    if remainder != 0 {
        return Err(StashError::DeliveryFeeExceedsDeposit);
    }

    stash.status = StashStatus::Locked;
    Ok(())
}
