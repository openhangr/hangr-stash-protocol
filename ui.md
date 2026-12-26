# Hangr Stash Protocol — Web UI Implementation Plan (`web/`)

Standalone Vite + vanilla JavaScript frontend talking directly to the live Stellar Testnet Soroban contracts (`deployments/testnet.json`).

- **Testnet `stash` contract**: `CA3Q3VQ5YZC67AEHKK6ZF3R24MBJTVXZ4GRXLM6OSF7CNCVX6GSCTN2R`
- **Testnet `test_usdc` contract**: `CCO77T4RJQTBRM2LJHWUJ5OA3C2YPTCWQM5STTFTZ5OGKLERD54YHWAC` (`TUSDC`, 6 decimals, permissionless `mint`)
- **RPC**: `https://soroban-testnet.stellar.org` · **Network**: `Test SDF Network ; September 2015`

---

## Design Principles

1. **Zero-friction judge experience**: Anyone opening the URL can run a complete 6-party collective commerce settlement on live Stellar Testnet in under 2 minutes without installing a wallet extension, via a **1-Click Testnet Sandbox Bar** (ephemeral Friendbot-funded keypairs in `localStorage`) — while still supporting **Freighter Wallet** for real browser wallet signing.
2. **Zero-admin transparency**: Clearly label permissionless actions (`lock_stash`, `release_origin_handover`, `release_buyer_delivery`) vs. role-authorized actions (`join_and_fund`, `attest_origin_handover`, `attest_buyer_delivery`, `attest_buyer_delivery_passkey`, `claim_savings`, `claim_refund`).
3. **Live on-chain truth**: Every quote (`quote_delivery_deposit`), state update (`get_stash`), and balance (`test_usdc::balance`) is read directly from Stellar Testnet, with every submitted transaction linked to Stellar Lab / Explorer.

---

## Phase 1 — App Shell, Soroban Client & Testnet Sandbox Bar

**Goal**: Boot a working Vite app that reads live Testnet stashes (including completed Stash #1) and lets you switch between Sandbox roles or Freighter wallet and mint TUSDC.

### Deliverables
- `web/package.json`, `web/vite.config.js`, `web/index.html`, `web/src/styles.css`
  - Dependencies: `vite`, `@stellar/stellar-sdk`, `@stellar/freighter-api`.
- `web/src/config.js`
  - Imports contract IDs, RPC URL, Horizon URL, and passphrase from `../deployments/testnet.json`.
- `web/src/errors.js`
  - Maps all 32 `StashError` contract error codes (`1`–`32` from `errors.md`) to concise, human-readable UI messages.
- `web/src/soroban.js`
  - Thin Soroban RPC wrapper: `readContract()` (simulate-only view calls), `invokeContract()` (simulate → assemble → sign via active Sandbox keypair OR Freighter → submit → poll until confirmed), `formatTusdc()` / `parseTusdc()`, and `getTokenBalance()`.
- `web/src/wallet.js`
  - **Sandbox Mode**: 1-click "Setup 6 Testnet Actors" generates `Supplier`, `Rider`, `Distributor`, `Buyer 1`, `Buyer 2`, `Buyer 3` keypairs in `localStorage`, funds each with XLM via Friendbot, and provides a 1-click **"Mint 1,000 TUSDC"** button for the active role + "Reset Sandbox".
  - **Freighter Mode**: connect/disconnect Freighter, display connected public key & TUSDC balance, and allow self-minting TUSDC directly to the connected Freighter address.
- `web/src/main.js` (initial shell)
  - Top bar (network badge, Sandbox/Freighter toggle, active role selector, TUSDC balance, Mint button).
  - **Stash Browser / Inspector**: reads `get_stash_count()` and `get_stash(id)` so Stash #1 (live on-chain completed smoke run) loads immediately on first visit.
  - Persistent **Transaction Log** drawer/panel showing tx hash, action, status, and clickable Stellar Lab explorer link.

### Verification
- `npm run dev` opens cleanly in browser.
- Stash #1 loads live from Testnet showing `Completed`, `0.00 TUSDC` contract balance, and all 3 buyer legs.
- Clicking "Setup 6 Testnet Actors" funds all 6 roles via Friendbot and "Mint 1,000 TUSDC" succeeds on Testnet.

---

## Phase 2 — Create Stash & Concentric Geo-Fence Visualizer

**Goal**: Create new stashes on Testnet with real geographic corridors and visually inspect Core vs. Outer rings before funding.

### Deliverables
- `web/src/presets.js`
  - 1-click corridor presets with realistic coordinates (`lat_e6`, `lon_e6`):
    - **CrossWard**: Nairobi Gikomba → Kilimani (3 km core, 5 km outer, 1.5× outer fee).
    - **CrossRegion**: Nairobi → Nakuru (10 km core, 20 km outer, 1.5× outer fee).
    - **CrossCountry**: Nairobi → Kampala (15 km core, 35 km outer, 1.5× outer fee).
    - **Fast Demo (Short Deadlines)**: 60s pooling, 120s delivery, 180s grace — for testing lock/grace/refund live.
- `web/src/components/geoMap.js`
  - Lightweight SVG concentric corridor visualizer:
    - Shows Origin Hub, Destination Core ring (`1.0×`), Destination Outer ring (`outer_fee_bps`), and Outside-Fence rejection zone.
    - Plots existing buyer drop-off pins and an interactive drop-off picker (click inside SVG or pick preset neighborhood coordinates).
    - Live ring classification preview (`Core`, `Outer (1.5×)`, or `Outside Geo-Fence`) plus live on-chain `quote_delivery_deposit(stash_id, lat_e6, lon_e6)` readout.
- `web/src/components/createStash.js`
  - Form bound to `create_stash(...)` with preset loader, editable `rider_base_fee`, `distributor_bps`, `max_buyers`, `pooling_deadline`, `delivery_deadline`, `grace_deadline`, and auto-filled actor addresses from Sandbox (or custom addresses in Freighter mode).

### Verification
- Selecting **CrossWard (Gikomba → Kilimani)** and submitting `create_stash` returns a new `stash_id` from Testnet and immediately opens it in the Stash View.
- Clicking inside Core, Outer, and Outside rings updates the live quote and ring badge accurately.

---

## Phase 3 — Dynamic Pooling Curve, `join_and_fund`, Lock & Savings Refund

**Goal**: Make the dynamic delivery-deposit curve and pooling-to-locked lifecycle intuitive and interactive.

### Deliverables
- `web/src/components/poolingPanel.js`
  - **Dynamic Deposit Curve Chart** (lightweight inline SVG bar/step chart):
    - Visualizes `100% → 75% → 60% → 50% → 42.86% → 37.5% → 33.34%` floor (Core) and `1.5×` capped at `100%` (Outer), highlighting the current pool slot `k`.
  - **Join & Fund Form** (`join_and_fund`):
    - Goods amount input (`goods_amount`), drop-off coordinates (synced with the SVG geo-map), live on-chain `quote_delivery_deposit` preview, total pull (`goods_amount + quoted_delivery_deposit`).
    - Optional **"Register Device Passkey (WebAuthn P-256)"** checkbox so the buyer binds a hardware/device passkey on-chain when joining.
    - Auto-lock banner when the final buyer fills `max_buyers`.
  - **Permissionless Lock Control** (`lock_stash`):
    - Countdown to `pooling_deadline`; enables 1-click permissionless `lock_stash` once `now > pooling_deadline` (or when full) and explains solo-fallback / underfunded cancellation.
  - **Claim Savings Cards** (`claim_savings`):
    - Once `Locked`, displays each buyer's `delivery_deposit`, final weighted `actual_delivery_fee`, and exact refundable surplus (`delivery_deposit - actual_delivery_fee`) with a 1-click **"Claim Savings"** button per buyer.

### Verification
- 3 buyers join (2 Core + 1 Outer), curve highlights each step (`$60 → $45 → $54`), stash auto-locks on Buyer 3, and all 3 buyers claim exact savings back on Testnet.

---

## Phase 4 — Progressive Fulfillment, Releases & WebAuthn Passkey Attestation

**Goal**: Execute the full post-lock commercial settlement — Origin Handover + independent "Buyer Receives & Pays" legs — including live on-chain WebAuthn P-256 verification.

### Deliverables
- `web/src/passkey.js`
  - Browser WebAuthn P-256 helpers (reusing the proven SPKI uncompressed 65-byte `0x04 || x || y` extractor and ASN.1 DER → low-`s` 64-byte `(r || s)` converter):
    - `registerPasskey(label)` → returns `{ credentialId, pubkey65Hex }`, persisted in `localStorage` per `(stashId, buyerAddress)`.
    - `signDeliveryChallenge(credentialId, challenge32Bytes)` → returns `{ authenticatorData, clientDataJson, signature64 }`.
- `web/src/components/fulfillmentPanel.js`
  - **Live Escrow Balance Meter**: reads `test_usdc::balance(stash_contract)` and visualizes funds draining toward `0.00 TUSDC` as each milestone clears.
  - **Stage 1 — Origin Handover Card**:
    - Rider clicks **"Attest Origin Handover"** (`attest_origin_handover`).
    - Anyone clicks **"Release Goods Payment to Supplier"** (`release_origin_handover`, permissionless badge) → pays `total_goods` to Supplier.
  - **Stage 2 — Per-Buyer Delivery Cards ("Buyer Receives & Pays")**:
    - Each buyer leg has its own independent status pill (`Pending` → `Attested` → `Released`) and payout breakdown (`Rider share` + `Distributor share`).
    - Two attestation buttons when pending:
      1. **"Attest Delivery (Wallet)"** → `attest_buyer_delivery`
      2. **"Attest Delivery (Device Passkey)"** (enabled when `passkey_pubkey` is registered on-chain) → calls `get_passkey_challenge(stash_id, buyer, nonce)`, prompts Touch ID / platform authenticator, submits `attest_buyer_delivery_passkey`.
    - Permissionless **"Release Delivery Payout"** (`release_buyer_delivery`) splits `actual_delivery_fee` to Rider & Distributor immediately without waiting for other buyers.
  - **Completion State**: highlights `Completed` status and `0.00 TUSDC` residual balance when origin handover + all buyer legs are released.

### Verification
- Full live Testnet run from `create_stash` through `Completed` with at least one buyer attesting via **Device Passkey (WebAuthn P-256)** and contract balance returning to `0.00 TUSDC`.

---

## Phase 5 — Grace Period, Refunds & Production Polish

**Goal**: Demonstrate the safety/edge-case guarantees (grace window, hard cutoff, `PartiallySettled` & `Cancelled` refunds) and polish for hackathon judges + static deployment.

### Deliverables
- `web/src/components/timelineBar.js`
  - Live lifecycle & deadline timeline bar (`Pooling` → `Locked` → `Grace Window` → `Hard Cutoff`) with real-time countdowns:
    - Shows clearly during `(delivery_deadline, grace_deadline]`: *"Grace window active — late delivery attestations allowed, refunds locked."*
    - Shows clearly after `grace_deadline`: *"Grace window closed — new attestations disabled (`DeliveryWindowClosed`), unattested legs refundable (`claim_refund`), already-attested legs still releasable."*
- **Refund Controls** (`claim_refund`):
  - Per-buyer **"Claim Refund"** button enabled after `grace_deadline` (or when `Cancelled`), showing exact expected refund breakdown (`unreleased goods + unreleased delivery + unclaimed savings`).
- **UI Polish & Build Check**:
  - Clean, responsive layout (desktop + narrow viewport), clear status badges, loading spinners on in-flight Soroban txs, error toast banner wired to `errors.js`.
  - Verify `npm run build` produces a clean static `web/dist/` bundle ready for deployment (Vercel / Netlify / GitHub Pages) in Phase 6.

### Verification
- Run the **Fast Demo (Short Deadlines)** preset live on Testnet: let 1 buyer attest & release, wait past `grace_deadline`, confirm 2nd buyer's `claim_refund` transitions stash to `PartiallySettled` and drains remaining escrow to `0.00 TUSDC`.
- `npm run build` succeeds with zero errors.

---

## Progress Tracker

- [x] **UI Phase 1** — App Shell, Soroban Client & Testnet Sandbox Bar
- [x] **UI Phase 2** — Create Stash & Concentric Geo-Fence Visualizer
- [x] **UI Phase 3** — Dynamic Pooling Curve, `join_and_fund`, Lock & Savings Refund
- [x] **UI Phase 4** — Progressive Fulfillment, Releases & WebAuthn Passkey Attestation
- [x] **UI Phase 5** — Grace Period, Refunds & Production Polish
- [x] **Phase 6** — README, Demo Script, GitHub Pages Workflow & Push
