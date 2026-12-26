use soroban_sdk::{contracttype, Address, BytesN, Vec};

/// Geographic scale of the collective delivery corridor.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StashScope {
    CrossWard,
    CrossRegion,
    CrossCountry,
}

/// Deterministic lifecycle state of a Stash settlement agreement.
/// Zero-admin: transitions are driven strictly by participant actions and ledger time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StashStatus {
    /// Open for geo-fenced buyers to join and deposit goods + delivery funds.
    Pooling,
    /// Pool locked (max buyers reached or deadline passed with rider fee covered).
    /// Delivery fees are finalized, savings are claimable, and fulfillment is active.
    Locked,
    /// Origin handover released AND every buyer's delivery leg is cleared.
    Completed,
    /// Delivery deadline passed after Lock with some legs/handover released and others not.
    /// Cleared legs remain final; undelivered buyers can refund their unreleased legs.
    PartiallySettled,
    /// Pooling deadline passed without covering rider_base_fee, OR delivery deadline passed
    /// with zero legs/handover released. 100% refundable.
    Cancelled,
}

/// Circular geo-fence with concentric core and outer rings.
/// Coordinates are stored as integer micro-degrees (degrees * 1_000_000).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GeoZone {
    pub lat_e6: i64,
    pub lon_e6: i64,
    /// Inner radius in meters (1.0x delivery weight = 10_000 bps).
    pub core_radius_m: u32,
    /// Outer radius in meters (>= core_radius_m). Buyers between core and outer
    /// pay `outer_fee_bps` weight; beyond outer is rejected with `OutsideGeoFence`.
    pub outer_radius_m: u32,
    /// Delivery weight multiplier in basis points for outer-ring buyers (e.g. 15_000 = 1.5x).
    pub outer_fee_bps: u32,
}

/// Per-buyer commitment and progressive settlement state within a Stash.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BuyerLeg {
    pub buyer: Address,
    pub lat_e6: i64,
    pub lon_e6: i64,
    pub in_outer_ring: bool,
    pub goods_amount: i128,
    pub delivery_deposit: i128,
    /// Finalized delivery share computed when the stash locks.
    pub actual_delivery_fee: i128,
    /// True once excess (delivery_deposit - actual_delivery_fee) has been claimed.
    pub savings_claimed: bool,
    /// True once the buyer attests receipt (via wallet or native P-256 passkey).
    pub delivered_attested: bool,
    /// True once this buyer's actual_delivery_fee has been released to rider/distributor.
    pub delivery_released: bool,
    /// True once eligible refund has been claimed by this buyer.
    pub refunded: bool,
    /// Optional uncompressed P-256 public key (0x04 || X || Y) for WebAuthn attestation.
    pub passkey_pk: Option<BytesN<65>>,
}

/// Ephemeral geo-corridor collective commerce settlement agreement.
/// Explicitly contains NO admin or owner field.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StashAgreement {
    pub id: u64,
    pub scope: StashScope,
    pub token: Address,
    pub from_zone: GeoZone,
    pub to_zone: GeoZone,
    pub supplier: Address,
    pub rider: Address,
    pub distributor: Address,
    /// Share of each released delivery fee routed to the distributor (0..=10_000 bps).
    /// Remainder goes to the rider.
    pub distributor_bps: u32,
    /// Minimum total delivery pool required to dispatch the rider (also solo fallback price).
    pub rider_base_fee: i128,
    pub max_buyers: u32,
    pub pooling_deadline: u64,
    /// Target delivery deadline; between `delivery_deadline` and `grace_deadline`
    /// late deliveries remain allowed while refunds stay locked.
    pub delivery_deadline: u64,
    /// Hard cutoff for delivery attestations; after `grace_deadline`, no new
    /// attestations are accepted and `claim_refund` opens for unattested legs.
    pub grace_deadline: u64,
    pub total_goods: i128,
    pub total_delivery_deposited: i128,
    pub origin_handover_attested: bool,
    pub origin_handover_released: bool,
    pub buyers: Vec<BuyerLeg>,
    pub status: StashStatus,
}

/// Persistent storage keys for the Stash contract.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    StashCount,
    Stash(u64),
    /// Tracks used WebAuthn passkey nonces per (stash_id, buyer, nonce) to prevent replay.
    UsedNonce(u64, Address, u64),
}
