# Hangr Stash Protocol

[![CI — Soroban Contracts & Web Build](https://github.com/openhangr/hangr-stash-protocol/actions/workflows/ci.yml/badge.svg)](https://github.com/openhangr/hangr-stash-protocol/actions/workflows/ci.yml)

**Geo-fenced collective commerce & ephemeral programmable settlement on Stellar Soroban.**

- **Live Web Demo:** [openhangr.github.io/hangr-stash-protocol](https://openhangr.github.io/hangr-stash-protocol/) · [Launch Field Pad App (`/app.html`)](https://openhangr.github.io/hangr-stash-protocol/app.html)
- **1-Click Judge Demo:** Click **`▶ 60s Live Demo`** in the header of `/app.html` to run a full live Stellar Testnet corridor lifecycle (Create → 3 Buyers Pool & Auto-Lock → Claim Savings → Rider Pickup → Hashlock QR/PIN & Wallet Settlement → `$0.00` escrow) with clickable Stellar Lab transaction proofs.

> **Core Principle:** *Persistent identity. Ephemeral finance. Open commerce.*  
> Once a Stash is created on-chain, **nobody—not even Hangr—can pause, redirect, hold, or seize funds.**

---

## The Problem: Logistics in Fragmented Infrastructure

Modern e-commerce was built around **Amazon's playbook**: standardized street addresses, dense high-ticket suburban routes, prepaid credit-card rails, massive centralized warehouses, and proprietary delivery fleets.

When companies like **Jumia** attempted to transplant that centralized Amazon model into African markets, the unit economics broke down and made profitability notoriously difficult:

- **Fragmented infrastructure & informal addressing:** Last-mile delivery across African cities, estates, and regional corridors involves unpaved roads, landmark-based navigation, and high failed-delivery rates—making single-parcel point-to-point dispatch prohibitively expensive.
- **Heavy fixed-capital burn:** Operating centralized warehouses and dedicated fleets requires massive upfront capital that cannot be amortized over lower average order values.
- **The Cash-on-Delivery (COD) trust trap:** Buyers distrust prepaying strangers or informal couriers before seeing goods, while suppliers and riders lose money on COD rejections, float delays, and reconciliation overhead.
- **Unpooled neighborhood demand:** Dozens of shopkeepers and households in the same estate (e.g., Kilimani) routinely order from the same wholesale hubs (e.g., Gikomba or Industrial Area) at the same time—yet each pays a full solo delivery fee because there is no trustless way for strangers to pool spending.

### Why Crypto & Stellar Soroban Help

Instead of building another capital-heavy centralized logistics intermediary, **Hangr Stash Protocol** uses programmable stablecoin settlement on **Stellar Soroban** to **merge spending across geographic clusters of people**:

1. **Clustered demand slashes last-mile cost:** Buyers within a shared destination geo-fence pool into a single corridor trip. As more neighbors join, everyone's delivery share drops automatically—and over-deposits are refunded directly from the contract.
2. **Trustless coordination between strangers:** Zero-admin smart-contract escrow replaces both COD risk and platform custody. Buyers don't need to trust each other, the rider, or a centralized middleman; rules are enforced deterministically on-chain.
3. **Zero-hold atomic settlement:** Nobody can hold funds hostage. Pickup unlocks delivery, and each buyer's delivery confirmation atomically pays the supplier (for that buyer's goods) and the rider/distributor (for that buyer's freight share).
4. **Sub-cent unit economics at scale:** With O(1) Soroban storage and Stellar's low fees, an entire buyer lifecycle—including sponsored ephemeral wallet creation, pooling, savings refund, delivery confirmation, and wallet merge—costs **~$0.01 in gas per buyer**, staying flat from 3 to 500+ buyers.

---

## Project Goals

1. **Make collective last-mile logistics economically viable in fragmented markets** by merging orders across geo-fenced buyer clusters (`CrossWard`, `CrossRegion`, `CrossCountry`) instead of subsidizing solo trips.
2. **Eliminate custodial middlemen and settlement hold-ups** via a zero-admin Soroban contract where no party (not supplier, rider, distributor, nor Hangr) can hold or block funds.
3. **Zero crypto literacy or wallet maintenance required:** Even users who don't understand crypto never have to set up or maintain a persistent wallet—through mobile-money on/off-ramps (emulated M-Pesa / Daraja STK Push & B2C) paired with CAP-33 sponsored ephemeral session wallets, automatic `accountMerge`, and native WebAuthn P-256 biometric passkeys, the blockchain stays invisible while settlement stays trustless.
4. **Scale to large buyer clusters at constant O(1) gas cost** so neighborhood, estate, and cross-border wholesale pools never hit on-chain storage or CPU ceilings.
5. **Pair on-chain settlement with a spatial, conversational interface** (Hangr-style isometric neighborhood map + role-scoped Field Pad thread) so commerce feels local and familiar rather than like a DeFi dashboard.

---

## Live Stellar Testnet Deployment

| Contract | Address | Details | Explorer |
| --- | --- | --- | --- |
| **`stash`** (O(1) Zero-Admin Escrow) | `CAFE2FIGG6BMCSPHIVOVOQM752MWXQXMFNUD64ZCROUEGX36KWFAIJXB` | 16 exported functions · 39.1 KB WASM · Typed Events · TTL Extensions | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CAFE2FIGG6BMCSPHIVOVOQM752MWXQXMFNUD64ZCROUEGX36KWFAIJXB) |
| **`test_usdc`** (`TUSDC`, 6 decimals) | `CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC` | SEP-41 token with permissionless `mint` | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC) |
| **Circle Testnet `USDC` (SAC)** | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | Official Stellar Asset Contract (7 decimals) — selectable at Stash creation | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) |

- **Network:** Stellar Testnet (`Test SDF Network ; September 2015`)
- **RPC:** `https://soroban-testnet.stellar.org`
- **Deployment manifest:** [`deployments/testnet.json`](./deployments/testnet.json)

---

## Implementations in Place

### 1. O(1) Zero-Admin Soroban Smart Contract (`contracts/stash/`)
- **Per-Buyer Persistent Storage (`O(1)`) & TTL Management (`storage.rs`):** Buyer legs are stored individually under `DataKey::BuyerLeg(stash_id, buyer)` and indexed via `DataKey::BuyerAt(stash_id, index)` instead of an inline vector. Every persistent write automatically extends storage and instance TTL (`extend_ttl`) so multi-day `CrossRegion` / `CrossCountry` corridors never archive unexpectedly.
- **Typed Soroban Contract Events (`events.rs`):** Every state transition emits indexed `#[contractevent]` events (`StashCreated`, `BuyerJoined`, `StashLocked`, `StashCancelled`, `SavingsClaimed`, `OriginHandoverAttested`, `DeliverySettled`, `RefundClaimed`) for real-time indexers and transparent Stellar Expert / Stellar Lab inspection.
- **Supplier Authorization & Spoof Protection:** `create_stash` enforces `supplier.require_auth()`, preventing unauthorized parties from spoofing stashes under another supplier's identity.
- **Lazy `O(1)` Weighted Freight Split (`pricing.rs`):** `lock_stash` and auto-lock execute in constant time with **zero loops**. Each buyer's exact `actual_delivery_fee` (including deterministic stroop-level dust rounding so `sum(actual_delivery_fee) == rider_base_fee` with `0` residual escrow) is computed lazily on `claim_savings`, settlement, `claim_refund`, and read views (`get_buyer_leg`, `get_buyers_page`).
- **Concentric Geo-Fencing (`geo.rs`):** Pure-integer cosine-scaled planar distance validation classifies destination coordinates into **Core** (`1.0×` weight), **Outer** (`outer_fee_bps`, e.g. `1.5×` weight), or rejects out-of-bounds pins (`OutsideGeoFence`).
- **Dynamic Delivery Deposit Curve:** `quote_delivery_deposit` steps down deposits as a cluster fills (`100% → 75% → 60% → 50% → 42.86% → 37.5% → 33.34%` floor for Core; scaled and capped at `100%` for Outer), with exact excess refunded immediately upon lock via `claim_savings`.
- **Zero-Hold Per-Buyer Settlement (3 Doorstep Proof Modes):**
  - `attest_origin_handover` (Rider pickup) releases **0 funds** and unlocks buyer delivery confirmation.
  - **Bilateral Hashlock QR/PIN Handover (`claim_delivery_with_code`):** Buyers commit `sha256(secret)` at join time and reveal their QR/PIN only after inspecting goods at the doorstep; the rider scans/submits the preimage on-chain for ~5s atomic finality—eliminating both buyer prepayment fear and rider COD default.
  - **Wallet (`attest_buyer_delivery`) & Native WebAuthn P-256 Passkey (`attest_buyer_delivery_passkey`):** Verified on-chain via Soroban's `secp256r1_verify` with replay-protected nonces. All three modes **atomically release** both `goods_amount` → Supplier AND `actual_delivery_fee` → Rider + Distributor.
- **Two-Phase Grace Window & Automatic Refunds:** Late deliveries remain attestable between `delivery_deadline` and `grace_deadline`; after `grace_deadline`, new attestations close (`DeliveryWindowClosed`) and unattested buyers recover their full goods + freight via `claim_refund` (`PartiallySettled` or `Cancelled`).

### 2. Wallet-Less M-Pesa Ramp, CAP-33 Sponsorship & Fee-Bump 0-XLM Ephemeral Wallets (`web/src/mpesaRamp.js`, `web/src/wallet.js`, `web/src/soroban.js`)
- **No Persistent Wallet Required:** Even users who don't understand crypto can join directly via the emulated **M-Pesa Express (Daraja STK Push)** flow (`254708374149` default for global evaluators), structured with a swappable **SEP-24 / Daraja adapter** (`createSep24DarajaAdapter`). Existing Stellar wallet users (Demo Roles or Varial/Freighter) can also join via per-stash burner accounts and create Stashes denominated in either `TUSDC` or **Circle's official Testnet USDC SAC**.
- **CAP-33 Reserve Sponsorship + Stellar Fee-Bump Transactions (`0 XLM` Ephemeral Accounts):** For M-Pesa ramp buyers, `createEphemeralAccount` bundles `beginSponsoringFutureReserves` + `createAccount(0 XLM)` + `endSponsoringFutureReserves` in a single classic transaction, and every subsequent Soroban call and `accountMerge` is wrapped in a **Stellar Fee-Bump Transaction** (`TransactionBuilder.buildFeeBumpTransaction`) paid by the Ramp Sponsor—so the ephemeral wallet holds `0 XLM` from creation to deletion.
- **Silent Signing & Automatic Cleanup:** Subsequent actions (`claim_savings`, `attest_buyer_delivery`, `claim_refund`) sign automatically with the ephemeral key. Once a buyer's leg reaches a terminal state, the app automatically sweeps remaining tokens back (triggering an emulated M-Pesa B2C payout receipt for mobile-money buyers), runs `accountMerge` (revoking sponsorship and deleting the temporary account with `0 XLM` left behind), and wipes the ephemeral secret from `localStorage`.

### 3. Hangr-Style Spatial UI, Guided 60s Demo & Live Economics Proof (`web/`)
- **Landing Page (`/`):** Minimalist Hangr-inspired editorial landing page (`web/index.html`, `web/src/landing.css`) introducing the protocol and launching directly into `/app.html`.
- **Isometric Neighborhood Map (`/app.html`):** Interactive isometric corridor canvas showing origin/destination zones, concentric Core/Outer rings, smaller landmark buildings, live Supplier → Destination distance trunk, and clickable buyer drop-off pins with live on-chain deposit quotes.
- **1-Click `▶ 60s Live Demo` & Live Economics Proof Strip:** Judges can click a single button in the header to execute a full 6-step real-Testnet corridor lifecycle (including hashlock QR/PIN settlement) with clickable Stellar Lab tx chips, while the Field Pad header continuously displays live solo-vs-pooled freight savings (`-71%`) and O(1) gas cost.
- **Borderless Field Pad Chat (`web/src/views/chatTab.js`):** Hangr-style borderless conversational feed wired directly to Soroban contract state, with **role-scoped views** (Supplier/Distributor oversight, Rider pickup & QR scanner/code verification, and Buyer-only payment/savings/QR receipt view).

---

## Gas & Scaling Profile

| Metric | Cost / Behavior |
| --- | --- |
| Per-buyer full lifecycle (direct wallet) | ~`0.033 – 0.060 XLM` (~`$0.005 – $0.009` @ `$0.15/XLM`) |
| Per-buyer full lifecycle (sponsored ephemeral wallet) | ~`0.045 – 0.080 XLM` (~`$0.007 – $0.012` @ `$0.15/XLM`) |
| 20-buyer stash all-in (including all savings refunds & merges) | ~`1.0 – 1.6 XLM` (~`$0.15 – $0.24` @ `$0.15/XLM`) |
| Scaling complexity (`join`, `lock`, `claim_savings`, `attest`, `refund`) | **Strict `O(1)`** — flat per-tx gas from `N = 1` to `N = 500+` |
| Permanently locked XLM per ephemeral wallet | **`0 XLM`** (sponsored reserve freed + fee buffer returned on `accountMerge`) |

---

## Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│                       Hangr Stash Web App (web/)                     │
│  / (Landing Page)  ·  /app.html (Isometric Map + Field Pad Chat)     │
│  · 6-Actor Friendbot Sandbox + Varial (Freighter) Wallet             │
│  · Sponsored Ephemeral Session Wallets (CAP-33 + accountMerge)       │
│  · WebAuthn ES256 / P-256 Passkey Registration & Signing             │
└─────────────────────────────────┬────────────────────────────────────┘
                                  │ Soroban RPC (Testnet)
┌─────────────────────────────────▼────────────────────────────────────┐
│                Soroban Smart Contracts (contracts/)                  │
│  ┌──────────────────────────────┐  ┌──────────────────────────────┐  │
│  │ stash (O(1) Zero-Admin)      │  │ test_usdc (TUSDC Token)      │  │
│  │ · create_stash               │  │ · initialize / mint          │  │
│  │ · quote_delivery_deposit     │  │ · balance / transfer         │  │
│  │ · join_and_fund (O(1))       │  │ · approve / transfer_from    │  │
│  │ · lock_stash (O(1), 0 loops) │  └──────────────────────────────┘  │
│  │ · claim_savings (O(1))       │                                    │
│  │ · attest_origin_handover     │  Storage & Crypto:                 │
│  │ · attest_buyer_delivery      │  · DataKey::BuyerLeg(id, addr)     │
│  │ · attest_buyer_delivery_     │  · DataKey::BuyerAt(id, idx)       │
│  │   passkey (secp256r1_verify) │  · get_buyer_leg / get_buyers_page │
│  │ · claim_refund (O(1))        │  · Domain-separated SHA-256 nonce  │
│  └──────────────────────────────┘                                    │
└──────────────────────────────────────────────────────────────────────┘
```

---

## Quickstart (Run Locally)

```bash
git clone https://github.com/openhangr/hangr-stash-protocol.git
cd hangr-stash-protocol/web
npm install
npm run dev
# Landing page: http://localhost:5173/
# Field Pad app: http://localhost:5173/app.html
```

### 2-Minute Testnet Walkthrough
1. Open **`/app.html`** and click **Setup Sandbox** in the top bar (funds 6 Testnet actors via Friendbot).
2. Switch to **Supplier**, open the **New Stash** composer, pick **Gikomba → Kilimani**, and create a stash.
3. Switch to **Buyer 1**, **Buyer 2**, and **Buyer 3**: click the map to pin inside Core/Outer rings, leave **Ephemeral session wallet** enabled (sponsored `0.5 XLM` + auto-sweep), and join until the stash **auto-locks**.
4. Claim freight savings as each buyer.
5. Switch to **Rider** → **Confirm Pickup** (releases `0` funds, unlocks delivery).
6. Switch to each **Buyer** → **Confirm Delivery** (wallet or device passkey) → watch goods auto-release to Supplier, freight auto-release to Rider & Distributor, and ephemeral wallets automatically sweep TUSDC + merge XLM back to the parent wallet.

---

## Running Smart Contract Tests & Build

Requires Rust + `wasm32v1-none` target (`rustup target add wasm32v1-none`) and Stellar CLI.

```bash
# Run all 21 Rust unit, event, auth, invariant, and 60-buyer O(1) scale tests
cargo test

# Build optimized Soroban WASM
stellar contract build --package hangr-stash
```

### Test Suite (`contracts/stash/src/test.rs` — 20 Passing + 1 `test_usdc`)
- Supplier authorization enforcement on `create_stash` (`supplier.require_auth()`)
- Typed Soroban `#[contractevent]` emission across create, join, lock, savings, pickup, and delivery
- Concentric geo-fence math (`Core`, `Outer`, `OutsideGeoFence`)
- Dynamic deposit curve & exact stroop-level remainder dust conservation
- Auto-lock, solo fallback, and underfunded cancellation
- Zero-hold origin handover + atomic per-buyer delivery settlement (goods → Supplier, freight → Rider + Distributor)
- Bilateral hashlock doorstep QR/PIN settlement (`claim_delivery_with_code`) & replay rejection
- Native Soroban `secp256r1_verify` WebAuthn P-256 passkey attestation & replay protection
- Two-phase grace window and hard cutoff refunds (`PartiallySettled`, `Cancelled`)
- **60-buyer O(1) scale test** (`test_scale_60_buyers_o1_lock_pagination_and_zero_residual`): mixed Core/Outer pool, O(1) auto-lock, paginated `get_buyers_page` reads, exact freight split, and `0` residual escrow

---

## Repository Structure

```text
hangr-stash-protocol/
├── contracts/
│   ├── stash/                  # O(1) Soroban collective settlement contract (Rust)
│   │   └── src/
│   │       ├── lib.rs          # 15 contract entrypoints + lazy O(1) math + secp256r1
│   │       ├── types.rs        # StashAgreement (O(1) counters), BuyerLeg, DataKey
│   │       ├── geo.rs          # Fixed-point integer geo-fencing
│   │       ├── errors.rs       # 32 explicit StashError variants
│   │       └── test.rs         # 17 unit, invariant & 60-buyer scale tests
│   └── test_usdc/              # Testnet TUSDC SEP-41 token with permissionless mint
├── web/                        # Standalone Vite + Vanilla JS Testnet dApp
│   ├── index.html              # Minimalist Hangr landing page (/)
│   ├── app.html                # Spatial Map + Field Pad app (/app.html)
│   └── src/
│       ├── app.js              # Isometric map, role-scoped Field Pad, ephemeral flows
│       ├── config.js           # Testnet contract IDs & RPC config
│       ├── soroban.js          # Soroban RPC client, pagination, CAP-33 sponsorship
│       ├── wallet.js           # 6-actor Sandbox, Varial (Freighter), ephemeral wallet store
│       ├── passkey.js          # WebAuthn ES256/P-256 SPKI + low-s 64-byte codec
│       ├── presets.js          # CrossWard, CrossRegion, CrossCountry & Fast Demo presets
│       └── errors.js           # Human-readable mapping for all 32 StashError codes
├── deployments/testnet.json    # Deployed contract IDs & WASM hashes
├── errors.md                   # Complete 32-code contract error catalog
└── OVERVIEW.md                 # Concise protocol overview & live verification guide
```

---

## License

MIT
