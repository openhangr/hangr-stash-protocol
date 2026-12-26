# Hangr Stash Protocol

**Geo-fenced collective commerce & ephemeral programmable settlement on Stellar Soroban.**

Built for **Stellar Hacks: Full Orbit** — a zero-admin, permissionless settlement protocol that lets independent retailers and estate buyers pool orders along shared geographic corridors, share delivery logistics with dynamic per-buyer pricing, and settle supplier, rider, and distributor obligations progressively on-chain.

> **Core Principle:** *Persistent identity. Ephemeral finance. Open commerce.*
> Once a Stash is created on-chain, **nobody—not even Hangr—can pause, redirect, seize, or override funds.**

---

## Live Stellar Testnet Deployment

| Contract | Address | Explorer |
| --- | --- | --- |
| **`stash`** (14 exported functions) | `CA3Q3VQ5YZC67AEHKK6ZF3R24MBJTVXZ4GRXLM6OSF7CNCVX6GSCTN2R` | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CA3Q3VQ5YZC67AEHKK6ZF3R24MBJTVXZ4GRXLM6OSF7CNCVX6GSCTN2R) |
| **`test_usdc`** (`TUSDC`, 6 decimals, permissionless `mint`) | `CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC` | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC) |

- **Network**: Stellar Testnet (`Test SDF Network ; September 2015`)
- **RPC**: `https://soroban-testnet.stellar.org`
- **Live Completed Smoke Run (`Stash #1`)**: Nairobi Gikomba → Kilimani (`CrossWard`), 3 buyers (2 Core + 1 Outer), auto-locked, all savings refunded, Origin Handover + all 3 buyer legs released, **`0.00 TUSDC` residual balance** (`Completed`). Full tx hashes recorded in [`deployments/testnet.json`](./deployments/testnet.json).

---

## Why This Matters (Market Fit)

In East African retail and estate commerce, independent shopkeepers and households buy from the same wholesale hubs (e.g., Gikomba, Industrial Area, regional depots) and pay full individual last-mile delivery fees—while suppliers demand cash upfront and buyers distrust paying before delivery.

**Hangr Stash Protocol** solves both trust and logistics cost in a single ephemeral Soroban escrow:
1. **Concentric Geo-Fencing (`CrossWard`, `CrossRegion`, `CrossCountry`)**: Buyers inside the destination **Core** radius pay `1.0×` weight; buyers in the **Outer** ring pay an explicit surcharge (`outer_fee_bps`, e.g., `1.5×`) to help fill quorum without distorting core economics; coordinates outside the outer radius are rejected on-chain (`OutsideGeoFence`).
2. **Dynamic Delivery Deposit Curve**: Early joiners don't wait for an unknown pool size. The on-chain `quote_delivery_deposit` curve steps down as the pool fills:
   - Core slot `k`: `base_fee × 3 / (k + 2)` floored at `33.34%` (`100% → 75% → 60% → 50% → 42.86% → 37.5% → 33.34%`).
   - Outer slot `k`: `core_deposit × outer_fee_bps / 10_000`, capped at `100%` of `rider_base_fee`.
   - When the stash locks, `actual_delivery_fee` is finalized by weighted share, and every buyer claims their exact over-deposit back via `claim_savings`.
3. **Progressive "Buyer Receives & Pays" Settlement**:
   - **Stage 1 (Origin Handover)**: Rider attests parcel pickup from Supplier → anyone calls permissionless `release_origin_handover` → Supplier is paid `total_goods` immediately.
   - **Stage 2 (Per-Buyer Delivery)**: Each buyer independently attests receipt (via **Stellar Wallet** OR **WebAuthn P-256 Device Passkey** verified natively on Soroban via `secp256r1_verify`) → anyone calls permissionless `release_buyer_delivery` → Rider & Distributor are paid that leg's split immediately without waiting on other buyers.
4. **Two-Phase Grace Window & Hard Cutoff**:
   - `(delivery_deadline, grace_deadline]`: Late deliveries remain attestable; refunds stay locked so no buyer can prematurely kill an active delivery run.
   - `now > grace_deadline`: New attestations close (`DeliveryWindowClosed`), unattested legs become refundable via `claim_refund` (transitioning cleanly to `PartiallySettled` or `Cancelled`), while already-attested legs remain releasable.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                       Hangr Stash Web UI (web/)                      │
│  Vite + Vanilla JS · @stellar/stellar-sdk · @stellar/freighter-api   │
│  · 1-Click 6-Actor Testnet Sandbox (Friendbot) + Freighter Wallet    │
│  · SVG Concentric Geo-Fence Map + Dynamic Deposit Curve Chart        │
│  · WebAuthn ES256 / P-256 Passkey Registration & Signing             │
└─────────────────────────────────┬────────────────────────────────────┘
                                  │ Soroban RPC (Testnet)
┌─────────────────────────────────▼────────────────────────────────────┐
│                Soroban Smart Contracts (contracts/)                  │
│  ┌──────────────────────────────┐  ┌──────────────────────────────┐  │
│  │ stash (Zero-Admin Escrow)    │  │ test_usdc (TUSDC Token)      │  │
│  │ · create_stash               │  │ · initialize / mint          │  │
│  │ · quote_delivery_deposit     │  │ · balance / transfer         │  │
│  │ · join_and_fund              │  │ · approve / transfer_from    │  │
│  │ · lock_stash (permissionless)│  └──────────────────────────────┘  │
│  │ · claim_savings              │                                    │
│  │ · attest_origin_handover     │  On-chain Cryptography:            │
│  │ · release_origin_handover    │  · Soroban native secp256r1_verify │
│  │ · attest_buyer_delivery      │    for WebAuthn P-256 assertions   │
│  │ · attest_buyer_delivery_     │  · Domain-separated SHA-256        │
│  │   passkey (P-256 / WebAuthn) │    challenge + replay nonce        │
│  │ · release_buyer_delivery     │                                    │
│  │ · claim_refund               │                                    │
│  └──────────────────────────────┘                                    │
└──────────────────────────────────────────────────────────────────────┘
```

### Zero-Admin Security Invariants
- No admin key, no pause switch, no upgrade hook, no arbitrary withdrawal function.
- `lock_stash`, `release_origin_handover`, and `release_buyer_delivery` are **100% permissionless** once their on-chain conditions are met.
- Exact accounting invariant: `sum(goods_released + delivery_released + savings_refunded + claim_refunds) == total_deposited`, draining every completed or resolved stash to **`0.00 TUSDC`**.
- Replay-protected WebAuthn passkey challenges bound to `(network_id, contract_address, stash_id, buyer, passkey_nonce)`.
- All 32 contract error codes are explicitly documented in [`errors.md`](./errors.md) and mapped in [`web/src/errors.js`](./web/src/errors.js).

---

## Judge Quickstart (2-Minute Live Testnet Demo)

### Option A — Live Hosted UI (GitHub Pages)
Open the deployed UI at **`https://openhangr.github.io/hangr-stash-protocol/`** *(once GitHub Pages is enabled in repo Settings → Pages → Source: GitHub Actions)*.

### Option B — Run Locally
```bash
git clone https://github.com/openhangr/hangr-stash-protocol.git
cd hangr-stash-protocol/web
npm install
npm run dev
# Opens http://localhost:5173
```

### Walkthrough (No Wallet Extension Required)
1. **Inspect Live Stash #1**: On load, the app reads completed **Stash #1** directly from Stellar Testnet (`0.00 TUSDC` contract balance, 3 settled buyer legs).
2. **Setup Sandbox Actors**: Click **"Setup 6 Testnet Actors"** in the top bar (funds Supplier, Rider, Distributor, and Buyers 1–3 via Stellar Friendbot in ~5 seconds). Switch to each Buyer and click **"Mint 1,000 TUSDC"**.
3. **Create a Stash**: Open **Create Stash**, pick the **CrossWard (Gikomba → Kilimani)** preset, and submit `create_stash`.
4. **Geo-Fence Quote & Dynamic Pooling**:
   - Click inside the Core/Outer rings on the SVG map to preview live on-chain `quote_delivery_deposit`.
   - Join as **Buyer 1** (Core, `100%` deposit), **Buyer 2** (Core, `75%` deposit — optionally check **"Register Device Passkey"**), and **Buyer 3** (Outer `1.5×` ring) → stash **auto-locks**.
   - Click **"Claim Savings"** for each buyer to reclaim exact over-deposits.
5. **Progressive Settlement & Passkey Attestation**:
   - Switch to **Rider** → **Attest Origin Handover** → anyone clicks **Release Goods to Supplier**.
   - Switch to **Buyer 2** → click **"Attest Delivery (Device Passkey)"** (Touch ID / platform authenticator signs the on-chain Soroban P-256 challenge) → click **Release Delivery Payout**.
   - Complete remaining buyer legs and watch the live escrow balance drain to **`0.00 TUSDC`** (`Completed`).
6. **Grace Window & Refund Safety**: Use the **Fast Demo (Short Deadlines)** preset to observe the live countdown across `Pooling → Locked → Grace Window → Hard Cutoff` and test `claim_refund` → `PartiallySettled`.

> You can also switch the top-bar toggle to **Freighter Wallet** at any time to sign with a real Stellar Testnet browser wallet.

---

## Running Smart Contract Tests

Requires Rust + `wasm32v1-none` target (`rustup target add wasm32v1-none`).

```bash
# Run all 17 Soroban contract unit & invariant tests
cargo test

# Build optimized Soroban WASM artifacts
cargo build --target wasm32v1-none --release
```

### Test Coverage (`contracts/stash/src/test.rs`)
17 passing tests covering:
- Concentric geo-fence math (`Core`, `Outer`, `OutsideGeoFence` rejection)
- Dynamic deposit curve (`100% → 75% → 60% → 50% → ... → 33.34%` floor, Outer `1.5×` cap)
- Auto-lock, solo fallback, and underfunded cancellation
- Weighted delivery fee finalization & `claim_savings`
- Origin handover & progressive per-buyer "Receive & Pay" release splits
- Native Soroban `secp256r1_verify` WebAuthn P-256 passkey attestation & replay protection
- Two-phase grace window (`RefundNotAvailableDuringGrace`) and hard cutoff (`DeliveryWindowClosed`, `PartiallySettled`, `Cancelled`)
- Zero-residual-balance invariant across full and partial settlements

---

## Repository Structure

```text
hangr-stash-protocol/
├── contracts/
│   ├── stash/                  # Core Soroban collective settlement contract (Rust)
│   │   └── src/
│   │       ├── lib.rs          # 14 contract entrypoints + secp256r1 WebAuthn verification
│   │       ├── types.rs        # Stash, BuyerLeg, GeoPoint, DeliveryRing, Scope, Status
│   │       ├── geo.rs          # Fixed-point integer haversine/equirectangular geo-fencing
│   │       ├── errors.rs       # 32 explicit StashError variants
│   │       └── test.rs         # 17 unit & end-to-end invariant tests
│   └── test_usdc/              # Testnet TUSDC SEP-41 token with permissionless mint
├── web/                        # Standalone Vite + Vanilla JS Testnet dApp
│   ├── src/
│   │   ├── config.js           # Testnet contract IDs & RPC config
│   │   ├── soroban.js          # Soroban RPC client + 14 contract bindings
│   │   ├── wallet.js           # 6-actor Friendbot Sandbox + Freighter Wallet adapter
│   │   ├── passkey.js          # WebAuthn ES256/P-256 SPKI + low-s 64-byte signature codec
│   │   ├── presets.js          # CrossWard, CrossRegion, CrossCountry & Fast Demo presets
│   │   ├── errors.js           # Human-readable mapping for all 32 StashError codes
│   │   └── components/         # geoMap, createStash, poolingPanel, fulfillmentPanel, timelineBar
│   └── vite.config.js
├── deployments/testnet.json    # Deployed contract IDs, WASM hashes, & Stash #1 smoke tx hashes
├── .github/workflows/          # GitHub Pages auto-deployment workflow
├── errors.md                   # Complete 32-code contract error catalog
├── implementation.md           # Contract implementation tracker
├── ui.md                       # 5-phase Web UI architecture & checklist
└── DEMO_SCRIPT.md              # 2.5-minute hackathon demo video script
```

---

## License

MIT
