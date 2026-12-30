use soroban_sdk::{contractevent, Address};

/// Emitted when a new zero-admin geo-corridor Stash is created.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StashCreated {
    #[topic]
    pub stash_id: u64,
    pub supplier: Address,
    pub rider: Address,
    pub distributor: Address,
    pub token: Address,
    pub rider_base_fee: i128,
    pub max_buyers: u32,
}

/// Emitted when a buyer joins a pooling Stash and deposits goods + delivery funds.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BuyerJoined {
    #[topic]
    pub stash_id: u64,
    #[topic]
    pub buyer: Address,
    pub index: u32,
    pub in_outer_ring: bool,
    pub goods_amount: i128,
    pub delivery_deposit: i128,
}

/// Emitted when a Stash locks (either via auto-lock at max_buyers or permissionless lock_stash).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StashLocked {
    #[topic]
    pub stash_id: u64,
    pub buyer_count: u32,
    pub total_goods: i128,
    pub total_delivery_deposited: i128,
}

/// Emitted when a Stash transitions to Cancelled.
/// `reason_code`: 1 = underfunded pooling past deadline, 2 = zero deliveries past grace deadline.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StashCancelled {
    #[topic]
    pub stash_id: u64,
    pub reason_code: u32,
}

/// Emitted when a buyer reclaims excess delivery deposit after lock.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SavingsClaimed {
    #[topic]
    pub stash_id: u64,
    #[topic]
    pub buyer: Address,
    pub excess_amount: i128,
}

/// Emitted when the rider confirms pickup from the supplier at the origin zone.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OriginHandoverAttested {
    #[topic]
    pub stash_id: u64,
    #[topic]
    pub rider: Address,
}

/// Emitted when a buyer's delivery leg atomically settles goods -> supplier and freight -> rider + distributor.
/// `method`: 1 = wallet, 2 = passkey (secp256r1), 3 = handover_code (hashlock QR/PIN), 4 = permissionless release.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeliverySettled {
    #[topic]
    pub stash_id: u64,
    #[topic]
    pub buyer: Address,
    pub goods_amount: i128,
    pub rider_share: i128,
    pub distributor_share: i128,
    pub method: u32,
}

/// Emitted when a buyer claims a refund on a Cancelled or PartiallySettled Stash.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RefundClaimed {
    #[topic]
    pub stash_id: u64,
    #[topic]
    pub buyer: Address,
    pub refund_amount: i128,
}
