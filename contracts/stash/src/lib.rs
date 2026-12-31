#![no_std]

pub mod errors;
pub mod events;
pub mod geo;
pub mod passkey;
pub mod pricing;
pub mod storage;
pub mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, token, Address, Bytes, BytesN, Env, Vec};

use crate::errors::StashError;
use crate::events::{
    BuyerJoined, DeliverySettled, OriginHandoverAttested, RefundClaimed, SavingsClaimed,
    StashCancelled, StashCreated, StashLocked,
};
use crate::geo::{classify_point, validate_zone, Ring};
use crate::passkey::{
    base64url_encode_32, client_data_contains_challenge, compute_passkey_challenge,
};
use crate::pricing::{
    compute_actual_delivery_fee, compute_delivery_deposit, finalize_lock, resolve_buyer_leg,
    BPS_DENOMINATOR,
};
use crate::storage::{
    load_buyer_leg, load_stash, mark_nonce_used, save_buyer_at, save_buyer_leg, save_stash,
    save_stash_count,
};
use crate::types::{BuyerLeg, DataKey, GeoZone, StashAgreement, StashScope, StashStatus};

const MAX_BUYERS_PAGE_LIMIT: u32 = 100;

const SETTLE_METHOD_WALLET: u32 = 1;
const SETTLE_METHOD_PASSKEY: u32 = 2;
const SETTLE_METHOD_HANDOVER_CODE: u32 = 3;
const SETTLE_METHOD_PERMISSIONLESS: u32 = 4;

const CANCEL_REASON_UNDERFUNDED_POOL: u32 = 1;
const CANCEL_REASON_ZERO_DELIVERIES: u32 = 2;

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
        supplier.require_auth();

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
            buyer_count: 0,
            outer_count: 0,
            total_weight: 0,
            attested_count: 0,
            released_count: 0,
            status: StashStatus::Pooling,
        };

        save_stash_count(&env, next_id);
        save_stash(&env, &agreement);

        StashCreated {
            stash_id: next_id,
            supplier: agreement.supplier,
            rider: agreement.rider,
            distributor: agreement.distributor,
            token: agreement.token,
            rider_base_fee: agreement.rider_base_fee,
            max_buyers: agreement.max_buyers,
        }
        .publish(&env);

        Ok(next_id)
    }

    /// 2. Join a pooling Stash within the destination geo-fence and deposit
    /// `goods_amount + delivery_deposit`, where `delivery_deposit` is computed
    /// on-chain in O(1) from the dynamic pooling curve (`quote_delivery_deposit`).
    /// Auto-locks in O(1) if `max_buyers` is reached and `total_delivery_deposited >= rider_base_fee`.
    #[allow(clippy::too_many_arguments)]
    pub fn join_and_fund(
        env: Env,
        stash_id: u64,
        buyer: Address,
        lat_e6: i64,
        lon_e6: i64,
        goods_amount: i128,
        passkey_pk: Option<BytesN<65>>,
        handover_hash: Option<BytesN<32>>,
    ) -> Result<StashStatus, StashError> {
        buyer.require_auth();

        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Pooling {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.pooling_deadline {
            return Err(StashError::PoolingClosed);
        }
        if stash.buyer_count >= stash.max_buyers {
            return Err(StashError::StashFull);
        }
        if goods_amount <= 0 {
            return Err(StashError::InvalidAmount);
        }

        // O(1) duplicate buyer check.
        let leg_key = DataKey::BuyerLeg(stash_id, buyer.clone());
        if env.storage().persistent().has(&leg_key) {
            return Err(StashError::BuyerAlreadyJoined);
        }

        // If a passkey public key is provided, require uncompressed SEC1 prefix (0x04).
        if let Some(ref pk) = passkey_pk {
            if pk.get(0) != Some(0x04) {
                return Err(StashError::InvalidPasskeySignature);
            }
        }

        let ring = classify_point(&stash.to_zone, lat_e6, lon_e6)?;
        let in_outer_ring = ring == Ring::Outer;
        let buyer_index = stash.buyer_count;
        let delivery_deposit = compute_delivery_deposit(
            stash.rider_base_fee,
            buyer_index,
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

        let weight: u64 = if in_outer_ring {
            stash.to_zone.outer_fee_bps as u64
        } else {
            BPS_DENOMINATOR as u64
        };
        let new_total_weight = stash
            .total_weight
            .checked_add(weight)
            .ok_or(StashError::MathOverflow)?;
        let new_buyer_count = stash
            .buyer_count
            .checked_add(1)
            .ok_or(StashError::MathOverflow)?;
        let new_outer_count = if in_outer_ring {
            stash
                .outer_count
                .checked_add(1)
                .ok_or(StashError::MathOverflow)?
        } else {
            stash.outer_count
        };

        // Pull combined goods + delivery deposit into the contract.
        let token_client = token::Client::new(&env, &stash.token);
        token_client.transfer(&buyer, &env.current_contract_address(), &total_deposit);

        let leg = BuyerLeg {
            index: buyer_index,
            buyer: buyer.clone(),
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
            handover_hash,
        };

        save_buyer_leg(&env, stash_id, &leg);
        save_buyer_at(&env, stash_id, buyer_index, &buyer);

        stash.total_goods = new_total_goods;
        stash.total_delivery_deposited = new_total_delivery;
        stash.buyer_count = new_buyer_count;
        stash.outer_count = new_outer_count;
        stash.total_weight = new_total_weight;

        BuyerJoined {
            stash_id,
            buyer: buyer.clone(),
            index: buyer_index,
            in_outer_ring,
            goods_amount,
            delivery_deposit,
        }
        .publish(&env);

        // O(1) auto-lock when full and delivery pool covers rider_base_fee.
        if stash.buyer_count == stash.max_buyers
            && stash.total_delivery_deposited >= stash.rider_base_fee
        {
            finalize_lock(&mut stash)?;
            StashLocked {
                stash_id,
                buyer_count: stash.buyer_count,
                total_goods: stash.total_goods,
                total_delivery_deposited: stash.total_delivery_deposited,
            }
            .publish(&env);
        }

        save_stash(&env, &stash);
        Ok(stash.status)
    }

    /// 3. Permissionlessly lock a Stash in O(1) once full or after `pooling_deadline`.
    /// Transitions to `Locked` (finalizing lazy per-buyer fee parameters) if
    /// `total_delivery_deposited >= rider_base_fee`, or `Cancelled` after deadline
    /// if the delivery pool fell short.
    pub fn lock_stash(env: Env, stash_id: u64) -> Result<StashStatus, StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Pooling {
            return Err(StashError::InvalidStatus);
        }

        let now = env.ledger().timestamp();
        let is_full = stash.buyer_count >= stash.max_buyers;

        if !is_full && now <= stash.pooling_deadline {
            return Err(StashError::PoolingNotEnded);
        }

        if stash.total_delivery_deposited < stash.rider_base_fee {
            if now > stash.pooling_deadline {
                stash.status = StashStatus::Cancelled;
                save_stash(&env, &stash);
                StashCancelled {
                    stash_id,
                    reason_code: CANCEL_REASON_UNDERFUNDED_POOL,
                }
                .publish(&env);
                return Ok(StashStatus::Cancelled);
            }
            return Err(StashError::InsufficientDeliveryPool);
        }

        finalize_lock(&mut stash)?;
        save_stash(&env, &stash);
        StashLocked {
            stash_id,
            buyer_count: stash.buyer_count,
            total_goods: stash.total_goods,
            total_delivery_deposited: stash.total_delivery_deposited,
        }
        .publish(&env);
        Ok(StashStatus::Locked)
    }

    /// 4. Permissionlessly claim excess delivery deposit (`delivery_deposit - actual_delivery_fee`)
    /// for a buyer after the Stash is locked (O(1)). Funds are always transferred strictly
    /// to `buyer`, so any caller (buyer, rider, relayer, or sponsor) can trigger settlement.
    pub fn claim_savings(env: Env, stash_id: u64, buyer: Address) -> Result<i128, StashError> {
        let stash = load_stash(&env, stash_id)?;
        match stash.status {
            StashStatus::Locked | StashStatus::Completed | StashStatus::PartiallySettled => {}
            _ => return Err(StashError::InvalidStatus),
        }

        let mut leg = load_buyer_leg(&env, stash_id, &buyer)?;
        if leg.savings_claimed {
            return Err(StashError::SavingsAlreadyClaimed);
        }

        let actual_fee = compute_actual_delivery_fee(&stash, &leg)?;
        let excess = leg
            .delivery_deposit
            .checked_sub(actual_fee)
            .ok_or(StashError::MathOverflow)?;
        if excess <= 0 {
            return Err(StashError::NoSavingsToClaim);
        }

        // Checks-effects-interactions: mark claimed and persist before token transfer.
        leg.actual_delivery_fee = actual_fee;
        leg.savings_claimed = true;
        save_buyer_leg(&env, stash_id, &leg);

        let token_client = token::Client::new(&env, &stash.token);
        token_client.transfer(&env.current_contract_address(), &buyer, &excess);

        SavingsClaimed {
            stash_id,
            buyer,
            excess_amount: excess,
        }
        .publish(&env);

        Ok(excess)
    }

    /// 5. Rider attests that all goods were picked up from the supplier at the origin zone.
    /// Releases NO funds; unlocks per-buyer delivery confirmation (O(1)).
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
        OriginHandoverAttested {
            stash_id,
            rider: stash.rider,
        }
        .publish(&env);
        Ok(())
    }

    /// 6. Buyer attests receipt of their delivery leg using their Stellar wallet
    /// (only after the rider has confirmed pickup) and atomically releases BOTH
    /// `goods_amount` to the supplier AND `actual_delivery_fee` to the rider and distributor (O(1)).
    /// Must occur before `grace_deadline`.
    pub fn attest_buyer_delivery(
        env: Env,
        stash_id: u64,
        buyer: Address,
    ) -> Result<i128, StashError> {
        buyer.require_auth();

        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Locked {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.grace_deadline {
            return Err(StashError::DeliveryWindowClosed);
        }
        if !stash.origin_handover_attested {
            return Err(StashError::OriginHandoverNotAttested);
        }

        let mut leg = load_buyer_leg(&env, stash_id, &buyer)?;
        if leg.delivered_attested {
            return Err(StashError::DeliveryAlreadyAttested);
        }

        leg.delivered_attested = true;
        stash.attested_count = stash
            .attested_count
            .checked_add(1)
            .ok_or(StashError::MathOverflow)?;
        settle_buyer_delivery_leg(&env, &mut stash, &mut leg, SETTLE_METHOD_WALLET)
    }

    /// 7. Buyer attests receipt of their delivery leg using a native WebAuthn P-256
    /// passkey signature verified on-chain via Soroban's `secp256r1_verify` (only after
    /// the rider has confirmed pickup), and atomically releases BOTH `goods_amount`
    /// to the supplier AND `actual_delivery_fee` to the rider and distributor (O(1)).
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
    ) -> Result<i128, StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        if stash.status != StashStatus::Locked {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.grace_deadline {
            return Err(StashError::DeliveryWindowClosed);
        }
        if !stash.origin_handover_attested {
            return Err(StashError::OriginHandoverNotAttested);
        }

        let mut leg = load_buyer_leg(&env, stash_id, &buyer)?;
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

        // Effects: record used nonce, mark buyer leg attested, and auto-release goods + freight.
        mark_nonce_used(&env, stash_id, &buyer, nonce);
        leg.delivered_attested = true;
        stash.attested_count = stash
            .attested_count
            .checked_add(1)
            .ok_or(StashError::MathOverflow)?;
        settle_buyer_delivery_leg(&env, &mut stash, &mut leg, SETTLE_METHOD_PASSKEY)
    }

    /// 7b. Rider claims a buyer's delivery leg using the buyer's doorstep handover
    /// secret (scanned from the buyer's QR code or entered from their handover PIN).
    /// Verifies `sha256(handover_secret) == leg.handover_hash` on-chain with
    /// `stash.rider.require_auth()` (mutual protection: buyer controls the secret,
    /// rider signs and sees instant ~5s on-chain finality) and atomically releases
    /// BOTH `goods_amount` to the supplier AND `actual_delivery_fee` to the rider
    /// and distributor (O(1)). Must occur after pickup and before `grace_deadline`.
    pub fn claim_delivery_with_code(
        env: Env,
        stash_id: u64,
        buyer: Address,
        handover_secret: Bytes,
    ) -> Result<i128, StashError> {
        let mut stash = load_stash(&env, stash_id)?;
        stash.rider.require_auth();

        if stash.status != StashStatus::Locked {
            return Err(StashError::InvalidStatus);
        }
        if env.ledger().timestamp() > stash.grace_deadline {
            return Err(StashError::DeliveryWindowClosed);
        }
        if !stash.origin_handover_attested {
            return Err(StashError::OriginHandoverNotAttested);
        }

        let mut leg = load_buyer_leg(&env, stash_id, &buyer)?;
        if leg.delivered_attested {
            return Err(StashError::DeliveryAlreadyAttested);
        }

        let expected_hash = leg
            .handover_hash
            .clone()
            .ok_or(StashError::HandoverHashNotRegistered)?;
        let actual_hash = env.crypto().sha256(&handover_secret);
        if actual_hash.to_bytes() != expected_hash {
            return Err(StashError::InvalidHandoverCode);
        }

        leg.delivered_attested = true;
        stash.attested_count = stash
            .attested_count
            .checked_add(1)
            .ok_or(StashError::MathOverflow)?;
        settle_buyer_delivery_leg(&env, &mut stash, &mut leg, SETTLE_METHOD_HANDOVER_CODE)
    }

    /// 8. Permissionlessly release a buyer's goods + delivery fee if attested and
    /// not yet released (retained for compatibility; `attest_buyer_delivery` and
    /// `attest_buyer_delivery_passkey` auto-release atomically).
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

        let mut leg = load_buyer_leg(&env, stash_id, &buyer)?;
        if !leg.delivered_attested {
            return Err(StashError::DeliveryNotAttested);
        }
        if leg.delivery_released {
            return Err(StashError::DeliveryAlreadyReleased);
        }

        settle_buyer_delivery_leg(&env, &mut stash, &mut leg, SETTLE_METHOD_PERMISSIONLESS)
    }

    /// 9. Claim eligible refund for a buyer in O(1) when a Stash is `Cancelled`
    /// (failed pooling or zero buyer deliveries confirmed past `grace_deadline`) or
    /// `PartiallySettled` (some buyer legs delivered before `grace_deadline`).
    pub fn claim_refund(env: Env, stash_id: u64, buyer: Address) -> Result<i128, StashError> {
        buyer.require_auth();

        let mut stash = load_stash(&env, stash_id)?;
        let mut leg = load_buyer_leg(&env, stash_id, &buyer)?;

        if leg.refunded {
            return Err(StashError::AlreadyRefunded);
        }

        let now = env.ledger().timestamp();
        let mut cancel_reason: Option<u32> = None;
        match stash.status {
            StashStatus::Pooling => {
                if now > stash.pooling_deadline
                    && stash.total_delivery_deposited < stash.rider_base_fee
                {
                    stash.status = StashStatus::Cancelled;
                    cancel_reason = Some(CANCEL_REASON_UNDERFUNDED_POOL);
                } else {
                    return Err(StashError::InvalidStatus);
                }
            }
            StashStatus::Locked => {
                if now <= stash.grace_deadline {
                    return Err(StashError::DeliveryDeadlineNotPassed);
                }
                if stash.attested_count == 0 {
                    stash.status = StashStatus::Cancelled;
                    cancel_reason = Some(CANCEL_REASON_ZERO_DELIVERIES);
                } else {
                    stash.status = StashStatus::PartiallySettled;
                }
            }
            StashStatus::Cancelled | StashStatus::PartiallySettled => {}
            StashStatus::Completed => return Err(StashError::NothingToRefund),
        }

        let actual_fee = if stash.status == StashStatus::PartiallySettled || leg.savings_claimed {
            compute_actual_delivery_fee(&stash, &leg)?
        } else {
            0
        };

        let refund_amount = match stash.status {
            StashStatus::Cancelled => {
                // If the buyer already claimed delivery savings while Locked before
                // zero-delivery expiry, only actual_delivery_fee remains in escrow.
                let remaining_delivery = if leg.savings_claimed {
                    actual_fee
                } else {
                    leg.delivery_deposit
                };
                leg.goods_amount
                    .checked_add(remaining_delivery)
                    .ok_or(StashError::MathOverflow)?
            }
            StashStatus::PartiallySettled => {
                // Supplier is paid per-buyer on delivery confirmation, so unattested
                // buyers recover BOTH their goods_amount and actual_delivery_fee.
                let unattested_goods = if !leg.delivered_attested {
                    leg.goods_amount
                } else {
                    0
                };
                let unattested_delivery = if !leg.delivered_attested {
                    actual_fee
                } else {
                    0
                };
                let unclaimed_savings = if !leg.savings_claimed {
                    leg.delivery_deposit
                        .checked_sub(actual_fee)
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
        if actual_fee > 0 {
            leg.actual_delivery_fee = actual_fee;
        }
        save_buyer_leg(&env, stash_id, &leg);
        save_stash(&env, &stash);

        let token_client = token::Client::new(&env, &stash.token);
        token_client.transfer(&env.current_contract_address(), &buyer, &refund_amount);

        if let Some(reason_code) = cancel_reason {
            StashCancelled {
                stash_id,
                reason_code,
            }
            .publish(&env);
        }
        RefundClaimed {
            stash_id,
            buyer,
            refund_amount,
        }
        .publish(&env);

        Ok(refund_amount)
    }

    /// 11. Read lightweight O(1) StashAgreement metadata by ID.
    pub fn get_stash(env: Env, stash_id: u64) -> Result<StashAgreement, StashError> {
        load_stash(&env, stash_id)
    }

    /// 12. Read a single buyer's leg in O(1), with lazy `actual_delivery_fee` populated
    /// once the Stash is no longer Pooling.
    pub fn get_buyer_leg(
        env: Env,
        stash_id: u64,
        buyer: Address,
    ) -> Result<BuyerLeg, StashError> {
        let stash = load_stash(&env, stash_id)?;
        let leg = load_buyer_leg(&env, stash_id, &buyer)?;
        resolve_buyer_leg(&stash, leg)
    }

    /// 13. Read a paginated slice of BuyerLegs for UI / map / oversight views.
    /// Capped at `MAX_BUYERS_PAGE_LIMIT` (100) per call so reads stay bounded.
    pub fn get_buyers_page(
        env: Env,
        stash_id: u64,
        offset: u32,
        limit: u32,
    ) -> Result<Vec<BuyerLeg>, StashError> {
        let stash = load_stash(&env, stash_id)?;
        let mut out = Vec::new(&env);
        if offset >= stash.buyer_count || limit == 0 {
            return Ok(out);
        }

        let capped = if limit > MAX_BUYERS_PAGE_LIMIT {
            MAX_BUYERS_PAGE_LIMIT
        } else {
            limit
        };
        let end = offset.saturating_add(capped).min(stash.buyer_count);

        let mut i = offset;
        while i < end {
            if let Some(addr) = env
                .storage()
                .persistent()
                .get::<DataKey, Address>(&DataKey::BuyerAt(stash_id, i))
            {
                let leg = load_buyer_leg(&env, stash_id, &addr)?;
                out.push_back(resolve_buyer_leg(&stash, leg)?);
            }
            i += 1;
        }
        Ok(out)
    }

    /// 14. Read the total number of created Stashes.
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
    /// at `(lat_e6, lon_e6)` will pay under the dynamic pooling curve (O(1)).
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
        if stash.buyer_count >= stash.max_buyers {
            return Err(StashError::StashFull);
        }
        let ring = classify_point(&stash.to_zone, lat_e6, lon_e6)?;
        compute_delivery_deposit(
            stash.rider_base_fee,
            stash.buyer_count,
            ring == Ring::Outer,
            stash.to_zone.outer_fee_bps,
        )
    }
}

/// Marks a buyer leg as released in O(1), completes the Stash when
/// `released_count == buyer_count`, persists state, and atomically transfers
/// `goods_amount` to `supplier`, `actual_delivery_fee` split between `rider`
/// and `distributor`, and any unclaimed delivery savings (`delivery_deposit - actual_delivery_fee`)
/// back to `leg.buyer` (checks-effects-interactions).
fn settle_buyer_delivery_leg(
    env: &Env,
    stash: &mut StashAgreement,
    leg: &mut BuyerLeg,
    method: u32,
) -> Result<i128, StashError> {
    let goods = leg.goods_amount;
    let fee = compute_actual_delivery_fee(stash, leg)?;
    let total_released = goods.checked_add(fee).ok_or(StashError::MathOverflow)?;
    let dist_share = fee
        .checked_mul(stash.distributor_bps as i128)
        .ok_or(StashError::MathOverflow)?
        / BPS_DENOMINATOR;
    let rider_share = fee
        .checked_sub(dist_share)
        .ok_or(StashError::MathOverflow)?;

    let unclaimed_savings = if !leg.savings_claimed {
        leg.delivery_deposit
            .checked_sub(fee)
            .ok_or(StashError::MathOverflow)?
    } else {
        0
    };

    leg.actual_delivery_fee = fee;
    leg.delivery_released = true;
    leg.savings_claimed = true;
    stash.released_count = stash
        .released_count
        .checked_add(1)
        .ok_or(StashError::MathOverflow)?;
    if stash.status == StashStatus::Locked
        && stash.buyer_count > 0
        && stash.released_count == stash.buyer_count
    {
        stash.status = StashStatus::Completed;
    }

    save_buyer_leg(env, stash.id, leg);
    save_stash(env, stash);

    let token_client = token::Client::new(env, &stash.token);
    let self_addr = env.current_contract_address();
    if goods > 0 {
        token_client.transfer(&self_addr, &stash.supplier, &goods);
    }
    if rider_share > 0 {
        token_client.transfer(&self_addr, &stash.rider, &rider_share);
    }
    if dist_share > 0 {
        token_client.transfer(&self_addr, &stash.distributor, &dist_share);
    }
    if unclaimed_savings > 0 {
        token_client.transfer(&self_addr, &leg.buyer, &unclaimed_savings);
        SavingsClaimed {
            stash_id: stash.id,
            buyer: leg.buyer.clone(),
            excess_amount: unclaimed_savings,
        }
        .publish(env);
    }

    DeliverySettled {
        stash_id: stash.id,
        buyer: leg.buyer.clone(),
        goods_amount: goods,
        rider_share,
        distributor_share: dist_share,
        method,
    }
    .publish(env);

    Ok(total_released)
}
