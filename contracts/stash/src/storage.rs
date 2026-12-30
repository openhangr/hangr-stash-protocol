use soroban_sdk::{Address, Env};

use crate::errors::StashError;
use crate::types::{BuyerLeg, DataKey, StashAgreement};

// ~17,280 ledgers/day at ~5s ledger close time.
// Extend persistent & instance entries to 30 days whenever remaining TTL < 7 days.
pub const TTL_THRESHOLD_LEDGERS: u32 = 17_280 * 7;
pub const TTL_EXTEND_TO_LEDGERS: u32 = 17_280 * 30;

pub fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
}

pub fn bump_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD_LEDGERS, TTL_EXTEND_TO_LEDGERS);
}

pub fn save_stash_count(env: &Env, count: u64) {
    let key = DataKey::StashCount;
    env.storage().persistent().set(&key, &count);
    bump_persistent(env, &key);
    bump_instance(env);
}

pub fn load_stash(env: &Env, stash_id: u64) -> Result<StashAgreement, StashError> {
    env.storage()
        .persistent()
        .get(&DataKey::Stash(stash_id))
        .ok_or(StashError::StashNotFound)
}

pub fn save_stash(env: &Env, stash: &StashAgreement) {
    let key = DataKey::Stash(stash.id);
    env.storage().persistent().set(&key, stash);
    bump_persistent(env, &key);
    bump_instance(env);
}

pub fn load_buyer_leg(
    env: &Env,
    stash_id: u64,
    buyer: &Address,
) -> Result<BuyerLeg, StashError> {
    env.storage()
        .persistent()
        .get(&DataKey::BuyerLeg(stash_id, buyer.clone()))
        .ok_or(StashError::BuyerNotFound)
}

pub fn save_buyer_leg(env: &Env, stash_id: u64, leg: &BuyerLeg) {
    let key = DataKey::BuyerLeg(stash_id, leg.buyer.clone());
    env.storage().persistent().set(&key, leg);
    bump_persistent(env, &key);
}

pub fn save_buyer_at(env: &Env, stash_id: u64, index: u32, buyer: &Address) {
    let key = DataKey::BuyerAt(stash_id, index);
    env.storage().persistent().set(&key, buyer);
    bump_persistent(env, &key);
}

pub fn mark_nonce_used(env: &Env, stash_id: u64, buyer: &Address, nonce: u64) {
    let key = DataKey::UsedNonce(stash_id, buyer.clone(), nonce);
    env.storage().persistent().set(&key, &true);
    bump_persistent(env, &key);
}
