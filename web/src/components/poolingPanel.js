import { CONFIG, shortAddr } from '../config.js';
import { formatTusdc, parseTusdc } from '../soroban.js';
import { classifyGeoPoint } from '../presets.js';
import { isWebAuthnSupported } from '../passkey.js';

/**
 * Mirrors `contracts/stash/src/lib.rs::compute_delivery_deposit` for UI curve rendering.
 */
export function computeCurveSlot(riderBaseFee, slotIndex, outerFeeBps) {
  const denom = slotIndex + 3;
  const rawCoreBps = Math.floor((30_000 + denom - 1) / denom);
  const coreBps = Math.max(3_334, rawCoreBps);
  const rawOuterBps = Math.floor((coreBps * outerFeeBps + 9_999) / 10_000);
  const outerBps = Math.min(10_000, rawOuterBps);

  const base = typeof riderBaseFee === 'bigint' ? riderBaseFee : BigInt(riderBaseFee);
  const coreStroops = (base * BigInt(coreBps) + 9_999n) / 10_000n;
  const outerStroops = (base * BigInt(outerBps) + 9_999n) / 10_000n;

  return {
    slotIndex,
    coreBps,
    outerBps,
    corePct: coreBps / 100,
    outerPct: outerBps / 100,
    coreStroops,
    outerStroops,
  };
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${m}m ${r}s`;
  if (m > 0) return `${m}m ${r}s`;
  return `${r}s`;
}

function renderCurveSvg(stash) {
  const totalSlots = Math.min(10, Math.max(stash.max_buyers, 6));
  const filled = stash.buyers.length;
  const outerFeeBps = stash.to_zone.outer_fee_bps;
  const slots = [];
  for (let k = 0; k < totalSlots; k++) {
    slots.push(computeCurveSlot(stash.rider_base_fee, k, outerFeeBps));
  }

  const width = 560;
  const height = 178;
  const padL = 38;
  const padR = 16;
  const padT = 22;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const slotW = plotW / totalSlots;
  const barW = Math.min(36, slotW * 0.56);

  const yForPct = (pct) => padT + plotH * (1 - pct / 100);
  const floorY = yForPct(33.34);

  const barsSvg = slots
    .map((slot, i) => {
      const cx = padL + i * slotW + slotW / 2;
      const coreTop = yForPct(slot.corePct);
      const coreH = padT + plotH - coreTop;
      const outerY = yForPct(slot.outerPct);

      const isFilled = i < filled;
      const isNext = stash.status === 'Pooling' && i === filled && filled < stash.max_buyers;
      const isBeyondMax = i >= stash.max_buyers;

      let fillColor = 'rgba(139, 152, 176, 0.25)';
      let strokeColor = 'rgba(139, 152, 176, 0.45)';
      if (isFilled) {
        fillColor = 'rgba(34, 197, 94, 0.35)';
        strokeColor = '#22c55e';
      } else if (isNext) {
        fillColor = 'rgba(56, 189, 248, 0.45)';
        strokeColor = '#38bdf8';
      } else if (isBeyondMax) {
        fillColor = 'rgba(139, 152, 176, 0.1)';
        strokeColor = 'rgba(139, 152, 176, 0.22)';
      }

      const outerMarker =
        slot.outerPct > slot.corePct
          ? `
            <line x1="${cx - barW / 2}" y1="${outerY.toFixed(1)}" x2="${cx + barW / 2}" y2="${outerY.toFixed(1)}" stroke="#f59e0b" stroke-width="2" stroke-dasharray="3 2" />
            <circle cx="${cx}" cy="${outerY.toFixed(1)}" r="2.6" fill="#f59e0b" />
          `
          : '';

      const nextTag = isNext
        ? `<text x="${cx}" y="${Math.max(12, coreTop - 6).toFixed(1)}" text-anchor="middle" fill="#38bdf8" font-size="9.5" font-weight="700">NEXT</text>`
        : `<text x="${cx}" y="${Math.max(12, coreTop - 5).toFixed(1)}" text-anchor="middle" fill="${isFilled ? '#86efac' : '#8b98b0'}" font-size="9">${slot.corePct.toFixed(slot.corePct % 1 === 0 ? 0 : 1)}%</text>`;

      return `
        <g>
          <rect
            x="${(cx - barW / 2).toFixed(1)}"
            y="${coreTop.toFixed(1)}"
            width="${barW.toFixed(1)}"
            height="${coreH.toFixed(1)}"
            rx="4"
            fill="${fillColor}"
            stroke="${strokeColor}"
            stroke-width="${isNext ? '1.8' : '1.1'}"
          />
          ${outerMarker}
          ${nextTag}
          <text x="${cx}" y="${height - 17}" text-anchor="middle" fill="${isNext ? '#e6ecf5' : '#8b98b0'}" font-size="10" font-weight="${isNext ? '700' : '500'}">B${i + 1}</text>
          <text x="${cx}" y="${height - 5}" text-anchor="middle" fill="#64748b" font-size="8.5">$${formatTusdc(slot.coreStroops, 0)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg class="curve-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Dynamic delivery deposit curve">
      <rect x="0" y="0" width="${width}" height="${height}" rx="8" fill="#0d121c" />
      <!-- Grid lines -->
      <line x1="${padL}" y1="${yForPct(100)}" x2="${width - padR}" y2="${yForPct(100)}" stroke="#1e293b" stroke-width="1" />
      <line x1="${padL}" y1="${yForPct(50)}" x2="${width - padR}" y2="${yForPct(50)}" stroke="#1e293b" stroke-width="1" />
      <line x1="${padL}" y1="${floorY.toFixed(1)}" x2="${width - padR}" y2="${floorY.toFixed(1)}" stroke="rgba(167, 139, 250, 0.55)" stroke-width="1" stroke-dasharray="4 3" />
      <text x="${padL - 5}" y="${yForPct(100) + 3}" text-anchor="end" fill="#64748b" font-size="9">100%</text>
      <text x="${padL - 5}" y="${yForPct(50) + 3}" text-anchor="end" fill="#64748b" font-size="9">50%</text>
      <text x="${padL - 5}" y="${floorY + 3}" text-anchor="end" fill="#a78bfa" font-size="8.5">33.3%</text>
      ${barsSvg}
    </svg>
  `;
}

export function renderPoolingPanel(stash, opts) {
  const {
    geoState,
    joinForm,
    activeSigner,
    isBusy,
    busyLabel,
    getKnownLabel,
    findSandboxRoleIdForAddress,
  } = opts;

  const nowSec = Math.floor(Date.now() / 1000);
  const outerMult = (stash.to_zone.outer_fee_bps / 10_000).toFixed(2);
  const isPooling = stash.status === 'Pooling';
  const isFull = stash.buyers.length >= stash.max_buyers;
  const pastPoolingDeadline = nowSec > stash.pooling_deadline;
  const poolCoversBase = stash.total_delivery_deposited >= stash.rider_base_fee;
  const poolPct =
    stash.rider_base_fee > 0n
      ? Math.min(100, Number((stash.total_delivery_deposited * 100n) / stash.rider_base_fee))
      : 100;

  // --- Section A: Join & Fund (only when Pooling) ---
  let joinSectionHtml = '';
  if (isPooling) {
    const cls = classifyGeoPoint(stash.to_zone, geoState.lat_e6, geoState.lon_e6);
    const activePk = activeSigner?.publicKey || null;
    const alreadyJoined = activePk
      ? stash.buyers.some((b) => b.buyer === activePk)
      : false;

    let goodsStroops = null;
    try {
      goodsStroops = parseTusdc(joinForm.goodsAmountTusdc);
    } catch {
      goodsStroops = null;
    }

    const totalPullStroops =
      goodsStroops !== null && geoState.quoteStroops !== null
        ? goodsStroops + geoState.quoteStroops
        : null;

    const willAutoLock =
      !isFull &&
      stash.buyers.length + 1 === stash.max_buyers &&
      geoState.quoteStroops !== null &&
      stash.total_delivery_deposited + geoState.quoteStroops >= stash.rider_base_fee;

    const webAuthnOk = isWebAuthnSupported();

    const canJoin =
      !isBusy &&
      Boolean(activeSigner) &&
      !isFull &&
      !pastPoolingDeadline &&
      !alreadyJoined &&
      cls.ring !== 'outside' &&
      goodsStroops !== null &&
      goodsStroops > 0n &&
      geoState.quoteStroops !== null;

    let statusHint = '';
    if (!activeSigner) {
      statusHint = `<div class="muted" style="font-size:12px;">Set up Sandbox actors or connect Freighter in the top bar to join.</div>`;
    } else if (alreadyJoined) {
      statusHint = `<div class="alert alert-info" style="margin:8px 0 0;">Active wallet (${shortAddr(activePk)}) has already joined this Stash. Switch Sandbox role (e.g. Buyer 2 / Buyer 3) to add another participant.</div>`;
    } else if (isFull) {
      statusHint = `<div class="alert alert-info" style="margin:8px 0 0;">Stash has reached max buyers (${stash.max_buyers}). Use Lock Stash below if not yet locked.</div>`;
    } else if (pastPoolingDeadline) {
      statusHint = `<div class="alert alert-error" style="margin:8px 0 0;">Pooling deadline has passed. Call Lock Stash below to finalize or cancel.</div>`;
    } else if (cls.ring === 'outside') {
      statusHint = `<div class="alert alert-error" style="margin:8px 0 0;">Selected drop-off pin is outside the ${(stash.to_zone.outer_radius_m / 1000).toFixed(1)} km outer geo-fence. Click inside the Core or Outer ring on the Geo-Fence map above.</div>`;
    } else if (willAutoLock) {
      statusHint = `<div class="alert alert-info" style="margin:8px 0 0;">Final slot! Joining will fill <strong>${stash.max_buyers}/${stash.max_buyers}</strong> and automatically transition this Stash to <strong>Locked</strong>.</div>`;
    }

    joinSectionHtml = `
      <div class="pooling-subcard">
        <div class="card-header" style="margin-bottom:8px;">
          <h4 class="card-title">Join &amp; Fund (Slot #${Math.min(stash.buyers.length + 1, stash.max_buyers)} of ${stash.max_buyers})</h4>
          <span class="pill ${cls.ring === 'core' ? 'pill-completed' : cls.ring === 'outer' ? 'pill-locked' : 'pill-cancelled'}">
            ${cls.ring === 'core' ? 'Core Ring (1.0x)' : cls.ring === 'outer' ? `Outer Ring (${outerMult}x)` : 'Outside Geo-Fence'}
          </span>
        </div>

        <form id="join-stash-form" class="form-stack">
          <div class="form-grid-3">
            <label class="field">
              <span>Goods Amount (${CONFIG.tokenSymbol})</span>
              <input id="join-goods-amount" name="goodsAmountTusdc" type="number" step="0.01" min="0.01" value="${joinForm.goodsAmountTusdc}" ${isBusy ? 'disabled' : ''} required />
            </label>
            <div class="field">
              <span>Quoted Delivery Deposit</span>
              <div class="readonly-box mono">
                ${
                  geoState.quoteLoading
                    ? 'Quoting…'
                    : geoState.quoteStroops !== null
                      ? `${formatTusdc(geoState.quoteStroops)} ${CONFIG.tokenSymbol}`
                      : '—'
                }
              </div>
            </div>
            <div class="field">
              <span>Total Escrow Pull</span>
              <div id="join-total-pull" class="readonly-box mono" style="color:var(--accent);font-weight:700;">
                ${totalPullStroops !== null ? `${formatTusdc(totalPullStroops)} ${CONFIG.tokenSymbol}` : '—'}
              </div>
            </div>
          </div>

          <div class="muted" style="font-size:11.5px;">
            Drop-off coordinates synced from Geo-Fence map: <span class="mono">${(geoState.lat_e6 / 1e6).toFixed(5)}, ${(geoState.lon_e6 / 1e6).toFixed(5)}</span> (${(cls.distanceM / 1000).toFixed(2)} km from destination hub)
          </div>

          <label class="checkbox-row">
            <input id="join-register-passkey" name="registerPasskey" type="checkbox" ${joinForm.registerPasskey && webAuthnOk ? 'checked' : ''} ${!webAuthnOk || isBusy ? 'disabled' : ''} />
            <span>
              <strong>Register Device Passkey (WebAuthn P-256)</strong>
              <span class="muted" style="display:block;font-size:11px;">
                ${
                  webAuthnOk
                    ? 'Binds a hardware/biometric secp256r1 public key on-chain so this buyer can attest delivery via Touch ID / Passkey in Phase 4.'
                    : 'WebAuthn is not available in this browser context.'
                }
              </span>
            </span>
          </label>

          ${statusHint}

          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:6px;">
            <span class="muted" style="font-size:11.5px;">
              Signing as: <strong>${activeSigner ? activeSigner.label : 'None'}</strong>
            </span>
            <button type="submit" id="btn-join-stash" class="btn btn-primary" ${canJoin ? '' : 'disabled'}>
              ${isBusy && busyLabel?.startsWith('Joining') ? busyLabel : 'Join & Fund Stash'}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  // --- Section B: Permissionless Lock Control (only when Pooling) ---
  let lockSectionHtml = '';
  if (isPooling) {
    const canLock = !isBusy && Boolean(activeSigner) && (isFull || pastPoolingDeadline);
    const countdownLabel = pastPoolingDeadline
      ? 'Pooling deadline passed — lock_stash is now callable by anyone.'
      : `Pooling closes in ${formatDuration(stash.pooling_deadline - nowSec)}`;

    const lockOutcomeHint = poolCoversBase
      ? 'Delivery pool covers rider base fee → transitions to Locked and computes per-buyer savings.'
      : pastPoolingDeadline
        ? 'Delivery pool is below rider base fee after deadline → transitions to Cancelled (buyers can refund).'
        : 'Once full or past pooling deadline, anyone can call lock_stash (zero-admin).';

    lockSectionHtml = `
      <div class="pooling-subcard" style="margin-top:12px;">
        <div class="card-header" style="margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h4 class="card-title">Lock Stash</h4>
            <span class="pill pill-completed">Permissionless</span>
          </div>
          <span class="mono" style="font-size:11.5px;color:${pastPoolingDeadline ? 'var(--amber)' : 'var(--muted)'};">
            ${countdownLabel}
          </span>
        </div>

        <div class="pool-meter-row">
          <span class="muted" style="font-size:12px;">Delivery Pool vs. Rider Base Fee</span>
          <span class="mono" style="font-size:12px;">
            ${formatTusdc(stash.total_delivery_deposited)} / ${formatTusdc(stash.rider_base_fee)} ${CONFIG.tokenSymbol} (${poolPct}%)
          </span>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${poolCoversBase ? 'fill-green' : 'fill-accent'}" style="width:${poolPct}%"></div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px;">
          <span class="muted" style="font-size:11.5px;">${lockOutcomeHint}</span>
          <button type="button" id="btn-lock-stash" class="btn ${canLock ? 'btn-green' : ''}" ${canLock ? '' : 'disabled'}>
            ${isBusy && busyLabel?.startsWith('Locking') ? busyLabel : 'Lock Stash (Permissionless)'}
          </button>
        </div>
      </div>
    `;
  }

  // --- Section C: Claim Savings Cards (when Locked | Completed | PartiallySettled) ---
  let savingsSectionHtml = '';
  if (
    stash.status === 'Locked' ||
    stash.status === 'Completed' ||
    stash.status === 'PartiallySettled'
  ) {
    const totalSavings = stash.buyers.reduce((acc, b) => {
      const s =
        b.actual_delivery_fee > 0n && b.delivery_deposit > b.actual_delivery_fee
          ? b.delivery_deposit - b.actual_delivery_fee
          : 0n;
      return acc + s;
    }, 0n);

    const unclaimedCount = stash.buyers.filter(
      (b) => !b.savings_claimed && b.delivery_deposit > b.actual_delivery_fee
    ).length;

    const cards = stash.buyers
      .map((b, idx) => {
        const savings =
          b.delivery_deposit > b.actual_delivery_fee
            ? b.delivery_deposit - b.actual_delivery_fee
            : 0n;
        const label = getKnownLabel(b.buyer) || shortAddr(b.buyer);
        const isActiveBuyer = activeSigner?.publicKey === b.buyer;
        const sandboxRoleId = findSandboxRoleIdForAddress(b.buyer);

        let actionHtml = '';
        if (savings <= 0n) {
          actionHtml = `<span class="pill pill-neutral">Exact Fee</span>`;
        } else if (b.savings_claimed) {
          actionHtml = `<span class="pill pill-completed">Savings Claimed</span>`;
        } else if (isActiveBuyer) {
          actionHtml = `
            <button type="button" class="btn btn-sm btn-green" data-claim-savings-buyer="${b.buyer}" ${isBusy ? 'disabled' : ''}>
              Claim ${formatTusdc(savings)} ${CONFIG.tokenSymbol}
            </button>
          `;
        } else if (sandboxRoleId) {
          actionHtml = `
            <button type="button" class="btn btn-sm" data-switch-role="${sandboxRoleId}" ${isBusy ? 'disabled' : ''}>
              Switch to ${label.replace('Sandbox ', '')}
            </button>
          `;
        } else {
          actionHtml = `<span class="muted" style="font-size:11px;">Sign as buyer to claim</span>`;
        }

        return `
          <div class="savings-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
              <div>
                <strong>Buyer #${idx + 1}</strong>
                <span class="muted" style="font-size:11.5px;margin-left:6px;">${label}</span>
              </div>
              <span class="pill ${b.in_outer_ring ? 'pill-locked' : 'pill-pooling'}">
                ${b.in_outer_ring ? `Outer (${outerMult}x)` : 'Core (1.0x)'}
              </span>
            </div>
            <div class="savings-numbers mono">
              <span>Deposited: <strong>${formatTusdc(b.delivery_deposit)}</strong></span>
              <span>Final Fee: <strong>${formatTusdc(b.actual_delivery_fee)}</strong></span>
              <span style="color:${savings > 0n ? 'var(--green)' : 'var(--muted)'};">
                Refundable: <strong>${formatTusdc(savings)}</strong>
              </span>
            </div>
            <div style="margin-top:8px;display:flex;justify-content:flex-end;">
              ${actionHtml}
            </div>
          </div>
        `;
      })
      .join('');

    savingsSectionHtml = `
      <div class="pooling-subcard" style="margin-top:12px;">
        <div class="card-header" style="margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h4 class="card-title">Pooling Savings Refunds</h4>
            <span class="pill ${unclaimedCount === 0 ? 'pill-completed' : 'pill-locked'}">
              ${unclaimedCount === 0 ? 'All Savings Claimed' : `${unclaimedCount} Unclaimed`}
            </span>
          </div>
          <span class="mono muted" style="font-size:12px;">
            Total Savings: ${formatTusdc(totalSavings)} ${CONFIG.tokenSymbol}
          </span>
        </div>
        <div class="savings-grid">${cards}</div>
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="card-header">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <h3 class="card-title">Dynamic Pooling Curve &amp; Settlement Lock</h3>
          <span class="pill pill-neutral">100% → 75% → 60% → 50% → 33.34% floor</span>
        </div>
        <span class="muted" style="font-size:11.5px;">
          Early buyers anchor delivery; excess deposit refunds at lock
        </span>
      </div>

      ${renderCurveSvg(stash)}

      <div class="geo-legend" style="margin-top:8px;margin-bottom:12px;">
        <span><span class="dot" style="background:#22c55e;"></span>Filled Slot</span>
        <span><span class="dot" style="background:#38bdf8;"></span>Next Slot (Core 1.0x)</span>
        <span><span class="dot" style="background:#f59e0b;"></span>Outer Ring (${outerMult}x, capped 100%)</span>
        <span><span class="dot" style="background:#a78bfa;"></span>33.34% Floor</span>
      </div>

      ${joinSectionHtml}
      ${lockSectionHtml}
      ${savingsSectionHtml}
    </div>
  `;
}
