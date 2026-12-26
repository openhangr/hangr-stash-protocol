# Hangr Stash Protocol — Stellar Hacks: Full Orbit Build Plan

**Target:** Stellar Hacks: Full Orbit (Deadline: **29 December 2026 · 11:00 PM EAT**)
**Repo:** `hangr-stash-protocol` (standalone)
**Core Demo:** 3 retailers collectively fund `$1,000` Test USDC (`$400 + $350 + $250`) into a zero-admin Soroban settlement contract, unlocking dependency-ordered milestone payouts (`Manufacturer $800 → Transporter $150 → Distributor $50`), with independent expiry refunds and native WebAuthn P-256 (`secp256r1_verify`) passkey attestations.

---

## Phase 0 — Repo & Testnet Warmup
*Goal: Prove the build → deploy → invoke loop works on Stellar Testnet before writing real logic.*

- [x] **Step 1 — Create standalone repo**: Initialize `/Users/mar-tina/Desktop/hangr-stash-protocol` with `git` (`openhangr` / `martina@openhangr.com`) and folder layout (`contracts/stash`, `contracts/test-usdc`, `web`, `scripts`).
  - *Check*: Clean `git status` with initial commit.
- [ ] **Step 2 — Set up Testnet deployer identity**: Configure `stellar` CLI for `testnet`, generate a `deployer` keypair, and fund it via Friendbot.
  - *Check*: `stellar keys address deployer` returns a `G...` address with testnet XLM balance.
- [ ] **Step 3 — Scaffold Soroban Cargo workspace**: Set up `Cargo.toml` with `soroban-sdk` and a minimal hello-world contract.
  - *Check*: `stellar contract build` outputs a `.wasm` file with zero errors.
- [ ] **Step 4 — Testnet ping deploy**: Deploy that hello-world `.wasm` to Testnet and invoke it once via CLI.
  - *Check*: CLI returns the response and the contract ID appears on Stellar Expert (testnet).

---

## Phase 1 — Contract Interface & Data Model
*Goal: Lock down the exact types, errors, and function signatures before writing any behavior.*

- [ ] **Step 5 — Define storage types (`types.rs`)**:
  - `StashStatus`: `Funding`, `Active`, `Completed`, `Cancelled`
  - `BuyerCommitment`: buyer address, committed amount, funded amount, refunded flag
  - `Milestone`: id, role label, beneficiary address, amount, dependency milestone IDs, attestor address, optional P-256 passkey public key (65 bytes), attested flag, released flag
  - `StashAgreement`: id, token address, funding target, total funded, funding deadline, delivery deadline, buyers list, milestones list, status *(explicitly no admin/owner field)*
  - *Check*: Compiles cleanly.
- [ ] **Step 6 — Define error enum (`errors.rs`)**:
  - Explicit contract error codes: `NotBuyer`, `Overfunded`, `FundingDeadlinePassed`, `FundingDeadlineNotPassed`, `NotActive`, `DependencyNotMet`, `UnauthorizedAttestor`, `AlreadyAttested`, `AlreadyReleased`, `InvalidPasskeySignature`, `NonceAlreadyUsed`, `InvalidConfig`.
  - *Check*: Compiles cleanly.
- [ ] **Step 7 — Stub the 8 public contract functions (`lib.rs`)**:
  - `create_stash`
  - `fund`
  - `attest_milestone` *(standard Stellar wallet auth)*
  - `attest_milestone_passkey` *(native WebAuthn `secp256r1_verify`)*
  - `release_milestone`
  - `claim_refund`
  - `get_stash`
  - `get_stash_count`
  - *Check*: `stellar contract build` succeeds with the full ABI stubbed.

---

## Phase 2 — Core Settlement Logic (One Function at a Time)
*Goal: Implement each state transition cleanly with strict checks-effects-interactions.*

- [ ] **Step 8 — Implement `create_stash`**: Validate `sum(buyer commitments) == funding_target == sum(milestone amounts)`, validate dependency indices (no cycles or out-of-range IDs), persist agreement under incrementing `stash_id`, emit `StashCreated`.
  - *Check*: Compiles cleanly.
- [ ] **Step 9 — Implement `fund`**: Require `buyer.require_auth()`, verify status is `Funding` and before `funding_deadline`, reject overfunding, pull tokens via `token::Client::transfer`, update `total_funded`, auto-transition to `Active` when `total_funded == funding_target`, emit `StashFunded` / `StashActivated`.
  - *Check*: Compiles cleanly.
- [ ] **Step 10 — Implement `claim_refund`**: Verify status is `Funding` and `ledger.timestamp() > funding_deadline`, verify buyer has an unrefunded deposit, mark refunded *before* transfer, return exact deposit via `token::Client`, mark `Cancelled` once all deposits are refunded, emit `RefundClaimed`.
  - *Check*: Compiles cleanly.
- [ ] **Step 11 — Implement `attest_milestone`**: Verify status is `Active`, verify all dependency milestones are already attested, require `attestor.require_auth()`, mark milestone attested, emit `MilestoneAttested`.
  - *Check*: Compiles cleanly.
- [ ] **Step 12 — Implement `release_milestone`**: Verify milestone is attested and not yet released, mark released *before* transfer, transfer exact milestone amount to `beneficiary`, transition stash to `Completed` when all milestones are released, emit `MilestoneReleased` / `StashCompleted`.
  - *Check*: Compiles cleanly.
- [ ] **Step 13 — Implement `attest_milestone_passkey`**: Verify `clientDataJSON` contains expected base64url challenge bound to `(contract_id, stash_id, milestone_id, nonce)`, compute `sha256(auth_data || sha256(client_data_json))`, verify with Soroban's native `env.crypto().secp256r1_verify`, mark nonce used, mark milestone attested.
  - *Check*: Compiles cleanly.

---

## Phase 3 — Automated Tests & Security Invariants
*Goal: Prove every financial invariant locally via `cargo test` before touching Testnet.*

- [ ] **Step 14 — Happy-path collective procurement test**: 3 retailers fund `$400 + $350 + $250 = $1,000` → activates → Manufacturer attested & paid `$800` → Transporter attested & paid `$150` → Distributor attested & paid `$50` → status `Completed`, contract balance `0`.
  - *Check*: `cargo test` passes.
- [ ] **Step 15 — Dependency enforcement test**: Prove Transporter cannot attest/release before Manufacturer handover, and Distributor cannot before Transporter delivery.
  - *Check*: `cargo test` passes.
- [ ] **Step 16 — Underfunded expiry refund test**: Retailers 1 & 2 fund `$750`, Retailer 3 never funds, ledger time advances past deadline → Retailers 1 & 2 independently reclaim `$400` and `$350`, contract balance `0`.
  - *Check*: `cargo test` passes.
- [ ] **Step 17 — Adversarial invariant tests**: Double-release fails, overfunding fails, unauthorized attestor fails, refund before deadline fails, refund after activation fails.
  - *Check*: `cargo test` passes.
- [ ] **Step 18 — Native P-256 passkey test**: Verify a real WebAuthn P-256 signature unlocks a milestone, and that a replayed nonce or tampered payload is rejected.
  - *Check*: Full `cargo test` suite passes 100%.

---

## Phase 4 — Testnet Deployment & Live Smoke Run
*Goal: Deploy both Test USDC and StashProtocol to live Stellar Testnet and verify real transactions.*

- [ ] **Step 19 — Deploy Test USDC faucet token**: Deploy a minimal SEP-41 test USDC contract with a public `mint` function (so the web demo and judges can mint test USDC in 1 click).
  - *Check*: Mint `$1,000` Test USDC to deployer via CLI and verify balance.
- [ ] **Step 20 — Build, optimize, and deploy `StashProtocol`**: Run `stellar contract build` + `stellar contract optimize` and deploy to Stellar Testnet. Save contract IDs to `deployments/testnet.json`.
  - *Check*: Contract ID visible on Stellar Expert (testnet).
- [ ] **Step 21 — Live Testnet CLI smoke run**: Execute one full 6-party lifecycle (create → 3 funds → 3 attestations & releases → `$0` balance) on real Testnet and log the real tx hashes.
  - *Check*: Every tx confirmed on Stellar Expert.

---

## Phase 5 — Standalone Interactive Web Demo
*Goal: Let a judge run the entire 6-party collective procurement flow on live Testnet in 60 seconds with zero setup friction.*

- [ ] **Step 22 — Scaffold `web/` app**: Minimal Vite + JS + `@stellar/stellar-sdk` styled cleanly after Hangr, reading deployed contract IDs from config.
  - *Check*: Dev server loads locally and reads `get_stash_count` from Testnet RPC.
- [ ] **Step 23 — Build 1-Click Testnet Sandbox Bar**:
  - "Start Demo" button: generates 6 ephemeral Testnet keypairs in-browser, funds them with XLM via Friendbot, mints `$400 / $350 / $250` Test USDC to Retailers 1–3, and creates live `Stash #001` on-chain.
  - Optional "Connect Freighter" toggle for judges who want to sign with their own wallet.
  - *Check*: Clicking "Start Demo" creates a real Testnet stash in ~10 seconds.
- [ ] **Step 24 — Build Collective Funding Panel**: 3 retailer cards (`$400`, `$350`, `$250`), live funding progress bar (`$0 → $1,000`), live on-chain contract balance, individual "Fund" buttons, and clickable Stellar Expert tx links.
  - *Check*: Funding all 3 retailers flips the badge from `Funding` to `Active` on-chain.
- [ ] **Step 25 — Build Dependent Milestone Panel**: 3 milestone cards (`Manufacturer $800`, `Transporter $150`, `Distributor $50`) showing live dependency locks, "Attest & Release" buttons, live payout receipts, and balance dropping `$1,000 → $200 → $50 → $0 (Completed)`.
  - *Check*: Full happy path works in browser with real Stellar Expert links for every step.
- [ ] **Step 26 — Build Expiry & Refund Demo Tab**: 1-click "Demo Failed Funding" button that creates a stash with a 30-second deadline, funds only 2 of 3 retailers, shows a live countdown, and unlocks "Claim Refund" for each retailer once expired.
  - *Check*: Both retailers reclaim their exact USDC on-chain.
- [ ] **Step 27 — Wire WebAuthn Passkey Attestation**: Let a judge register a real device passkey (Touch ID / Face ID / PIN) as a milestone attestor and sign an attestation verified on-chain by Soroban's `secp256r1_verify`.
  - *Check*: Passkey prompt triggers, submits to Testnet, and unlocks the milestone on-chain.

---

## Phase 6 — Polish, Deploy, Video & Submit
*Goal: Ship a judge-ready submission well before 29 Dec 2026 · 11:00 PM EAT.*

- [ ] **Step 28 — Fresh-browser QA pass**: Test happy path, refund path, and passkey path from scratch; verify every Stellar Expert link and layout.
- [ ] **Step 29 — Host live web demo**: Deploy `web/` to a public static URL (GitHub Pages / Vercel / Cloudflare Pages).
  - *Check*: Public URL works in an incognito window.
- [ ] **Step 30 — Write `README.md`**: Problem statement, architecture diagram, live demo URL, deployed Testnet contract IDs + Stellar Expert links, local build/test commands, and clear note distinguishing new hackathon work.
- [ ] **Step 31 — Record 2–3 minute demo video**: 30s real-world Hangr Stashes story → 90s live demo (collective funding, dependency-locked payouts, passkey attestation, Stellar Expert proof) → 30s refund safety & architecture.
- [ ] **Step 32 — Final check & submit**: Push public GitHub repo, verify no secrets committed, submit repo + live URL + video on DoraHacks.
