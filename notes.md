# Hangr Stash Protocol — Stellar Hacks: Full Orbit Build Plan

**Target:** Stellar Hacks: Full Orbit (Deadline: **29 December 2026 · 11:00 PM EAT**)
**Repo:** `hangr-stash-protocol` (standalone)
**Core Demo:** Geo-corridor collective commerce (`CrossWard` / `CrossRegion` / `CrossCountry`). Buyers within concentric `core` (`1.0×`) and `outer` (`1.5×`) rings of a destination zone pool goods + shared rider fees into a zero-admin Soroban settlement contract, with solo fallback (no dangling contracts), dynamic delivery savings refunds on lock, origin handover payout to the supplier, progressive per-buyer "receive & pay" release to rider + distributor (via Stellar wallet or native WebAuthn P-256 `secp256r1_verify`), and deterministic `Completed` / `PartiallySettled` / `Cancelled` settlement.

---

## Phase 0 — Repo & Testnet Warmup
*Goal: Prove the build → deploy → invoke loop works on Stellar Testnet before writing real logic.*

- [x] **Step 1 — Create standalone repo**: Initialize `/Users/mar-tina/Desktop/hangr-stash-protocol` with `git` (`openhangr` / `martina@openhangr.com`) and folder layout (`contracts/stash`, `contracts/test-usdc`, `web`, `scripts`).
  - *Check*: Clean `git status` with initial commit.
- [x] **Step 2 — Set up Testnet deployer identity**: Configure `stellar` CLI for `testnet`, generate a `deployer` keypair, and fund it via Friendbot. (`GDIZDO2M44TPJQRXXVMGVRSPQPMM5PITY5NQYPBOMVJ4KK6662OKFGZJ`)
  - *Check*: `stellar keys address deployer` returns a `G...` address with testnet XLM balance.
- [x] **Step 3 — Scaffold Soroban Cargo workspace**: Set up `Cargo.toml` with `soroban-sdk` and a minimal hello-world contract.
  - *Check*: `stellar contract build` outputs a `.wasm` file with zero errors.
- [x] **Step 4 — Testnet ping deploy**: Deploy that hello-world `.wasm` to Testnet and invoke it once via CLI. (`CCAG5KJEWBFYS54M4LKGNDRNLYG2D3SANJACZCRGCX6QSTI7KPQE6UJ7`)
  - *Check*: CLI returns the response and the contract ID appears on Stellar Expert (testnet).

---

## Phase 1 — Contract Interface & Data Model
*Goal: Lock down the exact types, errors, and function signatures before writing any behavior.*

- [x] **Step 5 — Define storage types (`types.rs`)**:
  - `StashScope`: `CrossWard`, `CrossRegion`, `CrossCountry`
  - `StashStatus`: `Pooling`, `Locked`, `Completed`, `PartiallySettled`, `Cancelled`
  - `GeoZone`: `lat_e6`, `lon_e6`, `core_radius_m`, `outer_radius_m`, `outer_fee_bps`
  - `BuyerLeg`: `buyer`, `lat_e6`, `lon_e6`, `in_outer_ring`, `goods_amount`, `delivery_deposit`, `actual_delivery_fee`, `savings_claimed`, `delivered_attested`, `delivery_released`, `refunded`, `passkey_pk` (`Option<BytesN<65>>`)
  - `StashAgreement`: `id`, `scope`, `token`, `from_zone`, `to_zone`, `supplier`, `rider`, `distributor`, `distributor_bps`, `rider_base_fee`, `max_buyers`, `pooling_deadline`, `delivery_deadline`, `total_goods`, `total_delivery_deposited`, `origin_handover_attested`, `origin_handover_released`, `buyers`, `status` *(explicitly no admin/owner field)*
  - `DataKey`: `StashCount`, `Stash(u64)`, `UsedNonce(u64, Address, u64)`
  - *Check*: Compiles cleanly (`cargo test`).
- [x] **Step 6 — Define error enum (`errors.rs`)**:
  - 31 explicit `#[contracterror]` variants (`StashError`) aligned with `types.rs`: lookup/identity (`StashNotFound`, `Unauthorized`, `BuyerNotFound`, `BuyerAlreadyJoined`), creation/validation (`InvalidAmount`, `InvalidBps`, `InvalidMaxBuyers`, `InvalidGeoZone`, `InvalidDeadlines`), geo-fence/pooling (`OutsideGeoFence`, `StashFull`, `PoolingClosed`, `PoolingNotEnded`, `InsufficientDeliveryPool`, `DeliveryFeeExceedsDeposit`), lifecycle (`InvalidStatus`), settlement (`SavingsAlreadyClaimed`, `NoSavingsToClaim`, `OriginHandoverAlreadyAttested`, `OriginHandoverNotAttested`, `OriginHandoverAlreadyReleased`, `DeliveryAlreadyAttested`, `DeliveryNotAttested`, `DeliveryAlreadyReleased`), refunds (`DeliveryDeadlineNotPassed`, `AlreadyRefunded`, `NothingToRefund`), WebAuthn (`PasskeyNotRegistered`, `NonceAlreadyUsed`, `InvalidPasskeySignature`), and safety (`MathOverflow`).
  - *Check*: Compiles cleanly (`cargo test`).
- [x] **Step 7 — Stub the public contract functions (`lib.rs`)**:
  - `create_stash`, `join_and_fund`, `lock_stash`, `claim_savings`, `attest_origin_handover`, `release_origin_handover`, `attest_buyer_delivery`, `attest_buyer_delivery_passkey`, `release_buyer_delivery`, `claim_refund`, `get_stash`, `get_stash_count`
  - *Check*: `stellar contract build` succeeds with the full ABI stubbed.

---

## Phase 2 — Core Settlement Logic (One Function at a Time)
*Goal: Implement each state transition cleanly with strict checks-effects-interactions and pure-integer geo math.*

- [x] **Step 8 — Implement `create_stash` & pure-integer geo helper**: Validate geo zones (`outer_radius_m >= core_radius_m`, `outer_fee_bps >= 10_000`), deadlines (`delivery_deadline > pooling_deadline`), `rider_base_fee > 0`, `max_buyers > 0`, `distributor_bps <= 10_000`; persist agreement under incrementing `stash_id`; emit `StashCreated`.
  - *Check*: Compiles cleanly.
- [x] **Step 9 — Implement `join_and_fund`**: Require `buyer.require_auth()`, verify `Pooling` and before `pooling_deadline`, reject duplicate buyer or `max_buyers` reached, run pure-integer squared-distance check against `to_zone` (`core` vs `outer` vs `OutsideGeoFence`), pull `goods_amount + delivery_deposit` via `token::Client::transfer`, auto-lock if `buyers.len() == max_buyers` and `total_delivery_deposited >= rider_base_fee`.
  - *Check*: Compiles cleanly.
- [x] **Step 10 — Implement `lock_stash` & `claim_savings`**: Permissionless `lock_stash` once `now > pooling_deadline` (or full): if `total_delivery_deposited < rider_base_fee` → `Cancelled`; else compute weighted `actual_delivery_fee` per buyer (Core `10_000` bps vs Outer `outer_fee_bps`, capped by deposit, remainder dust assigned deterministically) and transition to `Locked`. `claim_savings` lets each buyer pull `delivery_deposit - actual_delivery_fee` immediately after lock.
  - *Check*: Compiles cleanly.
- [x] **Step 11 — Implement `attest_origin_handover` & `release_origin_handover`**: Rider attests parcel pickup from `from_zone` (`rider.require_auth()`), unlocking immediate release of `total_goods` to `supplier` (checks-effects-interactions).
  - *Check*: Compiles cleanly.
- [x] **Step 12 — Implement `attest_buyer_delivery`, `release_buyer_delivery`, & `claim_refund`**:
  - Buyer attests own receipt (`buyer.require_auth()`) → `release_buyer_delivery` immediately splits that buyer's `actual_delivery_fee` between `rider` and `distributor` (`distributor_bps`). When origin handover AND all buyer legs are released → status `Completed`.
  - `claim_refund`: handles both `Cancelled` (pooling failed or delivery deadline passed with zero releases → 100% refund) and `PartiallySettled` (delivery deadline passed with some releases → unreleased legs refunded while cleared legs stay final).
  - *Check*: Compiles cleanly.
- [x] **Step 13 — Implement `attest_buyer_delivery_passkey`**: Verify `clientDataJSON` contains base64url challenge bound to `(contract_id, stash_id, buyer, nonce)`, verify `sha256(auth_data || sha256(client_data_json))` via Soroban's native `env.crypto().secp256r1_verify`, mark nonce used, mark buyer leg `delivered_attested`.
  - *Check*: Compiles cleanly.

---

## Phase 3 — Automated Tests & Security Invariants
*Goal: Prove every financial & geographic invariant locally via `cargo test` before touching Testnet.*

- [x] **Step 14 — Geo-ring & collective split happy-path test**: Core + outer ring buyers join within `to_zone`, outside buyer rejected with `OutsideGeoFence`, lock splits `rider_base_fee` by ring weight, buyers claim delivery savings, origin handover pays supplier, buyers progressively attest & clear delivery legs → `Completed`, balance `0`.
  - *Check*: `cargo test` passes.
- [x] **Step 15 — Solo fallback test**: 1 buyer deposits full `rider_base_fee`, pooling deadline passes → `lock_stash` succeeds (`Locked`), no dangling contract, full delivery completes cleanly.
  - *Check*: `cargo test` passes.
- [x] **Step 16 — Expiry refund & `PartiallySettled` tests**:
  - Underfunded pooling expiry → `Cancelled` → 100% refund to all buyers, balance `0`.
  - Post-lock `delivery_deadline` with 2 of 3 buyers delivered → `PartiallySettled` → cleared legs stay final, undelivered buyer refunds their unreleased leg, balance `0`.
  - *Check*: `cargo test` passes.
- [x] **Step 17 — Adversarial invariant tests**: Double-release fails, double-savings-claim fails, double-refund fails, unauthorized attestor fails, joining after deadline fails, releasing before attestation fails.
  - *Check*: `cargo test` passes.
- [x] **Step 18 — Native P-256 passkey test**: Verify a real WebAuthn P-256 signature attests a buyer's delivery leg, and that a replayed nonce or tampered payload is rejected.
  - *Check*: Full `cargo test` suite passes 100%.

---

## Phase 4 — Testnet Deployment & Live Smoke Run
*Goal: Deploy both Test USDC and StashProtocol to live Stellar Testnet and verify real transactions.*

- [ ] **Step 19 — Deploy Test USDC faucet token**: Deploy a minimal SEP-41 test USDC contract with a public `mint` function (so the web demo and judges can mint test USDC in 1 click).
  - *Check*: Mint `$1,000` Test USDC to deployer via CLI and verify balance.
- [ ] **Step 20 — Build, optimize, and deploy `StashContract`**: Run `stellar contract build` + `stellar contract optimize` and deploy to Stellar Testnet. Save contract IDs to `deployments/testnet.json`.
  - *Check*: Contract ID visible on Stellar Expert (testnet).
- [ ] **Step 21 — Live Testnet CLI smoke run**: Execute one full geo-corridor lifecycle (create → core + outer buyers join → lock + savings claim → origin handover → progressive per-buyer delivery release → `$0` balance) on real Testnet and log the real tx hashes.
  - *Check*: Every tx confirmed on Stellar Expert.

---

## Phase 5 — Standalone Interactive Web Demo
*Goal: Let a judge run the entire geo-corridor collective commerce flow on live Testnet in 60 seconds with zero setup friction.*

- [ ] **Step 22 — Scaffold `web/` app**: Minimal Vite + JS + `@stellar/stellar-sdk` styled cleanly after Hangr, reading deployed contract IDs from config.
  - *Check*: Dev server loads locally and reads `get_stash_count` from Testnet RPC.
- [ ] **Step 23 — Build 1-Click Testnet Sandbox Bar**:
  - "Start Demo" button: generates ephemeral Testnet keypairs in-browser, funds them with XLM via Friendbot, mints Test USDC to buyers, and creates live `Stash #001` on-chain.
  - Optional "Connect Freighter" toggle for judges who want to sign with their own wallet.
  - *Check*: Clicking "Start Demo" creates a real Testnet stash in ~10 seconds.
- [ ] **Step 24 — Build Geo-Corridor Pooling Panel**: Shows `from_zone → to_zone` scope (`CrossWard` / `CrossRegion` / `CrossCountry`), concentric core (`1.0×`) & outer (`1.5×`) rings, live delivery-fee-per-buyer drop as each buyer joins, solo fallback indicator, lock + savings claim buttons, and clickable Stellar Expert tx links.
  - *Check*: Joining buyers & locking updates status to `Locked` and unlocks delivery savings on-chain.
- [ ] **Step 25 — Build Progressive Delivery & Settlement Panel**: Origin handover card (Supplier payout) + independent per-buyer delivery cards ("Buyer Receives & Pays" → Rider + Distributor split), showing balance dropping to `$0 (Completed)` with real Stellar Expert links.
  - *Check*: Full happy path works in browser with real Stellar Expert links for every step.
- [ ] **Step 26 — Build Expiry & Refund Demo Tab**: 1-click "Demo Failed Pool / Partial Delivery" showcasing `Cancelled` and `PartiallySettled` deterministic refunds on-chain.
  - *Check*: Eligible buyers reclaim exact USDC on-chain.
- [ ] **Step 27 — Wire WebAuthn Passkey Attestation**: Let a judge register a real device passkey (Touch ID / Face ID / PIN) as a buyer attestor and sign a delivery receipt verified on-chain by Soroban's `secp256r1_verify`.
  - *Check*: Passkey prompt triggers, submits to Testnet, and releases that buyer's delivery leg on-chain.

---

## Phase 6 — Polish, Deploy, Video & Submit
*Goal: Ship a judge-ready submission well before 29 Dec 2026 · 11:00 PM EAT.*

- [ ] **Step 28 — Fresh-browser QA pass**: Test happy path, refund path, and passkey path from scratch; verify every Stellar Expert link and layout.
- [ ] **Step 29 — Host live web demo**: Deploy `web/` to a public static URL (GitHub Pages / Vercel / Cloudflare Pages).
  - *Check*: Public URL works in an incognito window.
- [ ] **Step 30 — Write `README.md`**: Problem statement, architecture diagram, live demo URL, deployed Testnet contract IDs + Stellar Expert links, local build/test commands, and clear note distinguishing new hackathon work.
- [ ] **Step 31 — Record 2–3 minute demo video**: 30s real-world Hangr Stashes story → 90s live demo (collective funding, dependency-locked payouts, passkey attestation, Stellar Expert proof) → 30s refund safety & architecture.
- [ ] **Step 32 — Final check & submit**: Push public GitHub repo, verify no secrets committed, submit repo + live URL + video on DoraHacks.
