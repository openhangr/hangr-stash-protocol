# Hangr Stash Protocol — Error Catalog

All contract errors are defined in [`contracts/stash/src/errors.rs`](contracts/stash/src/errors.rs) as `StashError` (`#[contracterror]`, `#[repr(u32)]`).

---

## 1. Lookup & Identity

| Code | Variant | Meaning |
| --- | --- | --- |
| `1` | `StashNotFound` | No `StashAgreement` exists in storage for the given `stash_id`. |
| `2` | `Unauthorized` | The caller is not the authorized participant for this action (e.g., someone other than `rider`, `buyer`, etc.). |
| `3` | `BuyerNotFound` | The provided buyer address is not a participant (`BuyerLeg`) in this stash. |
| `4` | `BuyerAlreadyJoined` | The buyer has already joined and funded a leg in this stash (duplicate joins are blocked). |

---

## 2. Creation & Parameter Validation

| Code | Variant | Meaning |
| --- | --- | --- |
| `5` | `InvalidAmount` | A monetary amount is invalid (e.g., `rider_base_fee <= 0`, `goods_amount <= 0`, or `delivery_deposit <= 0`). |
| `6` | `InvalidBps` | A basis-point parameter is out of bounds (`distributor_bps > 10_000` or `outer_fee_bps < 10_000`). |
| `7` | `InvalidMaxBuyers` | `max_buyers` is `0` (must be at least `1`). |
| `8` | `InvalidGeoZone` | A `GeoZone` has out-of-range coordinates (`|lat_e6| > 90_000_000`, `|lng_e6| > 180_000_000`) or invalid radii (`core_radius_m == 0` or `outer_radius_m < core_radius_m`). |
| `9` | `InvalidDeadlines` | Deadlines are invalid (`pooling_deadline` not in the future, `delivery_deadline <= pooling_deadline`, or `grace_deadline < delivery_deadline`). |

---

## 3. Geo-Fence & Pooling

| Code | Variant | Meaning |
| --- | --- | --- |
| `10` | `OutsideGeoFence` | The buyer's drop-off coordinates fall outside `to_zone.outer_radius_m`. |
| `11` | `StashFull` | `buyers.len()` has already reached `max_buyers`; no additional buyers can join. |
| `12` | `PoolingClosed` | The current ledger timestamp has passed `pooling_deadline`, so new joins are no longer accepted. |
| `13` | `PoolingNotEnded` | `lock_stash` was called before `pooling_deadline` while the stash is not yet full. |
| `14` | `InsufficientDeliveryPool` | Reserved for pool-funding checks when total delivery deposits cannot cover `rider_base_fee`. *(Note: after `pooling_deadline`, `lock_stash` transitions an underfunded pool to `Cancelled` instead of reverting.)* |
| `15` | `DeliveryFeeExceedsDeposit` | A buyer's calculated `actual_delivery_fee` at lock time exceeds their deposited `delivery_deposit` (safety guard ensuring no buyer is ever charged more than they committed). |

---

## 4. Lifecycle State Guard

| Code | Variant | Meaning |
| --- | --- | --- |
| `16` | `InvalidStatus` | The stash is not in the required `StashStatus` for the called function (e.g., joining after `Locked`, releasing before `Locked`, or claiming savings while still `Pooling`). |

---

## 5. Savings, Handover & Progressive Settlement

| Code | Variant | Meaning |
| --- | --- | --- |
| `17` | `SavingsAlreadyClaimed` | The buyer has already claimed their excess `delivery_deposit - actual_delivery_fee`. |
| `18` | `NoSavingsToClaim` | The buyer's `delivery_deposit` equals their `actual_delivery_fee`, leaving `0` savings to claim. |
| `19` | `OriginHandoverAlreadyAttested` | The rider has already attested origin handover for this stash. |
| `20` | `OriginHandoverNotAttested` | `release_origin_handover` was called before the rider attested origin handover. |
| `21` | `OriginHandoverAlreadyReleased` | `total_goods` has already been released to the supplier (blocks double payout). |
| `22` | `DeliveryAlreadyAttested` | This buyer's delivery leg has already been attested. |
| `23` | `DeliveryNotAttested` | `release_buyer_delivery` was called before this buyer attested delivery. |
| `24` | `DeliveryAlreadyReleased` | This buyer's `actual_delivery_fee` has already been released to the rider/distributor (blocks double payout). |

---

## 6. Refunds & Deadlines

| Code | Variant | Meaning |
| --- | --- | --- |
| `25` | `DeliveryDeadlineNotPassed` | `claim_refund` was called on a `Locked` stash before `grace_deadline` has passed. |
| `26` | `AlreadyRefunded` | This buyer has already claimed their refund for this stash (blocks double refund). |
| `27` | `NothingToRefund` | The buyer has `0` refundable balance (e.g., their goods, delivery leg, and savings were all already attested, settled, or claimed). |
| `32` | `DeliveryWindowClosed` | Rider or buyer attempted to submit a new origin handover or delivery attestation after `grace_deadline`. |

---

## 7. WebAuthn Passkey Attestation

| Code | Variant | Meaning |
| --- | --- | --- |
| `28` | `PasskeyNotRegistered` | The buyer did not register a 65-byte uncompressed P-256 `passkey_pubkey` when joining, so passkey attestation cannot be used. |
| `29` | `NonceAlreadyUsed` | The `(stash_id, buyer, nonce)` tuple was already consumed (blocks signature replay). |
| `30` | `InvalidPasskeySignature` | The WebAuthn `client_data_json` challenge did not match the expected domain-bound hash, or the P-256 signature verification failed. |

---

## 8. Arithmetic Safety

| Code | Variant | Meaning |
| --- | --- | --- |
| `31` | `MathOverflow` | A checked integer operation (`checked_add`, `checked_sub`, `checked_mul`, `checked_div`) overflowed or underflowed. |
