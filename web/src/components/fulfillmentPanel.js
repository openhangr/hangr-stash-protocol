import { CONFIG, shortAddr } from '../config.js';
import { formatTusdc } from '../soroban.js';
import { getStoredPasskey, isWebAuthnSupported } from '../passkey.js';

const BPS_DENOMINATOR = 10_000n;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeEscrowStats(stash) {
  let totalCommitted = stash.total_goods;
  let totalReleasedOrReturned = stash.origin_handover_released ? stash.total_goods : 0n;

  for (const b of stash.buyers) {
    totalCommitted += b.delivery_deposit;
    const savings =
      b.actual_delivery_fee > 0n && b.delivery_deposit > b.actual_delivery_fee
        ? b.delivery_deposit - b.actual_delivery_fee
        : 0n;
    if (b.savings_claimed) {
      totalReleasedOrReturned += savings;
    }
    if (b.delivery_released) {
      totalReleasedOrReturned += b.actual_delivery_fee;
    }
    if (b.refunded) {
      // Account for any unattested goods/delivery refunded in Cancelled/PartiallySettled
      if (!stash.origin_handover_released && !stash.origin_handover_attested) {
        totalReleasedOrReturned += b.goods_amount;
      }
      if (!b.delivery_released && !b.delivered_attested) {
        totalReleasedOrReturned += b.actual_delivery_fee;
      }
    }
  }

  const remaining =
    totalCommitted > totalReleasedOrReturned ? totalCommitted - totalReleasedOrReturned : 0n;
  const pctSettled =
    totalCommitted > 0n
      ? Math.min(100, Number((totalReleasedOrReturned * 100n) / totalCommitted))
      : 100;

  return { totalCommitted, totalReleasedOrReturned, remaining, pctSettled };
}

function renderEscrowMeter(stash, contractBalance) {
  const { totalCommitted, totalReleasedOrReturned, remaining, pctSettled } =
    computeEscrowStats(stash);
  const isCompleted = stash.status === 'Completed';

  const completedBanner = isCompleted
    ? `
      <div class="completion-banner">
        <div>
          <strong>Stash #${stash.id} Completed · 0.00 ${CONFIG.tokenSymbol} Residual</strong>
          <div class="muted" style="font-size:12px;">
            Origin handover and every buyer delivery leg have been attested and released on-chain.
          </div>
        </div>
        <span class="pill pill-completed">100% Settled</span>
      </div>
    `
    : '';

  return `
    ${completedBanner}
    <div class="pooling-subcard" style="margin-bottom:14px;">
      <div class="pool-meter-row">
        <div>
          <strong style="font-size:13px;">Live Escrow Drain Meter</strong>
          <span class="muted" style="font-size:12px;margin-left:8px;">
            This stash remaining: <span class="mono">${formatTusdc(remaining)} ${CONFIG.tokenSymbol}</span>
            / <span class="mono">${formatTusdc(totalCommitted)}</span>
          </span>
        </div>
        <span class="pill ${remaining === 0n ? 'pill-completed' : 'pill-locked'}">
          Contract Balance: ${formatTusdc(contractBalance)} ${CONFIG.tokenSymbol}
        </span>
      </div>
      <div class="progress-track">
        <div class="progress-fill ${remaining === 0n ? 'fill-green' : 'fill-accent'}" style="width:${pctSettled}%;"></div>
      </div>
      <div class="muted" style="font-size:11.5px;margin-top:6px;">
        Released / returned: <span class="mono">${formatTusdc(totalReleasedOrReturned)} ${CONFIG.tokenSymbol}</span> (${pctSettled}%) ·
        Funds drain directly from the zero-admin contract to Supplier, Rider, Distributor, and Buyers as each milestone clears.
      </div>
    </div>
  `;
}

function renderOriginHandoverCard(stash, ctx) {
  const { activeSigner, isBusy, getKnownLabel, findSandboxRoleIdForAddress } = ctx;
  const nowSec = Math.floor(Date.now() / 1000);
  const windowOpen = stash.status === 'Locked' && nowSec <= stash.grace_deadline;
  const isRider = activeSigner?.publicKey === stash.rider;
  const riderRoleId = findSandboxRoleIdForAddress(stash.rider);
  const riderLabel = getKnownLabel(stash.rider) || shortAddr(stash.rider);
  const supplierLabel = getKnownLabel(stash.supplier) || shortAddr(stash.supplier);

  let statusPill = '<span class="pill pill-neutral">Pending Rider Attestation</span>';
  if (stash.origin_handover_released) {
    statusPill = '<span class="pill pill-completed">Released to Supplier</span>';
  } else if (stash.origin_handover_attested) {
    statusPill = '<span class="pill pill-locked">Attested · Ready to Release</span>';
  }

  let actionHtml = '';
  if (stash.origin_handover_released) {
    actionHtml = `
      <span class="muted" style="font-size:12px;">
        ✓ <span class="mono">${formatTusdc(stash.total_goods)} ${CONFIG.tokenSymbol}</span> transferred to ${escapeHtml(supplierLabel)}
      </span>
    `;
  } else if (stash.origin_handover_attested) {
    actionHtml = `
      <button
        class="btn btn-sm btn-green"
        id="btn-release-origin"
        ${isBusy || !activeSigner ? 'disabled' : ''}
      >
        Release ${formatTusdc(stash.total_goods)} ${CONFIG.tokenSymbol} to Supplier
      </button>
      <span class="pill pill-pooling">Permissionless</span>
    `;
  } else if (windowOpen) {
    if (isRider) {
      actionHtml = `
        <button
          class="btn btn-sm btn-primary"
          id="btn-attest-origin"
          ${isBusy ? 'disabled' : ''}
        >
          Attest Origin Handover (Rider)
        </button>
      `;
    } else if (riderRoleId) {
      actionHtml = `
        <button
          class="btn btn-sm btn-ghost"
          data-switch-role="${riderRoleId}"
          ${isBusy ? 'disabled' : ''}
        >
          Switch to Rider to Attest
        </button>
      `;
    } else {
      actionHtml = `<span class="muted" style="font-size:12px;">Connect Rider wallet (${escapeHtml(shortAddr(stash.rider))}) to attest handover.</span>`;
    }
  } else {
    actionHtml = `<span class="muted" style="font-size:12px;">Attestation window closed (past grace deadline).</span>`;
  }

  return `
    <div class="pooling-subcard" style="margin-bottom:14px;">
      <div class="card-header" style="margin-bottom:8px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <h4 class="card-title" style="font-size:13.5px;">Stage 1 · Origin Handover (Supplier → Rider)</h4>
          ${statusPill}
        </div>
        <span class="mono" style="font-size:12.5px;font-weight:600;">
          Goods Escrow: ${formatTusdc(stash.total_goods)} ${CONFIG.tokenSymbol}
        </span>
      </div>
      <div class="muted" style="font-size:12px;margin-bottom:10px;">
        Rider (<strong>${escapeHtml(riderLabel)}</strong>) confirms pickup from Supplier (<strong>${escapeHtml(supplierLabel)}</strong>).
        Once attested, <em>anyone</em> can trigger the permissionless goods release to Supplier.
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        ${actionHtml}
      </div>
    </div>
  `;
}

function renderBuyerDeliveryCards(stash, ctx) {
  const { activeSigner, isBusy, getKnownLabel, findSandboxRoleIdForAddress } = ctx;
  const nowSec = Math.floor(Date.now() / 1000);
  const windowOpen = stash.status === 'Locked' && nowSec <= stash.grace_deadline;
  const webAuthnOk = isWebAuthnSupported();
  const distBps = BigInt(stash.distributor_bps);

  const cards = stash.buyers
    .map((b, idx) => {
      const fee = b.actual_delivery_fee;
      const distShare = (fee * distBps) / BPS_DENOMINATOR;
      const riderShare = fee - distShare;
      const buyerLabel = getKnownLabel(b.buyer) || shortAddr(b.buyer);
      const isActiveBuyer = activeSigner?.publicKey === b.buyer;
      const buyerRoleId = findSandboxRoleIdForAddress(b.buyer);
      const hasOnChainPasskey = Boolean(b.passkey_pk);
      const storedPasskey = hasOnChainPasskey ? getStoredPasskey(stash.id, b.buyer) : null;

      let statusPill = '<span class="pill pill-neutral">Pending</span>';
      if (b.delivery_released) {
        statusPill = '<span class="pill pill-completed">Released</span>';
      } else if (b.delivered_attested) {
        statusPill = '<span class="pill pill-locked">Attested</span>';
      } else if (b.refunded) {
        statusPill = '<span class="pill pill-cancelled">Refunded</span>';
      }

      let controlsHtml = '';
      if (b.delivery_released) {
        controlsHtml = `
          <div class="muted" style="font-size:11.5px;margin-top:8px;">
            ✓ Paid Rider <span class="mono">${formatTusdc(riderShare)}</span> + Distributor <span class="mono">${formatTusdc(distShare)} ${CONFIG.tokenSymbol}</span>
          </div>
        `;
      } else if (b.delivered_attested) {
        controlsHtml = `
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px;">
            <button
              class="btn btn-sm btn-green"
              data-release-delivery-buyer="${escapeHtml(b.buyer)}"
              ${isBusy || !activeSigner ? 'disabled' : ''}
            >
              Release Delivery Payout
            </button>
            <span class="pill pill-pooling">Permissionless</span>
          </div>
        `;
      } else if (b.refunded) {
        controlsHtml = `<div class="muted" style="font-size:11.5px;margin-top:8px;">Buyer leg refunded.</div>`;
      } else if (windowOpen) {
        const walletBtn = isActiveBuyer
          ? `
            <button
              class="btn btn-sm btn-primary"
              data-attest-wallet-buyer="${escapeHtml(b.buyer)}"
              ${isBusy ? 'disabled' : ''}
            >
              Attest Delivery (Wallet)
            </button>
          `
          : buyerRoleId
            ? `
              <button
                class="btn btn-sm btn-ghost"
                data-switch-role="${buyerRoleId}"
                ${isBusy ? 'disabled' : ''}
              >
                Switch to Buyer #${idx + 1}
              </button>
            `
            : `<span class="muted" style="font-size:11.5px;">Connect buyer wallet to attest.</span>`;

        let passkeyBtn = '';
        if (hasOnChainPasskey) {
          if (storedPasskey && webAuthnOk) {
            passkeyBtn = `
              <button
                class="btn btn-sm btn-passkey"
                data-attest-passkey-buyer="${escapeHtml(b.buyer)}"
                ${isBusy || !activeSigner ? 'disabled' : ''}
                title="Sign on-chain challenge with Touch ID / device passkey (any active account can relay the tx)"
              >
                Attest via Device Passkey (P-256)
              </button>
            `;
          } else {
            passkeyBtn = `<span class="pill pill-neutral" title="Passkey registered on another browser/device">Passkey on-chain (local key missing)</span>`;
          }
        }

        controlsHtml = `
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px;">
            ${walletBtn}
            ${passkeyBtn}
          </div>
          ${
            hasOnChainPasskey && storedPasskey
              ? `<div class="muted" style="font-size:11px;margin-top:5px;">Passkey attestation is relayed permissionlessly — any active signer can submit after biometric sign.</div>`
              : ''
          }
        `;
      } else {
        controlsHtml = `<div class="muted" style="font-size:11.5px;margin-top:8px;">Grace window closed — eligible for refund.</div>`;
      }

      return `
        <div class="fulfillment-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
            <strong style="font-size:12.5px;">Buyer #${idx + 1} · ${escapeHtml(buyerLabel)}</strong>
            ${statusPill}
          </div>
          <div class="savings-numbers">
            <div>Delivery fee: <span class="mono">${formatTusdc(fee)} ${CONFIG.tokenSymbol}</span></div>
            <div>
              Split: Rider <span class="mono">${formatTusdc(riderShare)}</span> · Distributor <span class="mono">${formatTusdc(distShare)}</span>
            </div>
            <div>
              Passkey: ${
                hasOnChainPasskey
                  ? '<span class="pill pill-completed">P-256 Registered</span>'
                  : '<span class="muted">Wallet only</span>'
              }
            </div>
          </div>
          ${controlsHtml}
        </div>
      `;
    })
    .join('');

  return `
    <div>
      <div class="card-header" style="margin-bottom:8px;">
        <h4 class="card-title" style="font-size:13.5px;">Stage 2 · Per-Buyer Delivery ("Buyer Receives & Pays")</h4>
        <span class="muted" style="font-size:12px;">Independent legs — each buyer clears without blocking others</span>
      </div>
      <div class="fulfillment-grid">${cards}</div>
    </div>
  `;
}

/**
 * Renders Phase 4 Progressive Fulfillment, Releases & WebAuthn Passkey Attestation.
 * Shown when `stash.status` is `Locked`, `Completed`, or `PartiallySettled`.
 */
export function renderFulfillmentPanel(stash, ctx) {
  if (!stash) return '';
  if (!['Locked', 'Completed', 'PartiallySettled'].includes(stash.status)) {
    return '';
  }

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Progressive Fulfillment &amp; Settlement</h3>
          <div class="muted" style="font-size:12px;">
            Origin handover pays Supplier · Each buyer leg releases Rider &amp; Distributor independently · Native P-256 Passkey verification
          </div>
        </div>
        <span class="pill ${stash.status === 'Completed' ? 'pill-completed' : 'pill-locked'}">
          ${escapeHtml(stash.status)}
        </span>
      </div>

      ${renderEscrowMeter(stash, ctx.contractBalance)}
      ${renderOriginHandoverCard(stash, ctx)}
      ${renderBuyerDeliveryCards(stash, ctx)}
    </div>
  `;
}
