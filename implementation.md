# Stash Contract Implementation Tracker

Contract: `contracts/stash/src/lib.rs`
Types: `contracts/stash/src/types.rs`
Errors: `contracts/stash/src/errors.rs`
Geo helper: `contracts/stash/src/geo.rs`

---

## Completed

- [x] **1. `create_stash`** — validates zones, bps, amounts, `max_buyers`, deadlines; persists `StashAgreement` under incrementing `StashCount`.
- [x] **2. `join_and_fund`** — `buyer.require_auth()`, geo-fence ring check (`Core` / `Outer` / `OutsideGeoFence`), contract-enforced dynamic pooling `delivery_deposit` (`max(33.34%, ceil(3 / (k + 3)))`, outer scaled by `outer_fee_bps` capped at `100%`), optional `0x04` P-256 passkey check, token pull, auto-lock when full + funded.
- [x] **3. `lock_stash`** — permissionless lock once full or past `pooling_deadline`; computes weighted `actual_delivery_fee` (`Locked`) or cancels if underfunded past deadline (`Cancelled`).
- [x] **4. `claim_savings`** — `buyer.require_auth()`, returns `delivery_deposit - actual_delivery_fee` once `Locked` / `Completed` / `PartiallySettled` (checks-effects-interactions).
- [x] **5. `attest_origin_handover`** — `rider.require_auth()`, marks `origin_handover_attested = true` while `Locked`.
- [x] **6. `release_origin_handover`** — permissionless, CEI, transfers `total_goods` to `supplier` once attested; transitions to `Completed` if all buyer legs are also released.
- [x] **7. `attest_buyer_delivery`** — `buyer.require_auth()`, marks `leg.delivered_attested = true` while `Locked`.
- [x] **8. `attest_buyer_delivery_passkey`** — native WebAuthn P-256 `secp256r1_verify` over `sha256(authenticatorData || sha256(clientDataJSON))`, verifies UP flag, base64url challenge bound to `(contract_id, stash_id, buyer, nonce)`, and marks nonce used.
- [x] **9. `release_buyer_delivery`** — permissionless, CEI, splits `actual_delivery_fee` between `rider` and `distributor` (`distributor_bps`), transitions to `Completed` when origin handover and all buyer legs are released.
- [x] **10. `claim_refund`** — `buyer.require_auth()`, CEI, resolves `Pooling`/`Locked` past deadline to `Cancelled` or `PartiallySettled`, refunds exact remaining unreleased amounts (accounting for any already-claimed savings).
- [x] **11. `get_stash`** — returns `StashAgreement` by `stash_id`.
- [x] **12. `get_stash_count`** — returns total created stashes.
- [x] **13. `get_passkey_challenge`** — view helper returning the 32-byte WebAuthn challenge digest for `(contract_id, stash_id, buyer, nonce)`.
- [x] **14. `quote_delivery_deposit`** — view helper returning the exact dynamic `delivery_deposit` for the next buyer at `(lat_e6, lon_e6)` (`100% → 75% → 60% → 50% → 42.86% → 37.5% → 33.34%` floor; outer ring scaled by `outer_fee_bps`, capped at `100%`).

---

## Test Suite Checklist (17/17 Passing)

- [x] **Happy path end-to-end**: `create` → core + outer `join_and_fund` → auto-lock → `claim_savings` → `attest_origin_handover` + `release_origin_handover` (supplier paid) → progressive `attest_buyer_delivery` + `release_buyer_delivery` (rider + distributor split) → `Completed`, contract balance `0`.
- [x] **Solo fallback end-to-end**: 1 buyer locks after `pooling_deadline` → full origin + delivery release → `Completed`, balance `0`.
- [x] **Dynamic delivery deposit curve**: verifies `quote_delivery_deposit` and `join_and_fund` across `k = 0..7` for both Core (`100% → 75% → 60% → 50% → 42.86% → 37.5% → 33.34%`) and Outer (`1.5×`, capped at `100%`), plus exact `claim_savings` reconciliation to `0`.
- [x] **Grace period & hard cutoff invariants**: late attestations allowed during `(delivery_deadline, grace_deadline]` while `claim_refund` is blocked; after `grace_deadline`, new attestations return `DeliveryWindowClosed`, unattested legs refund cleanly, and already-attested legs remain releasable in `PartiallySettled`.
- [x] **Empty expired pool**: 0 buyers past `pooling_deadline` → `lock_stash` transitions to `Cancelled`.
- [x] **`PartiallySettled` refund**: past `grace_deadline` with origin handover + 2 of 3 buyers cleared → 3rd buyer refunds their unreleased `actual_delivery_fee` (and any unclaimed savings) while cleared legs stay final, balance `0`.
- [x] **Locked-but-never-fulfilled refund**: past `grace_deadline` with zero releases → transitions to `Cancelled` → buyers recover 100% (including when one buyer already claimed savings), balance `0`.
- [x] **Adversarial invariants**: double handover release, double delivery release, double refund, unauthorized rider/buyer attestation, release before attestation, refund before `grace_deadline`, refund on `Completed`.
- [x] **Native P-256 passkey attestation**: valid WebAuthn P-256 signature attests delivery and unlocks release, unregistered passkey rejected (`PasskeyNotRegistered`), tampered challenge or missing UP flag rejected (`InvalidPasskeySignature`), replay rejected.
- [x] **Permissionless Test USDC (`contracts/test_usdc`)**: SEP-41 token with public testnet `mint` faucet (`test_mint_and_transfer`).

---

## Phase 4 — Stellar Testnet Deployment & Live Smoke Run (Complete)

- [x] **Step 19 — `hangr_test_usdc` deployed**: `CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC`
- [x] **Step 20 — `hangr_stash` deployed**: `CA3Q3VQ5YZC67AEHKK6ZF3R24MBJTVXZ4GRXLM6OSF7CNCVX6GSCTN2R`
- [x] **Step 21 — Live Testnet smoke run (Stash #1, Nairobi Gikomba → Kilimani)**: all 18 transactions confirmed on Stellar Testnet, `status == Completed`, contract balance `0`, exact payouts (`$1,000` supplier, `$45.000001` rider, `$14.999999` distributor). Full record in `deployments/testnet.json`.
