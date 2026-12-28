use soroban_sdk::{Address, Env};

use crate::errors::StashError;
use crate::types::{BuyerLeg, DataKey, StashAgreement};

pub fn load_stash(env: &Env, stash_id: u64) -> Result<StashAgreement, StashError> {
    env.storage()
        .persistent()
        .get(&DataKey::Stash(stash_id))
        .ok_or(StashError::StashNotFound)
}

pub fn save_stash(env: &Env, stash: &StashAgreement) {
    env.storage()
        .persistent()
        .set(&DataKey::Stash(stash.id), stash);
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
    env.storage()
        .persistent()
        .set(&DataKey::BuyerLeg(stash_id, leg.buyer.clone()), leg);
}
