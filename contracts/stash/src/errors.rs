use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum StashError {
    // 1. Lookup & Identity
    StashNotFound = 1,
    Unauthorized = 2,
    BuyerNotFound = 3,
    BuyerAlreadyJoined = 4,

    // 2. Creation & Parameter Validation
    InvalidAmount = 5,
    InvalidBps = 6,
    InvalidMaxBuyers = 7,
    InvalidGeoZone = 8,
    InvalidDeadlines = 9,

    // 3. Geo-Fence & Pooling
    OutsideGeoFence = 10,
    StashFull = 11,
    PoolingClosed = 12,
    PoolingNotEnded = 13,
    InsufficientDeliveryPool = 14,
    DeliveryFeeExceedsDeposit = 15,

    // 4. Lifecycle State Guard
    InvalidStatus = 16,

    // 5. Savings, Handover & Progressive Settlement
    SavingsAlreadyClaimed = 17,
    NoSavingsToClaim = 18,
    OriginHandoverAlreadyAttested = 19,
    OriginHandoverNotAttested = 20,
    OriginHandoverAlreadyReleased = 21,
    DeliveryAlreadyAttested = 22,
    DeliveryNotAttested = 23,
    DeliveryAlreadyReleased = 24,

    // 6. Refunds & Deadlines
    DeliveryDeadlineNotPassed = 25,
    AlreadyRefunded = 26,
    NothingToRefund = 27,

    // 7. WebAuthn Passkey Attestation
    PasskeyNotRegistered = 28,
    NonceAlreadyUsed = 29,
    InvalidPasskeySignature = 30,

    // 8. Arithmetic Safety
    MathOverflow = 31,

    // 9. Delivery Window Cutoff
    DeliveryWindowClosed = 32,

    // 10. Handover Hashlock (QR / PIN)
    HandoverHashNotRegistered = 33,
    InvalidHandoverCode = 34,
}
