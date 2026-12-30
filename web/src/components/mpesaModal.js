import { accountExplorerUrl, shortAddr, txExplorerUrl } from '../config.js';
import { formatTusdc } from '../soroban.js';
import { isWebAuthnSupported } from '../passkey.js';
import { KES_PER_USD, formatKes } from '../mpesaRamp.js';
import {
  escapeHtml,
  findBuyerLegForParent,
  findSandboxRoleIdForAddress,
  state,
} from '../state.js';

export function renderMpesaModal() {
  const m = state.mpesaModal;
  if (!m?.open || !m.stkRequest) return '';

  const stk = m.stkRequest;
  const isPrompt = m.step === 'prompt';
  const isProcessing = m.step === 'processing';
  const isDone = m.step === 'done';

  const stepClass = (n) => {
    if (isDone || m.progressStep > n) return 'is-done';
    if (isProcessing && m.progressStep === n) return 'is-active';
    return '';
  };

  let nextRoleAction = null;
  if (isDone && state.stash && state.walletMode === 'sandbox' && state.sandbox?.actors) {
    const stash = state.stash;
    if (stash.status === 'Pooling' && stash.buyers.length < stash.max_buyers) {
      const nextBuyerRole = ['buyer1', 'buyer2', 'buyer3'].find(
        (rid) =>
          state.sandbox.actors[rid] &&
          !findBuyerLegForParent(stash, state.sandbox.actors[rid].publicKey)
      );
      if (nextBuyerRole) {
        nextRoleAction = {
          roleId: nextBuyerRole,
          label: `Next: ${state.sandbox.actors[nextBuyerRole].label} →`,
        };
      }
    } else if (stash.status === 'Locked' && !stash.origin_handover_attested) {
      const riderRoleId = findSandboxRoleIdForAddress(stash.rider);
      if (riderRoleId) {
        nextRoleAction = {
          roleId: riderRoleId,
          label: 'Next: Rider (Confirm Pickup) →',
        };
      }
    }
  }

  return `
    <div class="mpesa-overlay" id="mpesa-modal-overlay" role="dialog" aria-modal="true" aria-label="M-Pesa STK Push">
      <div class="mpesa-sheet">
        <div class="mpesa-head">
          <div class="mpesa-brand">
            <span class="mpesa-dot"></span>
            <div>
              <div class="mpesa-title">M-Pesa Express · STK Push</div>
              <div class="mpesa-sub">Emulated Daraja Ramp · 100% Real Stellar Testnet</div>
            </div>
          </div>
          ${
            !isProcessing
              ? '<button type="button" class="mpesa-close" id="btn-close-mpesa-modal" aria-label="Close">×</button>'
              : ''
          }
        </div>

        <div class="mpesa-amount-card">
          <div class="mpesa-amount-main">
            <span class="mpesa-amount-kes">${formatKes(stk.totalKes)}</span>
            <span class="mpesa-amount-usd">≈ $${formatTusdc(stk.totalStroops)} TUSDC</span>
          </div>
          <div class="mpesa-amount-breakdown">
            <span>Goods ${formatKes(stk.goodsKes)} ($${formatTusdc(stk.goodsStroops)})</span>
            <span>·</span>
            <span>Freight ${formatKes(stk.freightKes)} ($${formatTusdc(stk.freightStroops)})</span>
          </div>
          <div class="mpesa-amount-meta">
            <span>Paybill 174379 · Stash #${stk.stashId}</span>
            <span>1 USD = ${KES_PER_USD} KES</span>
          </div>
        </div>

        ${
          m.error
            ? `<div class="mpesa-error">${escapeHtml(m.error)}</div>`
            : ''
        }

        ${
          isPrompt
            ? `
              <form id="mpesa-stk-form" class="mpesa-form">
                <label class="mpesa-field">
                  <span class="mpesa-label">Phone Number (Sandbox default works globally)</span>
                  <input
                    id="mpesa-phone-input"
                    name="phone"
                    type="tel"
                    value="${escapeHtml(m.phone)}"
                    placeholder="254708374149"
                    required
                  />
                </label>

                <label class="mpesa-field">
                  <span class="mpesa-label">M-Pesa PIN (any 4 digits in sandbox)</span>
                  <input
                    id="mpesa-pin-input"
                    name="pin"
                    type="password"
                    inputmode="numeric"
                    maxlength="4"
                    pattern="\\d{4}"
                    value="${escapeHtml(m.pin)}"
                    required
                  />
                </label>

                ${
                  isWebAuthnSupported()
                    ? `
                      <label class="mpesa-check">
                        <input id="mpesa-passkey-check" type="checkbox" ${m.registerPasskey ? 'checked' : ''} />
                        <span>Also register device Passkey (Touch ID / Face ID) for doorstep delivery</span>
                      </label>
                    `
                    : ''
                }

                <div class="mpesa-ephemeral-note">
                  No crypto wallet needed. Approving spawns a disposable <strong>CAP-33 Stellar ephemeral account</strong>, joins Soroban escrow, and auto-deletes itself (<code>accountMerge</code>) when settled.
                </div>

                <div class="mpesa-checkout-id">
                  CheckoutRequestID: <span>${escapeHtml(stk.checkoutRequestId)}</span>
                </div>

                <div class="mpesa-actions">
                  <button type="button" class="hc-btn" id="btn-cancel-mpesa-modal">Cancel</button>
                  <button type="submit" class="mpesa-pay-btn" id="btn-confirm-mpesa-pay">
                    Approve ${formatKes(stk.totalKes)}
                  </button>
                </div>
              </form>
            `
            : `
              <div class="mpesa-lifecycle">
                <div class="mpesa-step ${stepClass(1)}">
                  <span class="mpesa-step-num">1</span>
                  <div class="mpesa-step-body">
                    <div class="mpesa-step-title">M-Pesa Paid · ${escapeHtml(stk.receiptCode)}</div>
                    <div class="mpesa-step-sub">${formatKes(stk.totalKes)} from ${escapeHtml(stk.maskedPhone)}</div>
                  </div>
                </div>
                <div class="mpesa-step ${stepClass(2)}">
                  <span class="mpesa-step-num">2</span>
                  <div class="mpesa-step-body">
                    <div class="mpesa-step-title">Ephemeral Stellar Wallet Born (CAP-33)</div>
                    <div class="mpesa-step-sub">
                      ${
                        m.ephemeralAddress
                          ? `<a class="hc-link" href="${accountExplorerUrl(m.ephemeralAddress)}" target="_blank" rel="noreferrer">${shortAddr(m.ephemeralAddress, 6, 5)} ↗</a>`
                          : 'Sponsoring 1 XLM reserve + 0.5 XLM fees + TUSDC…'
                      }
                      ${
                        m.createTx
                          ? ` · <a class="hc-link" href="${txExplorerUrl(m.createTx)}" target="_blank" rel="noreferrer">create tx ↗</a>`
                          : ''
                      }
                    </div>
                  </div>
                </div>
                <div class="mpesa-step ${stepClass(3)}">
                  <span class="mpesa-step-num">3</span>
                  <div class="mpesa-step-body">
                    <div class="mpesa-step-title">Joined Soroban Stash #${stk.stashId}</div>
                    <div class="mpesa-step-sub">
                      ${
                        m.joinTx
                          ? `Escrowed $${formatTusdc(stk.totalStroops)} TUSDC · <a class="hc-link" href="${txExplorerUrl(m.joinTx)}" target="_blank" rel="noreferrer">join tx ↗</a>`
                          : escapeHtml(m.progressLabel || 'Submitting on-chain escrow…')
                      }
                    </div>
                  </div>
                </div>
              </div>

              ${
                isDone
                  ? `
                    <div class="mpesa-done-note">
                      Your disposable Stellar account is active only for Stash #${stk.stashId}. When savings/delivery settle, leftover funds sweep back to M-Pesa and the Stellar account is permanently merged &amp; closed (0 XLM).
                    </div>
                    <div class="mpesa-actions">
                      ${
                        nextRoleAction
                          ? `
                            <button type="button" class="hc-btn" id="btn-done-mpesa-modal">
                              Stay Here
                            </button>
                            <button type="button" class="mpesa-pay-btn" data-mpesa-next-role="${escapeHtml(nextRoleAction.roleId)}">
                              ${escapeHtml(nextRoleAction.label)}
                            </button>
                          `
                          : `
                            <button type="button" class="mpesa-pay-btn" id="btn-done-mpesa-modal">
                              Continue in Field Pad
                            </button>
                          `
                      }
                    </div>
                  `
                  : `
                    <div class="mpesa-status-line">${escapeHtml(m.progressLabel)}</div>
                  `
              }
            `
        }
      </div>
    </div>
  `;
}

export function renderMpesaSmsToast() {
  const toast = state.mpesaSmsToast;
  if (!toast) return '';
  return `
    <div class="mpesa-sms-toast" role="status" aria-live="polite">
      <div class="mpesa-sms-head">
        <span class="mpesa-sms-badge">M-PESA · B2C PAYOUT (EMULATED)</span>
        <button type="button" class="mpesa-close" id="btn-dismiss-mpesa-toast" aria-label="Dismiss">×</button>
      </div>
      <div class="mpesa-sms-body">${escapeHtml(toast.smsText)}</div>
      ${
        toast.mergeTx
          ? `
            <div class="mpesa-sms-links">
              <a class="hc-link" href="${txExplorerUrl(toast.mergeTx)}" target="_blank" rel="noreferrer">Verify accountMerge (wallet deleted) on Stellar Lab ↗</a>
            </div>
          `
          : ''
      }
    </div>
  `;
}
