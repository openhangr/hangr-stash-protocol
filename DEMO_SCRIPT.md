# Hangr Stash Protocol — Hackathon Demo Video Script (2m 30s)

**Target**: Stellar Hacks: Full Orbit (DoraHacks)
**Format**: Screen recording of the live Web UI (`http://localhost:5173` or GitHub Pages) + voiceover.
**Prep before hitting record**:
- Keep browser zoomed cleanly (100%–110%), dark theme crisp.
- Have Stash #1 visible on initial load.
- Pre-click "Setup 6 Testnet Actors" or do it live (takes ~5s) so Buyers 1–3 each have 1,000 TUSDC ready.

---

## 0:00 – 0:25 | The Problem & Live Proof (Market Fit + Working Product)
- **Screen**: Landing view showing **Stash #1** loaded live from Stellar Testnet (`Completed`, `0.00 TUSDC` contract balance, Nairobi Gikomba → Kilimani).
- **Voiceover**:
  > "Small retailers and estate buyers across Kenya buy from the same wholesale hubs, yet each pays full individual delivery fees—and nobody trusts paying upfront before goods arrive.
  > This is **Hangr Stash Protocol** on Stellar Soroban: a zero-admin, geo-fenced collective commerce escrow. Right now you're looking at Stash #1 live on Stellar Testnet—three buyers pooled an order from Gikomba to Kilimani, settled the supplier, rider, and distributor progressively, and drained the contract balance cleanly to zero."

## 0:25 – 0:50 | Create a Geo-Fenced Stash (Innovation)
- **Screen**: Click **Create Stash** → click **CrossWard (Gikomba → Kilimani)** preset → show Core radius (`3 km`), Outer radius (`5 km`, `1.5×` fee), Rider Base Fee (`60 TUSDC`), Distributor split (`25%`), Max Buyers (`3`) → click **Create Stash on Testnet**.
- **Voiceover**:
  > "Anyone can open a Stash for a neighborhood, regional, or cross-border corridor. Notice there's no admin key anywhere—once created, not even Hangr can pause or touch funds. We define a concentric geo-fence: buyers in the Core ring pay 1× weight, while buyers in the Outer ring pay a 1.5× surcharge to help fill quorum without hurting core economics."

## 0:50 – 1:30 | Dynamic Deposit Curve, Geo-Fence Quote & Auto-Lock
- **Screen**:
  - Click inside the SVG Geo-Map (Core → Outer → Outside fence) showing the live on-chain `quote_delivery_deposit` readout.
  - Switch to **Buyer 1** (Core) → Join & Fund (`$400` goods + `$60` delivery deposit = `100%`).
  - Switch to **Buyer 2** (Core) → check **"Register Device Passkey (WebAuthn P-256)"** → Touch ID prompt → Join & Fund (`$350` goods + `$45` delivery deposit = `75%`).
  - Switch to **Buyer 3** (Outer ring) → Join & Fund (`$250` goods + `$54` delivery deposit) → Stash **auto-locks**.
  - Click **Claim Savings** on Buyer 1 to show immediate on-chain refund of over-deposit.
- **Voiceover**:
  > "Instead of guessing final delivery costs, buyers see a dynamic deposit curve on-chain: 100% for the first buyer, 75% for the second, stepping down toward a 33% floor. Buyer 2 also binds their device's hardware passkey on-chain—no seed phrases needed to confirm delivery later. When Buyer 3 joins from the outer ring, the Stash auto-locks, finalizes exact weighted delivery fees, and every buyer immediately claims their savings surplus back."

## 1:30 – 2:05 | Progressive Settlement & Native Soroban WebAuthn Passkey
- **Screen**:
  - Switch to **Rider** → click **Attest Origin Handover** → click **Release Goods to Supplier** (permissionless) → watch escrow meter drop by `$1,000`.
  - Switch to **Buyer 2** → click **Attest Delivery (Device Passkey)** → Touch ID prompt → Soroban verifies the raw P-256 signature on-chain via `secp256r1_verify` → click **Release Delivery Payout** → Rider & Distributor get paid Buyer 2's leg immediately while Buyers 1 & 3 are still pending.
- **Voiceover**:
  > "Now watch progressive settlement. When the rider picks up the parcels, they attest Origin Handover and anyone can trigger the permissionless release to pay the supplier right away. At drop-off, Buyer 2 taps Touch ID—our Soroban contract verifies the WebAuthn P-256 assertion natively on-chain using `secp256r1_verify`—and immediately pays the rider and distributor for that leg without blocking on other buyers."

## 2:05 – 2:30 | Grace Window, Refund Safety & Closing (Code Quality)
- **Screen**: Scroll to the **Lifecycle & Deadline Timeline Bar** (`Pooling → Locked → Grace Window → Hard Cutoff`), point out the `claim_refund` safety guarantee and the Transaction Log with live Stellar Lab links.
- **Voiceover**:
  > "If a rider runs late, a built-in grace window protects active deliveries from premature refunds; after the hard cutoff, unattested legs unlock automatic `claim_refund` into `PartiallySettled` while already-attested legs stay releasable. Every transaction is verifiable on Stellar Lab, backed by 17 Rust invariant tests and zero admin privileges. Persistent identity, ephemeral finance, open commerce—that's Hangr Stash Protocol."
