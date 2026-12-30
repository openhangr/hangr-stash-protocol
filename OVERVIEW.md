# Hangr Stash Protocol

**OpenHangr** is a community-led, map-first commerce network built for neighborhoods with fragmented logistics infrastructure. **Hangr Stash Protocol** is its trustless Stellar Soroban settlement layer—letting nearby buyers dynamically pool into shared delivery corridors, split freight costs in real time, and release funds progressively at each doorstep with zero admin keys and zero middleman custody.

---

## The Problem

E-commerce in emerging markets—especially across Africa—faces a structural last-mile cost problem. Platforms like **Jumia** attempted to replicate the centralized Amazon fulfillment model (warehouses, captive fleets, single-parcel drop-offs) in cities with fragmented addressing, sparse logistics infrastructure, and lower average order values—resulting in persistently unprofitable unit economics.

Meanwhile, informal community group-buying already happens over chat apps, but relies on manual M-Pesa/cash pooling with a single trusted coordinator who can disappear with funds or leave riders unpaid.

**Hangr Stash Protocol** solves both: instead of building expensive centralized depots, it uses **on-chain programmable escrow on Stellar** to merge spending across clusters of nearby buyers along a shared corridor—slashing per-buyer freight costs while eliminating counterparty risk.

---

## How It Works

1. **Dynamic Corridor Clustering (Geo-Fenced Stashes)**  
   A Supplier opens a corridor Stash (`CrossWard`, `CrossRegion`, or `CrossCountry`, enforced via `supplier.require_auth()`) with an on-chain destination geo-fence (**Core 1.0×** ring and **Outer 1.5×** ring, verified on-chain via pure-integer cosine-scaled planar distance). Nearby buyers whose drop-off pins fall along the route coalesce into the same Stash; off-corridor pins are rejected on-chain (`OutsideGeoFence`).

2. **Dynamic Freight Deposit Curve & O(1) Settlement**  
   Early buyers deposit enough to guarantee the rider’s base fee (`100% → 75% → 60% → … → 33.34%` floor). As more neighbors join, each buyer’s finalized freight share drops. When the Stash locks, per-buyer shares and remainder dust are computed in **strictly O(1) time (zero loops)**—scaling cleanly to 60+ buyers per Stash—and early buyers immediately reclaim their freight savings via `claim_savings()`.

3. **Zero-Custody Two-Stage Progressive Release**
   - **Stage 1 (Pickup Confirmation):** The Rider confirms pickup from the Supplier (`attest_origin_handover`). **Zero funds are released at pickup**—neither the rider nor any intermediary can hold back cash.
   - **Stage 2 (Per-Doorstep Receive & Pay):** Once pickup is confirmed, each buyer's delivery leg settles independently via **Bilateral Hashlock QR/PIN Handover** (`claim_delivery_with_code` — buyer reveals QR/PIN on parcel inspection, rider scans for ~5s atomic finality), Stellar wallet (`attest_buyer_delivery`), or **native Soroban WebAuthn P-256 passkey** (`secp256r1_verify`). Confirmation atomically releases **that buyer’s goods payment to the Supplier** and **their freight share split between Rider (75%) and Distributor (25%)**. One buyer never blocks another.

4. **Wallet-Less UX via CAP-33 + Fee-Bump 0-XLM Ephemeral Wallets & Mobile Money On/Off-Ramp**  
   Even users who don’t understand crypto never have to set up, fund, or maintain a persistent wallet. Buyers can pay directly through an emulated **M-Pesa (Daraja) mobile-money on-ramp** (structured with a swappable SEP-24/Daraja adapter) or from an existing Stellar wallet: the protocol spawns a disposable per-stash Stellar account whose base reserve is **sponsored via CAP-33 (`beginSponsoringFutureReserves`)** with `0 XLM` starting balance, and wraps its Soroban & `accountMerge` transactions in **Stellar Fee-Bump Transactions** paid by the Ramp Sponsor. The ephemeral wallet auto-signs savings claims and delivery confirmations, sweeps remaining tokens back to M-Pesa (B2C payout) or the buyer’s non-custodial wallet, and permanently closes itself via `accountMerge` with `0 XLM` left behind.

5. **Two-Phase Grace Window & Self-Service Refunds**  
   If a delivery runs late, a configurable grace window keeps valid doorstep attestations open without race-condition clawbacks. Once `grace_deadline` passes, attestations close (`DeliveryWindowClosed`) and any unsettled buyer leg unlocks permissionless `claim_refund()`.

---

## Key Features

- **Interactive Hangr Field Pad Map:** Isometric corridor stage with live on-chain geo-fence rings, Supplier-to-Hub distance indicator, click-to-quote freight deposits, and on-chain buyer stash pins.
- **Role-Scoped Borderless Chat Stream:** Suppliers and Distributors see full corridor oversight; Riders see pickup and drop-off steps; Buyers see only their own payment, freight savings, and next action.
- **Native WebAuthn Passkeys on Soroban:** Doorstep receipt verification using hardware Touch ID / Face ID (`env.crypto().secp256r1_verify()`).
- **Wallets & Per-User Spending History Tab:** Live `TUSDC` + `XLM` balances for both non-custodial wallets (Varial / Freighter or 6-role Testnet Demo sandbox) and active/merged ephemeral session wallets, plus filterable per-user spending history with Stellar Lab links.
- **Zero-Admin Architecture:** No pause switch, no protocol owner, no admin withdrawal path. Every transition is enforced by Soroban contract invariants.

---

## Tech Stack

- **Smart Contracts:** Rust (`#![no_std]`), `soroban-sdk` (modularized into `lib.rs`, `events.rs`, `pricing.rs`, `geo.rs`, `passkey.rs`, `storage.rs`, `types.rs`, `errors.rs`), typed `#[contractevent]` telemetry, automatic persistent/instance TTL extension (`extend_ttl`), `test_usdc` SEP-41 faucet token + Circle official Testnet `USDC` SAC support.
- **Stellar Primitives:** Soroban RPC, Horizon API, CAP-33 Sponsored Reserves (`beginSponsoringFutureReserves` / `endSponsoringFutureReserves`), Stellar Fee-Bump Transactions (`buildFeeBumpTransaction`), `accountMerge`, native `secp256r1_verify` (WebAuthn P-256), SHA-256 hashlock handover (`claim_delivery_with_code`).
- **Frontend:** Vanilla ES Modules + Vite (zero framework bloat), `@stellar/stellar-sdk`, `@stellar/freighter-api` (Varial / Freighter support), WebAuthn API, inline zero-dependency QR generator.
- **Deployment & CI:** GitHub Actions CI (`cargo test`, WASM build, Vite build) + GitHub Pages (`https://openhangr.github.io/hangr-stash-protocol/`), Stellar Testnet.

---

## Live Deployment & Verification (Stellar Testnet)

- **Live Demo:** [openhangr.github.io/hangr-stash-protocol](https://openhangr.github.io/hangr-stash-protocol/) · [Field Pad App (`/app.html`)](https://openhangr.github.io/hangr-stash-protocol/app.html)
- **Stash Protocol Contract (O(1) + Events + TTL + Hashlock):** `CB5I3HGRV35CGWVX5EVEKM44VYSLOHCC6BG7PBZ2G5CMMEGTGEUCZSHH` ([View on Stellar Lab](https://lab.stellar.org/r/testnet/contract/CB5I3HGRV35CGWVX5EVEKM44VYSLOHCC6BG7PBZ2G5CMMEGTGEUCZSHH))
- **Test USDC (SEP-41) Contract:** `CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC` ([View on Stellar Lab](https://lab.stellar.org/r/testnet/contract/CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC))
- **Circle Testnet USDC (SAC):** `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` ([View on Stellar Lab](https://lab.stellar.org/r/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA))
- **Automated Test Suite:** `21/21` Rust Soroban tests passing (`cargo test`), covering supplier auth, typed contract events, dynamic deposit curves, geo-fence ring classification, remainder dust invariants, hashlock QR/PIN settlement, WebAuthn P-256 verification, grace-window cutoffs, adversarial refund paths, and a **60-buyer O(1) scale & zero-residual test**.
- **Instant Judge Demo:** Open `/app.html` and click **`▶ 60s Live Demo`** in the header to run a full 6-step real-Testnet corridor lifecycle automatically, or click **Pay M-Pesa** (pre-filled with Safaricom's global sandbox number `254708374149`—no Kenyan SIM or crypto wallet needed) to test 0-XLM CAP-33 + Fee-Bump ephemeral wallets.
