import { shortAddr, txExplorerUrl } from '../config.js';
import { formatTusdc, parseTusdc } from '../soroban.js';
import { getStoredPasskey, isWebAuthnSupported } from '../passkey.js';
import {
  buildHandoverQrPayload,
  getStoredHandoverSecret,
  isBarcodeScannerSupported,
  renderQrSvg,
} from '../handover.js';
import { classifyGeoPoint, friendlyScopeLabel, inferRouteName } from '../presets.js';
import { computeRefundBreakdown, formatVerbCountdown } from '../components/timelineBar.js';
import { getEphemeralWallet } from '../wallet.js';
import { formatKes, tusdcStroopsToKes } from '../mpesaRamp.js';
import {
  BPS_DENOMINATOR,
  cleanLabel,
  escapeHtml,
  findBuyerLegForParent,
  findMpesaBuyerContextForStash,
  findSandboxRoleIdForAddress,
  friendlyStatus,
  getEphemeralForParentInStash,
  getEphemeralSweepEligibility,
  getKnownLabel,
  getUnclaimedSavings,
  state,
} from '../state.js';

function getLockedSeatOwner(roleId) {
  if (!roleId || !state.multiplayer?.roomCode) return null;
  const seat = state.multiplayer.seats?.[roleId];
  if (!seat) return null;
  if (state.multiplayer.ownedRole === roleId) return null;
  return seat.name || 'Another player';
}

function renderRoleActionBtn(
  roleId,
  label,
  { primary = false, busy = false, roleLabel = null, showSwitchSeat = false } = {}
) {
  const lockedBy = getLockedSeatOwner(roleId);
  if (lockedBy) {
    const displayRole = roleLabel || state.sandbox?.actors?.[roleId]?.label || roleId;
    const waitBadge = `<span class="hc-tag is-amber" title="Locked by ${escapeHtml(lockedBy)}">🔒 Waiting on ${escapeHtml(displayRole)} (${escapeHtml(lockedBy)})</span>`;
    if (showSwitchSeat) {
      return `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;justify-content:flex-end;">${waitBadge}<button type="button" class="hc-btn" data-open-room-modal="1" ${busy ? 'disabled' : ''}>Switch Seat</button></div>`;
    }
    return waitBadge;
  }
  return `<button type="button" class="hc-btn ${primary ? 'hc-btn-primary' : ''}" data-switch-role="${escapeHtml(roleId)}" ${busy ? 'disabled' : ''}>${escapeHtml(label)}</button>`;
}

function renderOversightStream(ctx) {
  const {
    stash,
    activeSigner,
    busy,
    nowSec,
    routeName,
    supplierName,
    riderName,
    outerMult,
    isFull,
    pastPoolingDeadline,
    poolPct,
    isSupplier,
    showFulfillment,
    windowOpen,
    inGrace,
    refundsOpen,
    webAuthnOk,
    distBps,
  } = ctx;

  const items = [];
  items.push(
    `<div class="hc-divider">Stash #${stash.id} · ${escapeHtml(routeName)} · ${isSupplier ? 'Supplier' : 'Distributor'} view</div>`
  );

  // 1. Opening message from Supplier
  items.push(`
    <div class="hc-item">
      <div class="hc-meta">
        <div class="hc-meta-left">
          <span class="hc-sender ${isSupplier ? 'is-me' : ''}">${escapeHtml(supplierName)}</span>
          <span class="hc-tag">${escapeHtml(friendlyScopeLabel(stash.scope))}</span>
        </div>
        <span class="hc-tag">base $${formatTusdc(stash.rider_base_fee)}</span>
      </div>
      <p class="hc-body">
        Opened group corridor <strong>${escapeHtml(routeName)}</strong> for up to <strong>${stash.max_buyers}</strong> buyers.
      </p>
      <div class="hc-sub">
        <span>Joined ${stash.buyers.length}/${stash.max_buyers}</span>
        <span>Goods $${formatTusdc(stash.total_goods)}</span>
        ${
          stash.status === 'Pooling'
            ? `<span data-countdown-target="${stash.pooling_deadline}" data-countdown-future="Closes" data-countdown-past="Closed">${formatVerbCountdown(stash.pooling_deadline, nowSec, 'Closes', 'Closed')}</span>`
            : ''
        }
      </div>
      ${
        stash.status === 'Pooling'
          ? `
            <div class="hc-progress-track">
              <div class="hc-progress-fill" style="width:${poolPct}%"></div>
            </div>
          `
          : ''
      }
      ${
        stash.status === 'Pooling' && activeSigner && (isFull || pastPoolingDeadline)
          ? `
            <div class="hc-actions">
              <button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash" ${busy ? 'disabled' : ''}>
                Lock Stash
              </button>
            </div>
          `
          : ''
      }
    </div>
  `);

  // 2. All buyers who joined
  stash.buyers.forEach((b, idx) => {
    const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
    const info = classifyGeoPoint(stash.to_zone, b.lat_e6, b.lon_e6);
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <div class="hc-meta-left">
            <span class="hc-sender">${escapeHtml(name)}</span>
            <span class="hc-tag ${b.in_outer_ring ? 'is-amber' : 'is-live'}">
              ${b.in_outer_ring ? `Outer ${outerMult}×` : 'Core 1.0×'}
            </span>
          </div>
          <span class="hc-tag">${(info.distanceM / 1000).toFixed(1)} km</span>
        </div>
        <p class="hc-body">
          Joined with <strong>$${formatTusdc(b.goods_amount)}</strong> goods + <strong>$${formatTusdc(b.delivery_deposit)}</strong> freight deposit.
        </p>
        ${
          b.passkey_pk
            ? `<div class="hc-sub"><span>WebAuthn P-256 passkey registered</span></div>`
            : ''
        }
      </div>
    `);
  });

  // 3. Post-lock settlement items
  if (showFulfillment) {
    const totalSavings = stash.buyers.reduce((acc, b) => {
      const s =
        b.actual_delivery_fee > 0n && b.delivery_deposit > b.actual_delivery_fee
          ? b.delivery_deposit - b.actual_delivery_fee
          : 0n;
      return acc + s;
    }, 0n);

    const savingsRows = stash.buyers
      .map((b, idx) => {
        const savings =
          b.delivery_deposit > b.actual_delivery_fee
            ? b.delivery_deposit - b.actual_delivery_fee
            : 0n;
        if (savings <= 0n) return '';
        const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
        const roleId = findSandboxRoleIdForAddress(b.buyer);

        let ctrl = '';
        if (b.savings_claimed) {
          ctrl = `<span class="hc-tag is-live">claimed ✓</span>`;
        } else if (roleId) {
          ctrl = renderRoleActionBtn(roleId, `Switch to ${name}`, { busy, roleLabel: name });
        } else {
          ctrl = `<span class="hc-tag">claimable</span>`;
        }

        return `
          <div class="hc-subrow ${b.savings_claimed ? 'is-done' : ''}">
            <div class="hc-subrow-info">
              <span>${escapeHtml(name)}</span>
              <div class="hc-subrow-meta">$${formatTusdc(b.delivery_deposit)} → $${formatTusdc(b.actual_delivery_fee)} (save $${formatTusdc(savings)})</div>
            </div>
            <div>${ctrl}</div>
          </div>
        `;
      })
      .filter(Boolean)
      .join('');

    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Soroban · Locked</span>
          <span class="hc-tag is-live">$${formatTusdc(totalSavings)} saved</span>
        </div>
        <p class="hc-body">Final freight split locked. Claim savings now or they auto-refund on delivery.</p>
        ${savingsRows ? `<div class="hc-sublist">${savingsRows}</div>` : ''}
      </div>
    `);

    // Stage 1: Pickup Confirmation
    const riderRoleId = findSandboxRoleIdForAddress(stash.rider);
    let originBody = '';
    let originActions = '';
    let originTag = '';

    if (stash.origin_handover_attested) {
      originTag = `<span class="hc-tag is-live">picked up ✓</span>`;
      originBody = `Picked up from <strong>${escapeHtml(supplierName)}</strong>. No funds release on pickup — each buyer&apos;s delivery confirmation pays <strong>${escapeHtml(supplierName)}</strong> + Rider + Hub.`;
    } else {
      originTag = `<span class="hc-tag is-amber">stage 1 · pickup pending</span>`;
      originBody = `Waiting for <strong>${escapeHtml(riderName)}</strong> to confirm pickup from <strong>${escapeHtml(supplierName)}</strong>. No funds release on pickup; buyers cannot confirm delivery until pickup is recorded.`;
      if (windowOpen && riderRoleId) {
        originActions = `
          <div class="hc-actions">
            ${renderRoleActionBtn(riderRoleId, `Switch to ${riderName} to Confirm Pickup`, {
              primary: true,
              busy,
              roleLabel: riderName,
              showSwitchSeat: true,
            })}
          </div>
        `;
      }
    }

    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender">${escapeHtml(riderName)}</span>
          ${originTag}
        </div>
        <p class="hc-body">${originBody}</p>
        ${originActions}
      </div>
    `);

    // Stage 2: Per-Buyer Drop-offs
    const deliveredCount = stash.buyers.filter((b) => b.delivery_released).length;
    const legRows = stash.buyers
      .map((b, idx) => {
        const fee = b.actual_delivery_fee;
        const distShare = (fee * distBps) / BPS_DENOMINATOR;
        const riderShare = fee - distShare;
        const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
        const buyerRoleId = findSandboxRoleIdForAddress(b.buyer);
        const hasPasskey = Boolean(b.passkey_pk);
        const storedPasskey = hasPasskey ? getStoredPasskey(stash.id, b.buyer) : null;

        let ctrl = '';
        if (b.delivery_released) {
          ctrl = `<span class="hc-tag is-live">paid ✓</span>`;
        } else if (b.delivered_attested) {
          ctrl = `<button type="button" class="hc-btn hc-btn-primary" data-release-delivery-buyer="${escapeHtml(b.buyer)}" ${busy || !activeSigner ? 'disabled' : ''}>Release $${formatTusdc(fee)}</button>`;
        } else if (b.refunded) {
          ctrl = `<span class="hc-tag is-danger">refunded</span>`;
        } else if (!stash.origin_handover_attested) {
          ctrl = `<span class="hc-tag">awaiting pickup</span>`;
        } else if (windowOpen) {
          const wBtn = buyerRoleId
            ? renderRoleActionBtn(buyerRoleId, name, { busy, roleLabel: name })
            : `<span class="hc-tag">awaiting buyer</span>`;
          const pBtn =
            hasPasskey && storedPasskey && webAuthnOk
              ? `<button type="button" class="hc-btn hc-btn-live" data-attest-passkey-buyer="${escapeHtml(b.buyer)}" ${busy || !activeSigner ? 'disabled' : ''}>Passkey</button>`
              : '';
          ctrl = `<div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;">${wBtn}${pBtn}</div>`;
        } else {
          ctrl = `<span class="hc-tag">closed</span>`;
        }

        return `
          <div class="hc-subrow ${b.delivery_released ? 'is-done' : ''}">
            <div class="hc-subrow-info">
              <span>${escapeHtml(name)}${hasPasskey ? ' · 🔑' : ''}</span>
              <div class="hc-subrow-meta">Supplier $${formatTusdc(b.goods_amount)} · Rider $${formatTusdc(riderShare)} · Hub $${formatTusdc(distShare)}</div>
            </div>
            <div>${ctrl}</div>
          </div>
        `;
      })
      .join('');

    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Stage 2 · Receive &amp; Pay</span>
          <span class="hc-tag ${deliveredCount === stash.buyers.length ? 'is-live' : ''}">${deliveredCount}/${stash.buyers.length} settled</span>
        </div>
        <p class="hc-body">${
          stash.origin_handover_attested
            ? `Each buyer confirms doorstep receipt independently — their goods payment (to ${escapeHtml(supplierName)}) and freight (to ${escapeHtml(riderName)} &amp; Hub) auto-release together.`
            : `Unlocks once ${escapeHtml(riderName)} confirms Stage 1 pickup from ${escapeHtml(supplierName)}.`
        }</p>
        <div class="hc-sublist">${legRows}</div>
      </div>
    `);
  }

  // 4. Grace window or refunds
  if (inGrace) {
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Grace Window</span>
          <span class="hc-tag is-amber" data-countdown-target="${stash.grace_deadline}" data-countdown-future="Ends" data-countdown-past="Ended">${formatVerbCountdown(stash.grace_deadline, nowSec, 'Ends', 'Ended')}</span>
        </div>
        <p class="hc-body">Late deliveries can still be attested until the grace cutoff. Refunds unlock automatically afterward.</p>
      </div>
    `);
  } else if (refundsOpen) {
    const refundRows = stash.buyers
      .map((b, idx) => {
        const bd = computeRefundBreakdown(stash, b, nowSec);
        const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
        const roleId = findSandboxRoleIdForAddress(b.buyer);

        let ctrl = '';
        if (bd.alreadyRefunded) {
          ctrl = `<span class="hc-tag is-live">refunded ✓</span>`;
        } else if (bd.total === 0n) {
          ctrl = `<span class="hc-tag">delivered</span>`;
        } else if (roleId) {
          ctrl = renderRoleActionBtn(roleId, `Switch to ${name}`, { busy, roleLabel: name });
        } else {
          ctrl = `<span class="hc-tag">refundable</span>`;
        }

        return `
          <div class="hc-subrow ${bd.alreadyRefunded ? 'is-done' : ''}">
            <div class="hc-subrow-info">
              <span>${escapeHtml(name)}</span>
              <div class="hc-subrow-meta">Eligible $${formatTusdc(bd.total)}</div>
            </div>
            <div>${ctrl}</div>
          </div>
        `;
      })
      .join('');

    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Refunds Unlocked</span>
          <span class="hc-tag is-danger">${escapeHtml(friendlyStatus(stash.status))}</span>
        </div>
        <p class="hc-body">Unconfirmed goods and freight deposits are open for self-service claim.</p>
        <div class="hc-sublist">${refundRows}</div>
      </div>
    `);
  }

  if (stash.status === 'Completed') {
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Settled</span>
          <span class="hc-tag is-live">0.00 TUSDC residual</span>
        </div>
        <p class="hc-body">All supplier, rider, distributor, and buyer savings settled on Soroban.</p>
      </div>
    `);
  }

  return items;
}

function renderRiderStream(ctx) {
  const {
    stash,
    busy,
    nowSec,
    routeName,
    supplierName,
    riderName,
    isFull,
    pastPoolingDeadline,
    poolPct,
    showFulfillment,
    windowOpen,
    webAuthnOk,
    distBps,
  } = ctx;

  const items = [];
  items.push(`<div class="hc-divider">Stash #${stash.id} · ${escapeHtml(routeName)} · Rider</div>`);

  items.push(`
    <div class="hc-item">
      <div class="hc-meta">
        <div class="hc-meta-left">
          <span class="hc-sender">${escapeHtml(supplierName)}</span>
          <span class="hc-tag">${escapeHtml(friendlyScopeLabel(stash.scope))}</span>
        </div>
        <span class="hc-tag">base $${formatTusdc(stash.rider_base_fee)}</span>
      </div>
      <p class="hc-body">
        Corridor <strong>${escapeHtml(routeName)}</strong> · <strong>${stash.buyers.length}/${stash.max_buyers}</strong> drop-offs · Goods <strong>$${formatTusdc(stash.total_goods)}</strong>.
      </p>
      ${
        stash.status === 'Pooling'
          ? `
            <div class="hc-sub">
              <span>Waiting for buyers to lock the run</span>
              <span data-countdown-target="${stash.pooling_deadline}" data-countdown-future="Closes" data-countdown-past="Closed">${formatVerbCountdown(stash.pooling_deadline, nowSec, 'Closes', 'Closed')}</span>
            </div>
            <div class="hc-progress-track">
              <div class="hc-progress-fill" style="width:${poolPct}%"></div>
            </div>
          `
          : ''
      }
      ${
        stash.status === 'Pooling' && (isFull || pastPoolingDeadline)
          ? `
            <div class="hc-actions">
              <button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash" ${busy ? 'disabled' : ''}>
                Lock Stash
              </button>
            </div>
          `
          : ''
      }
    </div>
  `);

  if (showFulfillment) {
    let originTag = '';
    let originBody = '';
    let originActions = '';

    if (stash.origin_handover_attested) {
      originTag = `<span class="hc-tag is-live">picked up ✓</span>`;
      originBody = `Pickup confirmed from <strong>${escapeHtml(supplierName)}</strong>. Drop-offs are unlocked — no funds are held by you; each buyer&apos;s confirmation pays ${escapeHtml(supplierName)} and your freight directly.`;
    } else {
      originTag = `<span class="hc-tag is-amber">step 1 · pickup</span>`;
      originBody = `Collect the group order from <strong>${escapeHtml(supplierName)}</strong> and confirm pickup to unlock drop-offs (no funds release on pickup).`;
      if (windowOpen) {
        originActions = `
          <div class="hc-actions">
            <button type="button" class="hc-btn hc-btn-primary" id="btn-attest-origin" ${busy ? 'disabled' : ''}>
              Confirm Pickup
            </button>
          </div>
        `;
      }
    }

    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-me">You (${escapeHtml(riderName)})</span>
          ${originTag}
        </div>
        <p class="hc-body">${originBody}</p>
        ${originActions}
      </div>
    `);

    const deliveredCount = stash.buyers.filter((b) => b.delivery_released).length;
    if (!stash.origin_handover_attested) {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Step 2 · Drop-offs</span>
            <span class="hc-tag">locked</span>
          </div>
          <p class="hc-body">Confirm pickup from <strong>${escapeHtml(supplierName)}</strong> first. Buyers cannot confirm delivery until pickup is recorded.</p>
        </div>
      `);
    } else {
      const legRows = stash.buyers
        .map((b, idx) => {
          const fee = b.actual_delivery_fee;
          const distShare = (fee * distBps) / BPS_DENOMINATOR;
          const riderShare = fee - distShare;
          const name = cleanLabel(getKnownLabel(b.buyer), `Buyer ${idx + 1}`);
          const hasPasskey = Boolean(b.passkey_pk);
          const storedPasskey = hasPasskey ? getStoredPasskey(stash.id, b.buyer) : null;
          const hasHandoverHash = Boolean(b.handover_hash);
          const canScanQr = isBarcodeScannerSupported();

          let ctrl = '';
          let handoverFormHtml = '';
          if (b.delivery_released) {
            ctrl = `<span class="hc-tag is-live">paid ✓</span>`;
          } else if (b.delivered_attested) {
            ctrl = `<button type="button" class="hc-btn hc-btn-primary" data-release-delivery-buyer="${escapeHtml(b.buyer)}" ${busy ? 'disabled' : ''}>Release $${formatTusdc(fee)}</button>`;
          } else if (b.refunded) {
            ctrl = `<span class="hc-tag is-danger">refunded</span>`;
          } else if (windowOpen && hasHandoverHash) {
            const buyerRoleId = findSandboxRoleIdForAddress(b.buyer);
            ctrl = buyerRoleId
              ? renderRoleActionBtn(buyerRoleId, 'Read Code →', { busy, roleLabel: name })
              : `<span class="hc-tag is-amber">scan / PIN</span>`;
            handoverFormHtml = `
              <form class="hc-handover-form" data-claim-handover-form data-claim-handover-buyer="${escapeHtml(b.buyer)}">
                <input
                  type="text"
                  class="hc-handover-input mono"
                  name="handover_code"
                  placeholder="Buyer PIN (e.g. K7M9-P4X2)"
                  autocomplete="off"
                  spellcheck="false"
                  ${busy ? 'disabled' : ''}
                />
                ${
                  canScanQr
                    ? `<button type="button" class="hc-btn" data-scan-handover-buyer="${escapeHtml(b.buyer)}" ${busy ? 'disabled' : ''}>Scan QR</button>`
                    : ''
                }
                <button type="submit" class="hc-btn hc-btn-primary" ${busy ? 'disabled' : ''}>
                  Verify &amp; Claim
                </button>
              </form>
            `;
          } else if (windowOpen && hasPasskey && storedPasskey && webAuthnOk) {
            ctrl = `<button type="button" class="hc-btn hc-btn-live" data-attest-passkey-buyer="${escapeHtml(b.buyer)}" ${busy ? 'disabled' : ''}>Verify Passkey</button>`;
          } else if (windowOpen) {
            ctrl = `<span class="hc-tag">awaiting buyer</span>`;
          } else {
            ctrl = `<span class="hc-tag">closed</span>`;
          }

          return `
            <div class="hc-subrow-wrap ${b.delivery_released ? 'is-done' : ''}">
              <div class="hc-subrow ${b.delivery_released ? 'is-done' : ''}">
                <div class="hc-subrow-info">
                  <span>${escapeHtml(name)}${hasHandoverHash ? ' · QR' : ''}${hasPasskey ? ' · 🔑' : ''}</span>
                  <div class="hc-subrow-meta">Your payout $${formatTusdc(riderShare)}</div>
                </div>
                <div>${ctrl}</div>
              </div>
              ${handoverFormHtml}
            </div>
          `;
        })
        .join('');

      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Step 2 · Drop-offs</span>
            <span class="hc-tag ${deliveredCount === stash.buyers.length ? 'is-live' : ''}">${deliveredCount}/${stash.buyers.length} settled</span>
          </div>
          <p class="hc-body">Freight auto-releases to your wallet as soon as each buyer confirms receipt.</p>
          <div class="hc-sublist">${legRows}</div>
        </div>
      `);
    }
  }

  if (stash.status === 'Completed') {
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Completed</span>
          <span class="hc-tag is-live">settled ✓</span>
        </div>
        <p class="hc-body">All pickups and drop-offs settled on Soroban.</p>
      </div>
    `);
  }

  return items;
}

function renderBuyerStream(ctx) {
  const {
    stash,
    activeSigner,
    busy,
    nowSec,
    routeName,
    supplierName,
    riderName,
    outerMult,
    isFull,
    pastPoolingDeadline,
    poolPct,
    myBuyer,
    myEphemeral,
    showFulfillment,
    windowOpen,
    inGrace,
    refundsOpen,
    webAuthnOk,
  } = ctx;

  const items = [];
  items.push(`<div class="hc-divider">Stash #${stash.id} · ${escapeHtml(routeName)} · Your order</div>`);

  items.push(`
    <div class="hc-item">
      <div class="hc-meta">
        <div class="hc-meta-left">
          <span class="hc-sender">${escapeHtml(routeName)}</span>
          <span class="hc-tag">${escapeHtml(friendlyScopeLabel(stash.scope))}</span>
        </div>
        <span class="hc-tag">${stash.buyers.length}/${stash.max_buyers} joined</span>
      </div>
      <div class="hc-sub">
        <span>Supplier: ${escapeHtml(supplierName)}</span>
        ${
          stash.status === 'Pooling'
            ? `<span data-countdown-target="${stash.pooling_deadline}" data-countdown-future="Closes" data-countdown-past="Closed">${formatVerbCountdown(stash.pooling_deadline, nowSec, 'Closes', 'Closed')}</span>`
            : `<span>${escapeHtml(friendlyStatus(stash.status))}</span>`
        }
      </div>
      ${
        stash.status === 'Pooling'
          ? `
            <div class="hc-progress-track">
              <div class="hc-progress-fill" style="width:${poolPct}%"></div>
            </div>
          `
          : ''
      }
    </div>
  `);

  if (!myBuyer) {
    if (myEphemeral && myEphemeral.status === 'active') {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Unjoined Ephemeral Wallet</span>
            <span class="hc-tag is-amber">${escapeHtml(shortAddr(myEphemeral.publicKey))}</span>
          </div>
          <p class="hc-body">An active ephemeral wallet was funded for this Stash before joining completed. Join now to reuse it, or sweep &amp; merge funds back.</p>
          <div class="hc-actions">
            <button type="button" class="hc-btn" data-sweep-ephemeral-stash="${stash.id}" data-sweep-ephemeral-addr="${escapeHtml(myEphemeral.publicKey)}" ${busy ? 'disabled' : ''}>
              Sweep &amp; Merge Back
            </button>
          </div>
        </div>
      `);
    }
    if (stash.status === 'Pooling' && !isFull && !pastPoolingDeadline) {
      const cls = classifyGeoPoint(stash.to_zone, state.geo.lat_e6, state.geo.lon_e6);
      const quoteLine = state.geo.quoteLoading
        ? 'Calculating your live freight deposit…'
        : state.geo.quoteError || cls.ring === 'Outside'
          ? 'Your pin is outside the delivery rings. Tap inside the green or amber ring on the map.'
          : state.geo.quoteStroops !== null
            ? `Your estimated freight deposit is <strong>$${formatTusdc(state.geo.quoteStroops)}</strong> (${cls.ring === 'Core' ? 'Core 1.0×' : `Outer ${outerMult}×`}). As more neighbors join, your final share drops and you claim the difference back.`
            : 'Tap the map to pick your drop-off spot and see your deposit.';

      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Join this corridor</span>
            <span class="hc-tag ${cls.ring === 'Core' ? 'is-live' : cls.ring === 'Outer' ? 'is-amber' : 'is-danger'}">
              ${cls.ring === 'Outside' ? 'Outside' : cls.ring}
            </span>
          </div>
          <p class="hc-body">${quoteLine}</p>
        </div>
      `);
    } else {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Not in this Stash</span>
            <span class="hc-tag">${escapeHtml(friendlyStatus(stash.status))}</span>
          </div>
          <p class="hc-body">You didn&apos;t join this run. Switch to a participating Buyer, Rider, Supplier, or Distributor in the top-right menu, or pick another Stash.</p>
        </div>
      `);
    }
    return items;
  }

  // Active buyer HAS joined this stash
  const info = classifyGeoPoint(stash.to_zone, myBuyer.lat_e6, myBuyer.lon_e6);
  const myName = cleanLabel(activeSigner?.label || getKnownLabel(myBuyer.buyer), 'You');
  const totalPaid = myBuyer.goods_amount + myBuyer.delivery_deposit;
  const { canSweep: legIsTerminal } = getEphemeralSweepEligibility(stash, myBuyer.buyer);

  let ephSubHtml = '';
  let ephActionHtml = '';
  if (myEphemeral && myEphemeral.publicKey === myBuyer.buyer) {
    const isMpesa = myEphemeral.fundingSource === 'mpesa';
    if (myEphemeral.status === 'swept') {
      const mergeLink = myEphemeral.mergeTx
        ? `<a href="${txExplorerUrl(myEphemeral.mergeTx)}" target="_blank" rel="noreferrer" class="hc-link">Merge tx ↗</a>`
        : '';
      const mpesaClosedText = isMpesa
        ? `M-Pesa ${escapeHtml(myEphemeral.mpesaMaskedPhone || '')} → Ephemeral ${escapeHtml(shortAddr(myEphemeral.publicKey))} · closed (0 XLM)${myEphemeral.mpesaPayoutReceipt ? ` · B2C ${escapeHtml(myEphemeral.mpesaPayoutReceipt)}` : ''}`
        : `Ephemeral ${escapeHtml(shortAddr(myEphemeral.publicKey))} · swept &amp; merged ✓`;
      ephSubHtml = `
        <div class="hc-sub">
          <span>${mpesaClosedText}</span>
          ${mergeLink}
        </div>
      `;
    } else {
      const createLink = myEphemeral.createTx
        ? `<a href="${txExplorerUrl(myEphemeral.createTx)}" target="_blank" rel="noreferrer" class="hc-link">Wallet tx ↗</a>`
        : '';
      const mpesaActiveText = isMpesa
        ? `Born from M-Pesa ${escapeHtml(myEphemeral.mpesaMaskedPhone || '')} (${escapeHtml(myEphemeral.mpesaReceipt || 'STK')}) → Ephemeral ${escapeHtml(shortAddr(myEphemeral.publicKey))} · active`
        : `Ephemeral ${escapeHtml(shortAddr(myEphemeral.publicKey))} · active (auto-signs)`;
      ephSubHtml = `
        <div class="hc-sub">
          <span>${mpesaActiveText}</span>
          ${createLink}
        </div>
      `;
      if (legIsTerminal) {
        ephActionHtml = `
          <div class="hc-actions">
            <button type="button" class="hc-btn" data-sweep-ephemeral-stash="${stash.id}" data-sweep-ephemeral-addr="${escapeHtml(myEphemeral.publicKey)}" ${busy ? 'disabled' : ''}>
              ${isMpesa ? 'Close Wallet &amp; Payout to M-Pesa' : 'Sweep &amp; Merge Ephemeral Wallet'}
            </button>
          </div>
        `;
      }
    }
  }

  // 1. Your escrowed payment
  items.push(`
    <div class="hc-item">
      <div class="hc-meta">
        <div class="hc-meta-left">
          <span class="hc-sender is-me">You (${escapeHtml(myName)})</span>
          <span class="hc-tag ${myBuyer.in_outer_ring ? 'is-amber' : 'is-live'}">
            ${myBuyer.in_outer_ring ? `Outer ${outerMult}×` : 'Core 1.0×'}
          </span>
        </div>
        <span class="hc-tag">${(info.distanceM / 1000).toFixed(1)} km</span>
      </div>
      <p class="hc-body">
        Escrowed <strong>$${formatTusdc(totalPaid)}</strong> total (<strong>$${formatTusdc(myBuyer.goods_amount)}</strong> goods + <strong>$${formatTusdc(myBuyer.delivery_deposit)}</strong> freight deposit).
      </p>
      ${ephSubHtml}
      ${
        myBuyer.passkey_pk
          ? `<div class="hc-sub"><span>WebAuthn P-256 passkey registered</span></div>`
          : ''
      }
      ${ephActionHtml}
    </div>
  `);

  if (stash.status === 'Pooling') {
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Next step</span>
          <span class="hc-tag">${isFull || pastPoolingDeadline ? 'ready to lock' : 'pooling'}</span>
        </div>
        <p class="hc-body">${
          isFull || pastPoolingDeadline
            ? 'The join window is complete. Lock the Stash to calculate your final freight share.'
            : `Waiting for neighbors (${stash.buyers.length}/${stash.max_buyers} joined). Once locked, any extra freight deposit is refundable right away.`
        }</p>
        ${
          isFull || pastPoolingDeadline
            ? `
              <div class="hc-actions">
                <button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash" ${busy ? 'disabled' : ''}>
                  Lock Stash
                </button>
              </div>
            `
            : ''
        }
      </div>
    `);
  }

  if (showFulfillment) {
    const mySavings =
      myBuyer.delivery_deposit > myBuyer.actual_delivery_fee
        ? myBuyer.delivery_deposit - myBuyer.actual_delivery_fee
        : 0n;
    const unclaimedMySavings = getUnclaimedSavings(stash, myBuyer);

    if (mySavings > 0n) {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Your freight savings</span>
            <span class="hc-tag is-live">${myBuyer.savings_claimed ? 'claimed ✓' : `save $${formatTusdc(mySavings)}`}</span>
          </div>
          <p class="hc-body">
            Your freight dropped from <strong>$${formatTusdc(myBuyer.delivery_deposit)}</strong> to <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong>.
          </p>
          ${
            unclaimedMySavings > 0n
              ? `
                <div class="hc-actions">
                  <button type="button" class="hc-btn hc-btn-live" data-claim-savings-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
                    Claim $${formatTusdc(unclaimedMySavings)} Savings
                  </button>
                </div>
              `
              : ''
          }
        </div>
      `);
    }

    const hasPasskey = Boolean(myBuyer.passkey_pk);
    const storedPasskey = hasPasskey ? getStoredPasskey(stash.id, myBuyer.buyer) : null;
    let stepTag = '';
    let stepBody = '';
    let stepActions = '';

    if (myBuyer.delivery_released) {
      stepTag = `<span class="hc-tag is-live">settled ✓</span>`;
      stepBody = `Delivery confirmed — <strong>$${formatTusdc(myBuyer.goods_amount)}</strong> released to <strong>${escapeHtml(supplierName)}</strong> and <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong> freight released to Rider &amp; Hub. You&apos;re all set.`;
    } else if (myBuyer.refunded) {
      stepTag = `<span class="hc-tag is-danger">refunded ✓</span>`;
      stepBody = `Your eligible escrow funds have been refunded.`;
    } else if (!stash.origin_handover_attested) {
      stepTag = `<span class="hc-tag is-amber">awaiting pickup</span>`;
      stepBody = `Waiting for <strong>${escapeHtml(riderName)}</strong> to pick up your order from <strong>${escapeHtml(supplierName)}</strong>. Delivery confirmation unlocks once pickup is confirmed.`;
    } else if (!myBuyer.delivered_attested) {
      stepTag = windowOpen
        ? `<span class="hc-tag is-live">in transit</span>`
        : `<span class="hc-tag">window closed</span>`;
      stepBody = windowOpen
        ? `<strong>${escapeHtml(riderName)}</strong> picked up your order from <strong>${escapeHtml(supplierName)}</strong>. Confirm below once it arrives — this automatically releases <strong>$${formatTusdc(myBuyer.goods_amount)}</strong> to ${escapeHtml(supplierName)} and <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong> freight to Rider &amp; Hub.`
        : `The delivery confirmation window has closed.`;
      if (windowOpen) {
        const storedHandover = myBuyer.handover_hash
          ? getStoredHandoverSecret(stash.id, myBuyer.buyer)
          : null;
        let handoverCardHtml = '';
        if (storedHandover?.secret) {
          let qrSvg = '';
          try {
            qrSvg = renderQrSvg(buildHandoverQrPayload(stash.id, storedHandover.secret), 132);
          } catch {
            qrSvg = '';
          }
          handoverCardHtml = `
            <div class="hc-handover-card">
              ${qrSvg ? `<div class="hc-handover-qr">${qrSvg}</div>` : ''}
              <div class="hc-handover-meta">
                <span class="hc-handover-label">Doorstep Handover Code</span>
                <div class="hc-handover-pin-row">
                  <code class="hc-handover-pin mono">${escapeHtml(storedHandover.secret)}</code>
                  <button type="button" class="wallet-mini-btn" data-copy-handover-code="${escapeHtml(storedHandover.secret)}">Copy</button>
                </div>
                <p class="hc-handover-hint">
                  Show this QR or read the code to <strong>${escapeHtml(riderName)}</strong> only after inspecting your order. Scanning it verifies receipt on-chain and releases escrow atomically.
                </p>
              </div>
            </div>
          `;
        }
        const pBtn =
          hasPasskey && storedPasskey && webAuthnOk
            ? `<button type="button" class="hc-btn hc-btn-live" data-attest-passkey-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>Confirm with Passkey</button>`
            : '';
        stepActions = `
          ${handoverCardHtml}
          <div class="hc-actions">
            <button type="button" class="hc-btn hc-btn-primary" data-attest-wallet-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
              Confirm Delivery
            </button>
            ${pBtn}
          </div>
        `;
      }
    } else {
      stepTag = `<span class="hc-tag is-amber">next step · release</span>`;
      stepBody = `You confirmed doorstep receipt. Release your <strong>$${formatTusdc(myBuyer.actual_delivery_fee)}</strong> final freight fee to finish.`;
      stepActions = `
        <div class="hc-actions">
          <button type="button" class="hc-btn hc-btn-primary" data-release-delivery-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
            Release $${formatTusdc(myBuyer.actual_delivery_fee)} Freight
          </button>
        </div>
      `;
    }

    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Delivery &amp; Release</span>
          ${stepTag}
        </div>
        <p class="hc-body">${stepBody}</p>
        ${stepActions}
      </div>
    `);
  }

  if (inGrace && !myBuyer.delivered_attested) {
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">Grace Window</span>
          <span class="hc-tag is-amber" data-countdown-target="${stash.grace_deadline}" data-countdown-future="Ends" data-countdown-past="Ended">${formatVerbCountdown(stash.grace_deadline, nowSec, 'Ends', 'Ended')}</span>
        </div>
        <p class="hc-body">Late deliveries can still be confirmed until the grace cutoff. Your refund unlocks automatically afterward.</p>
      </div>
    `);
  } else if (refundsOpen) {
    const bd = computeRefundBreakdown(stash, myBuyer, nowSec);
    if (!bd.alreadyRefunded && bd.total > 0n) {
      items.push(`
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-system">Refund Available</span>
            <span class="hc-tag is-danger">$${formatTusdc(bd.total)}</span>
          </div>
          <p class="hc-body">Claim your unconfirmed goods and freight deposit back from escrow.</p>
          <div class="hc-actions">
            <button type="button" class="hc-btn hc-btn-danger" data-claim-refund-buyer="${escapeHtml(myBuyer.buyer)}" ${busy ? 'disabled' : ''}>
              Claim $${formatTusdc(bd.total)} Refund
            </button>
          </div>
        </div>
      `);
    }
  }

  return items;
}

function renderTxReceipts(activeSigner, showAll) {
  const visibleLogs = showAll
    ? state.txLog.slice(0, 4)
    : state.txLog
        .filter((tx) => !activeSigner || tx.actor === activeSigner.label)
        .slice(0, 3);
  if (visibleLogs.length === 0) return [];

  const items = [`<div class="hc-divider">Recent on-chain receipts</div>`];
  visibleLogs.forEach((tx) => {
    items.push(`
      <div class="hc-item">
        <div class="hc-meta">
          <span class="hc-sender is-system">${escapeHtml(tx.time)} · ${escapeHtml(cleanLabel(tx.actor, 'Tx'))}</span>
          ${
            tx.hash
              ? `<a href="${txExplorerUrl(tx.hash)}" target="_blank" rel="noreferrer" class="hc-link">Explorer ↗</a>`
              : `<span class="hc-tag is-danger">failed</span>`
          }
        </div>
        <p class="hc-body">${escapeHtml(tx.action)}</p>
      </div>
    `);
  });
  return items;
}

function renderComposer(stash, activeSigner) {
  const busy = Boolean(state.busyLabel);

  if (!activeSigner) {
    const nowSec = Math.floor(Date.now() / 1000);
    const isFull = stash.buyers.length >= stash.max_buyers;
    const pastDeadline = nowSec > stash.pooling_deadline;
    const mpesaCtx = findMpesaBuyerContextForStash(stash);

    if (stash.status === 'Pooling' && !isFull && !pastDeadline && !mpesaCtx.leg) {
      const cls = classifyGeoPoint(stash.to_zone, state.geo.lat_e6, state.geo.lon_e6);
      let goodsStroops = null;
      try {
        goodsStroops = parseTusdc(state.joinForm.goodsAmountTusdc);
      } catch {
        goodsStroops = null;
      }
      const totalPull =
        goodsStroops !== null && state.geo.quoteStroops !== null
          ? goodsStroops + state.geo.quoteStroops
          : null;
      const canMpesaJoin =
        !busy &&
        cls.ring !== 'Outside' &&
        goodsStroops !== null &&
        goodsStroops > 0n &&
        state.geo.quoteStroops !== null;

      return `
        <div class="hc-composer">
          <div class="hc-compose-row">
            <label class="hc-input-wrap" title="Goods order amount in TUSDC">
              <span>$</span>
              <input
                id="join-goods-amount"
                name="goodsAmountTusdc"
                type="number"
                step="0.01"
                min="0.01"
                value="${escapeHtml(state.joinForm.goodsAmountTusdc)}"
                ${busy ? 'disabled' : ''}
                required
              />
            </label>

            <div style="flex:1;"></div>

            <button type="button" id="btn-open-mpesa-modal-nowallet" class="hc-btn hc-btn-mpesa" ${canMpesaJoin ? '' : 'disabled'}>
              ${
                busy
                  ? escapeHtml(state.busyLabel)
                  : totalPull !== null
                    ? `Pay M-Pesa · ${formatKes(tusdcStroopsToKes(totalPull))}`
                    : 'Pay with M-Pesa'
              }
            </button>

            <button type="button" class="hc-btn" id="btn-setup-sandbox-composer" ${busy ? 'disabled' : ''}>
              Demo Roles
            </button>
          </div>
          <div class="hc-compose-hint">
            <span>No wallet needed · M-Pesa spawns a disposable CAP-33 Stellar account</span>
            <span>${state.geo.quoteStroops !== null ? `+$${formatTusdc(state.geo.quoteStroops)} freight` : ''}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="hc-composer">
        <div class="hc-compose-row" style="justify-content:space-between;">
          <span style="font-size:12px;color:var(--fp-muted);">${
            mpesaCtx.leg
              ? `Joined via M-Pesa (${escapeHtml(mpesaCtx.ephemeral?.mpesaMaskedPhone || 'ephemeral')})`
              : 'Ready to transact on Testnet'
          }</span>
          <button type="button" class="hc-btn hc-btn-primary" id="btn-setup-sandbox-composer" ${busy ? 'disabled' : ''}>
            ${busy ? escapeHtml(state.busyLabel) : 'Setup Demo Accounts'}
          </button>
        </div>
      </div>
    `;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const activePk = activeSigner.publicKey;
  const activeName = cleanLabel(activeSigner.label, 'You');
  const activeSandboxRole = state.walletMode === 'sandbox' ? state.sandbox?.activeRole : null;
  const isSandboxRiderRole = activeSandboxRole === 'rider';
  const isSandboxOversightRole = activeSandboxRole === 'supplier' || activeSandboxRole === 'distributor';
  const isAssignedRider = activePk === stash.rider;
  const isAssignedOversight = activePk === stash.supplier || activePk === stash.distributor;
  const isOperatorOrRider =
    isAssignedOversight || isAssignedRider || isSandboxRiderRole || isSandboxOversightRole;

  // If acting as Demo Rider/Supplier/Distributor on a Stash created by different keys (e.g. CLI seed)
  if (
    (isSandboxRiderRole && !isAssignedRider) ||
    (isSandboxOversightRole && !isAssignedOversight)
  ) {
    return `
      <div class="hc-composer">
        <div class="hc-compose-row" style="justify-content:space-between;gap:8px;">
          <span style="font-size:12px;color:var(--fp-muted);">
            Stash #${stash.id} uses a different ${isSandboxRiderRole ? 'Rider' : 'Supplier/Hub'} keypair — create a new Stash for your demo accounts
          </span>
          <button type="button" class="hc-btn hc-btn-primary" id="btn-open-create-composer" ${busy ? 'disabled' : ''}>
            + New Stash
          </button>
        </div>
      </div>
    `;
  }

  if (stash.status === 'Pooling') {
    const alreadyJoined = Boolean(findBuyerLegForParent(stash, activePk));
    const isFull = stash.buyers.length >= stash.max_buyers;
    const pastDeadline = nowSec > stash.pooling_deadline;

    if (!isOperatorOrRider && !alreadyJoined && !isFull && !pastDeadline) {
      const cls = classifyGeoPoint(stash.to_zone, state.geo.lat_e6, state.geo.lon_e6);
      let goodsStroops = null;
      try {
        goodsStroops = parseTusdc(state.joinForm.goodsAmountTusdc);
      } catch {
        goodsStroops = null;
      }
      const totalPull =
        goodsStroops !== null && state.geo.quoteStroops !== null
          ? goodsStroops + state.geo.quoteStroops
          : null;
      const canJoin =
        !busy &&
        cls.ring !== 'Outside' &&
        goodsStroops !== null &&
        goodsStroops > 0n &&
        state.geo.quoteStroops !== null;

      return `
        <form id="join-stash-form" class="hc-composer">
          <div class="hc-compose-row">
            <label class="hc-input-wrap" title="Goods order amount in TUSDC">
              <span>$</span>
              <input
                id="join-goods-amount"
                name="goodsAmountTusdc"
                type="number"
                step="0.01"
                min="0.01"
                value="${escapeHtml(state.joinForm.goodsAmountTusdc)}"
                ${busy ? 'disabled' : ''}
                required
              />
            </label>

            <label class="hc-passkey-check" title="Use a disposable per-stash Stellar wallet that auto-signs and merges back when settled">
              <input id="join-use-ephemeral" type="checkbox" ${state.joinForm.useEphemeralWallet ? 'checked' : ''} ${busy ? 'disabled' : ''} />
              <span>Ephemeral</span>
            </label>

            ${
              isWebAuthnSupported()
                ? `
                  <label class="hc-passkey-check" title="Register Touch ID / Passkey for doorstep receipt">
                    <input id="join-register-passkey" type="checkbox" ${state.joinForm.registerPasskey ? 'checked' : ''} ${busy ? 'disabled' : ''} />
                    <span>Passkey</span>
                  </label>
                `
                : ''
            }

            <div style="flex:1;"></div>

            <button type="button" id="btn-open-mpesa-modal" class="hc-btn hc-btn-mpesa" title="Pay with M-Pesa on-ramp — spawns a wallet-less CAP-33 ephemeral account" ${canJoin ? '' : 'disabled'}>
              ${
                busy
                  ? escapeHtml(state.busyLabel)
                  : totalPull !== null
                    ? `Pay M-Pesa · ${formatKes(tusdcStroopsToKes(totalPull))}`
                    : 'Pay with M-Pesa'
              }
            </button>

            <button type="submit" id="btn-join-stash" class="hc-btn" title="Join using connected TUSDC wallet balance" ${canJoin ? '' : 'disabled'}>
              ${
                totalPull !== null
                  ? `Wallet · $${formatTusdc(totalPull)}`
                  : 'Wallet'
              }
            </button>
          </div>
          <div class="hc-compose-hint">
            <span>M-Pesa on-ramp spawns a disposable CAP-33 Stellar account · ${cls.ring === 'Outside' ? 'Move pin inside rings on map' : 'Tap map to move pin'}</span>
            <span>${state.geo.quoteStroops !== null ? `+$${formatTusdc(state.geo.quoteStroops)} freight` : ''}</span>
          </div>
        </form>
      `;
    }

    const nextBuyerRole = state.sandbox
      ? ['buyer1', 'buyer2', 'buyer3'].find(
          (rid) =>
            state.sandbox.actors[rid] &&
            !findBuyerLegForParent(stash, state.sandbox.actors[rid].publicKey)
        )
      : null;

    return `
      <div class="hc-composer">
        <div class="hc-compose-row" style="justify-content:space-between;">
          <span style="font-size:12px;color:var(--fp-muted);">
            ${
              isFull
                ? 'Step 2 · Group is full — lock to finalize freight split'
                : pastDeadline
                  ? 'Step 2 · Join window closed — lock Stash'
                  : isOperatorOrRider
                    ? `Step 1 · Pool buyers (${stash.buyers.length}/${stash.max_buyers} joined)`
                    : `✓ ${escapeHtml(activeName)} joined (${stash.buyers.length}/${stash.max_buyers})`
            }
          </span>
          <div style="display:flex;gap:6px;">
            ${
              nextBuyerRole && !isFull && !pastDeadline
                ? renderRoleActionBtn(
                    nextBuyerRole,
                    `Next: ${state.sandbox.actors[nextBuyerRole].label} →`,
                    {
                      primary: true,
                      busy,
                      roleLabel: state.sandbox.actors[nextBuyerRole].label,
                      showSwitchSeat: true,
                    }
                  )
                : ''
            }
            ${
              isFull || pastDeadline
                ? `<button type="button" class="hc-btn hc-btn-primary" id="btn-lock-stash-composer" ${busy ? 'disabled' : ''}>Lock Stash →</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  // ---- Guided Tutorial Bar for Locked / Completed / Refundable Stashes ----
  const riderRoleId = findSandboxRoleIdForAddress(stash.rider);
  const isRiderActive = activePk === stash.rider;
  const windowOpen = stash.status === 'Locked' && nowSec <= stash.grace_deadline;
  const settledCount = stash.buyers.filter((b) => b.delivery_released).length;
  const totalBuyers = stash.buyers.length;

  // Step 3: Locked & awaiting Rider pickup
  if (stash.status === 'Locked' && !stash.origin_handover_attested && windowOpen) {
    if (isRiderActive) {
      return `
        <div class="hc-composer">
          <div class="hc-compose-row" style="justify-content:space-between;">
            <span style="font-size:12px;color:var(--fp-muted);">
              Step 3 · Collect all ${totalBuyers} package${totalBuyers === 1 ? '' : 's'} from Supplier
            </span>
            <button type="button" class="hc-btn hc-btn-primary" id="btn-attest-origin-composer" ${busy ? 'disabled' : ''}>
              ${busy ? escapeHtml(state.busyLabel) : 'Confirm Pickup →'}
            </button>
          </div>
        </div>
      `;
    }
    if (riderRoleId) {
      return `
        <div class="hc-composer">
          <div class="hc-compose-row" style="justify-content:space-between;">
            <span style="font-size:12px;color:var(--fp-muted);">
              Step 3 · Stash locked! Send Rider to collect packages
            </span>
            ${renderRoleActionBtn(riderRoleId, 'Next: Rider →', {
              primary: true,
              busy,
              roleLabel: 'Rider',
              showSwitchSeat: true,
            })}
          </div>
        </div>
      `;
    }
  }

  // Step 4: Pickup confirmed — guide bilateral Buyer PIN read -> Rider paste loop
  if (
    (stash.status === 'Locked' && stash.origin_handover_attested && windowOpen) ||
    stash.status === 'Completed' ||
    stash.status === 'PartiallySettled'
  ) {
    // Active buyer view: if their delivery isn't settled yet, prioritize showing/copying their handover code & returning to Rider
    const myLeg = findBuyerLegForParent(stash, activePk);
    if (myLeg) {
      if (windowOpen && !myLeg.delivery_released && !myLeg.refunded) {
        if (!myLeg.delivered_attested) {
          const storedHandover = myLeg.handover_hash
            ? getStoredHandoverSecret(stash.id, myLeg.buyer)
            : null;
          if (storedHandover?.secret && riderRoleId) {
            return `
              <div class="hc-composer">
                <div class="hc-compose-row" style="justify-content:space-between;gap:8px;">
                  <span style="font-size:12px;color:var(--fp-muted);">
                    Step 4 · Code <strong class="mono" style="color:var(--fp-ink);">${escapeHtml(storedHandover.secret)}</strong> — copy &amp; paste on Rider (${settledCount}/${totalBuyers} done)
                  </span>
                  <div style="display:flex;gap:6px;flex-shrink:0;">
                    <button type="button" class="hc-btn" data-copy-handover-code="${escapeHtml(storedHandover.secret)}" ${busy ? 'disabled' : ''}>
                      Copy Code
                    </button>
                    ${renderRoleActionBtn(riderRoleId, 'Back to Rider →', {
                      primary: true,
                      busy,
                      roleLabel: 'Rider',
                      showSwitchSeat: true,
                    })}
                  </div>
                </div>
              </div>
            `;
          }
          return `
            <div class="hc-composer">
              <div class="hc-compose-row" style="justify-content:space-between;">
                <span style="font-size:12px;color:var(--fp-muted);">
                  Step 4 · ${escapeHtml(activeName)} confirm doorstep receipt (${settledCount}/${totalBuyers} done)
                </span>
                <button type="button" class="hc-btn hc-btn-primary" data-attest-wallet-buyer="${escapeHtml(myLeg.buyer)}" ${busy ? 'disabled' : ''}>
                  ${busy ? escapeHtml(state.busyLabel) : 'Confirm Delivery →'}
                </button>
              </div>
            </div>
          `;
        }
        return `
          <div class="hc-composer">
            <div class="hc-compose-row" style="justify-content:space-between;">
              <span style="font-size:12px;color:var(--fp-muted);">
                Step 4 · Release final freight for ${escapeHtml(activeName)}
              </span>
              <button type="button" class="hc-btn hc-btn-primary" data-release-delivery-buyer="${escapeHtml(myLeg.buyer)}" ${busy ? 'disabled' : ''}>
                Release $${formatTusdc(myLeg.actual_delivery_fee)} →
              </button>
            </div>
          </div>
        `;
      }

      const mySavings = getUnclaimedSavings(stash, myLeg);
      if (mySavings > 0n) {
        return `
          <div class="hc-composer">
            <div class="hc-compose-row" style="justify-content:space-between;">
              <span style="font-size:12px;color:var(--fp-muted);">
                ${escapeHtml(activeName)} · $${formatTusdc(mySavings)} freight savings ready
              </span>
              <button type="button" class="hc-btn hc-btn-live" data-claim-savings-buyer="${escapeHtml(myLeg.buyer)}" ${busy ? 'disabled' : ''}>
                ${busy ? escapeHtml(state.busyLabel) : `Claim $${formatTusdc(mySavings)} Savings →`}
              </button>
            </div>
          </div>
        `;
      }
    }

    // Rider or already-settled actor: guide to the next unsettled buyer to read their handover code
    const nextUnsettled = windowOpen
      ? stash.buyers.find((b) => !b.delivery_released && !b.refunded)
      : null;
    const nextSavingsLeg = stash.buyers.find((b) => getUnclaimedSavings(stash, b) > 0n);
    const nextLeg = nextUnsettled || nextSavingsLeg;

    if (nextLeg) {
      const nextRoleId = findSandboxRoleIdForAddress(nextLeg.buyer);
      const nextName = cleanLabel(getKnownLabel(nextLeg.buyer), 'Buyer');
      const isSavingsOnly = !nextUnsettled && Boolean(nextSavingsLeg);
      if (nextRoleId) {
        const promptText = isSavingsOnly
          ? `${escapeHtml(nextName)} still has unclaimed freight savings`
          : isRiderActive
            ? `Step 4 · Get ${escapeHtml(nextName)}&apos;s code, then paste above (${settledCount}/${totalBuyers} done)`
            : `Step 4 · Read ${escapeHtml(nextName)}&apos;s handover code for Rider (${settledCount}/${totalBuyers} done)`;
        const btnLabel = isSavingsOnly
          ? `Next: ${nextName} →`
          : `Get ${nextName}'s Code →`;
        return `
          <div class="hc-composer">
            <div class="hc-compose-row" style="justify-content:space-between;">
              <span style="font-size:12px;color:var(--fp-muted);">
                ${promptText}
              </span>
              ${renderRoleActionBtn(nextRoleId, btnLabel, {
                primary: true,
                busy,
                roleLabel: nextName,
                showSwitchSeat: true,
              })}
            </div>
          </div>
        `;
      }
      // Wallet-less M-Pesa ephemeral buyer — can trigger directly since it auto-signs!
      const mpesaCtx = findMpesaBuyerContextForStash(stash);
      if (mpesaCtx.leg && mpesaCtx.leg.buyer === nextLeg.buyer) {
        const mpesaSavings = getUnclaimedSavings(stash, nextLeg);
        if (mpesaSavings > 0n) {
          return `
            <div class="hc-composer">
              <div class="hc-compose-row" style="justify-content:space-between;">
                <span style="font-size:12px;color:var(--fp-muted);">
                  ${escapeHtml(nextName)} · $${formatTusdc(mpesaSavings)} savings ready
                </span>
                <button type="button" class="hc-btn hc-btn-live" data-claim-savings-buyer="${escapeHtml(nextLeg.buyer)}" ${busy ? 'disabled' : ''}>
                  Claim M-Pesa Savings →
                </button>
              </div>
            </div>
          `;
        }
        if (windowOpen && !nextLeg.delivered_attested) {
          return `
            <div class="hc-composer">
              <div class="hc-compose-row" style="justify-content:space-between;">
                <span style="font-size:12px;color:var(--fp-muted);">
                  Step 4 · ${escapeHtml(nextName)} confirm delivery (${settledCount}/${totalBuyers} done)
                </span>
                <button type="button" class="hc-btn hc-btn-mpesa" data-attest-wallet-buyer="${escapeHtml(nextLeg.buyer)}" ${busy ? 'disabled' : ''}>
                  Confirm M-Pesa Delivery →
                </button>
              </div>
            </div>
          `;
        }
      }
    }

    if (stash.status === 'Completed') {
      return `
        <div class="hc-composer">
          <div class="hc-compose-row" style="justify-content:space-between;">
            <span style="font-size:12px;color:var(--fp-live);font-weight:500;">
              ✓ Stash #${stash.id} complete — all ${totalBuyers}/${totalBuyers} deliveries settled
            </span>
            <button type="button" class="hc-btn hc-btn-primary" id="btn-open-create-composer" ${busy ? 'disabled' : ''}>
              + New Stash
            </button>
          </div>
        </div>
      `;
    }
  }

  return `
    <div class="hc-composer">
      <div class="hc-compose-row" style="justify-content:space-between;">
        <span class="mono" style="font-size:11px;color:var(--fp-muted);">
          Acting as ${escapeHtml(activeName)}
        </span>
        <button type="button" class="hc-btn" id="btn-refresh-stash" ${busy ? 'disabled' : ''}>
          Refresh on-chain
        </button>
      </div>
    </div>
  `;
}

export function renderChatTab(activeSigner) {
  const stash = state.stash;
  const busy = Boolean(state.busyLabel);

  if (state.loadingStash && !stash) {
    return `
      <div class="hc-pane">
        <div class="hc-stream">
          <div class="hc-item">
            <div class="hc-body" style="color:var(--fp-muted);">Loading Stash from Soroban Testnet…</div>
          </div>
        </div>
      </div>
    `;
  }

  if (!stash) {
    return `
      <div class="hc-pane">
        <div class="hc-stream">
          <div class="hc-item">
            <div class="hc-body">No on-chain Stashes found yet. Click <strong>+ New</strong> in the header to create one.</div>
          </div>
        </div>
      </div>
    `;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const activePk = activeSigner?.publicKey || null;
  const activeSandboxRole = state.walletMode === 'sandbox' ? state.sandbox?.activeRole : null;
  const isSupplier = Boolean(activePk && activePk === stash.supplier);
  const isDistributor = Boolean(activePk && activePk === stash.distributor);
  const isOversight = isSupplier || isDistributor;
  const isRider = Boolean(activePk && activePk === stash.rider);
  const isUnassignedRider = activeSandboxRole === 'rider' && !isRider;
  const isUnassignedOversight =
    (activeSandboxRole === 'supplier' || activeSandboxRole === 'distributor') && !isOversight;
  const isUnderfunded = stash.total_delivery_deposited < stash.rider_base_fee;

  const mpesaCtx = !activePk && !isOversight && !isRider ? findMpesaBuyerContextForStash(stash) : { leg: null, ephemeral: null };
  const directBuyer = activePk ? findBuyerLegForParent(stash, activePk) : null;
  const directEph = activePk ? getEphemeralForParentInStash(stash.id, activePk) : null;
  const resolvedBuyer = directBuyer || mpesaCtx.leg || null;
  const resolvedEph = directBuyer ? directEph : mpesaCtx.ephemeral || directEph || null;

  const ctx = {
    stash,
    activeSigner,
    busy,
    nowSec,
    routeName: inferRouteName(stash),
    supplierName: cleanLabel(getKnownLabel(stash.supplier), 'Supplier'),
    riderName: cleanLabel(getKnownLabel(stash.rider), 'Rider'),
    outerMult: (stash.to_zone.outer_fee_bps / 10_000).toFixed(1),
    isFull: stash.buyers.length >= stash.max_buyers,
    pastPoolingDeadline: nowSec > stash.pooling_deadline,
    poolPct:
      stash.rider_base_fee > 0n
        ? Math.min(100, Number((stash.total_delivery_deposited * 100n) / stash.rider_base_fee))
        : 100,
    isSupplier,
    myBuyer: resolvedBuyer,
    myEphemeral: resolvedEph,
    showFulfillment: ['Locked', 'Completed', 'PartiallySettled'].includes(stash.status),
    windowOpen: stash.status === 'Locked' && nowSec <= stash.grace_deadline,
    inGrace:
      stash.status === 'Locked' && nowSec > stash.delivery_deadline && nowSec <= stash.grace_deadline,
    refundsOpen:
      stash.status === 'Cancelled' ||
      stash.status === 'PartiallySettled' ||
      (stash.status === 'Locked' && nowSec > stash.grace_deadline) ||
      (stash.status === 'Pooling' && nowSec > stash.pooling_deadline && isUnderfunded),
    webAuthnOk: isWebAuthnSupported(),
    distBps: BigInt(stash.distributor_bps),
  };

  let roleItems;
  if (isUnassignedRider || isUnassignedOversight) {
    const roleTitle = isUnassignedRider
      ? 'Rider'
      : activeSandboxRole === 'supplier'
        ? 'Supplier'
        : 'Distributor';
    const expectedAddr = isUnassignedRider
      ? stash.rider
      : activeSandboxRole === 'supplier'
        ? stash.supplier
        : stash.distributor;
    roleItems = [
      `
        <div class="hc-item">
          <div class="hc-meta">
            <span class="hc-sender is-me">You (${escapeHtml(roleTitle)})</span>
            <span class="hc-tag is-amber">different keypair</span>
          </div>
          <p class="hc-body">
            Stash #${stash.id} is assigned to <strong>${escapeHtml(cleanLabel(getKnownLabel(expectedAddr), shortAddr(expectedAddr)))}</strong>
            (<span class="mono">${escapeHtml(shortAddr(expectedAddr))}</span>), not your current demo ${escapeHtml(roleTitle)} account
            (<span class="mono">${escapeHtml(shortAddr(activePk))}</span>).
          </p>
          <p class="hc-body" style="margin-top:6px;color:var(--fp-muted);">
            On Soroban, only the Stash&apos;s assigned ${escapeHtml(roleTitle)} can sign ${isUnassignedRider ? 'Confirm Pickup & Verify Handover PINs' : 'oversight actions'}. Click <strong>+ New Stash</strong> to create a fresh Stash assigned to your demo accounts.
          </p>
          <div class="hc-actions">
            <button type="button" class="hc-btn hc-btn-primary" id="btn-open-create-list" ${busy ? 'disabled' : ''}>
              + New Stash
            </button>
          </div>
        </div>
      `,
    ];
  } else {
    roleItems = isOversight
      ? renderOversightStream(ctx)
      : isRider
        ? renderRiderStream(ctx)
        : renderBuyerStream(ctx);
  }
  const receiptItems = renderTxReceipts(activeSigner, isOversight || isRider);

  return `
    <div class="hc-pane">
      <div class="hc-stream" id="hc-stream">
        ${[...roleItems, ...receiptItems].join('')}
      </div>
      ${renderComposer(stash, activeSigner)}
    </div>
  `;
}
