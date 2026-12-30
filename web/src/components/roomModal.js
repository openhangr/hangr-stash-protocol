import { SANDBOX_ROLES } from '../wallet.js';
import { getClientId } from '../serverClient.js';
import { escapeHtml, state } from '../state.js';

export function renderRoomModal() {
  const mp = state.multiplayer;
  if (!mp?.modalOpen) return '';

  const myClientId = getClientId();
  const inRoom = Boolean(mp.roomCode);
  const inviteUrl = inRoom
    ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(mp.roomCode)}`
    : '';
  const seatCount = Object.keys(mp.seats || {}).length;

  return `
    <div class="mpesa-overlay" id="room-modal-overlay" role="dialog" aria-modal="true" aria-label="Multi-User Room">
      <div class="mpesa-sheet room-sheet">
        <div class="mpesa-head">
          <div class="mpesa-brand">
            <span class="mpesa-dot ${mp.serverConnected ? '' : 'is-offline'}"></span>
            <div>
              <div class="mpesa-title">${inRoom ? `Multi-User Room · ${escapeHtml(mp.roomCode)}` : 'Multi-User Room & Live Sync'}</div>
              <div class="mpesa-sub">${
                mp.serverConnected
                  ? 'Live Sync + Shared M-Pesa CAP-33 Relayer Active'
                  : 'Server offline · start with npm --prefix server start'
              }</div>
            </div>
          </div>
          ${
            !mp.busy
              ? '<button type="button" class="mpesa-close" id="btn-close-room-modal" aria-label="Close">×</button>'
              : ''
          }
        </div>

        ${mp.error ? `<div class="mpesa-error">${escapeHtml(mp.error)}</div>` : ''}

        ${
          !mp.serverConnected
            ? `
              <div class="room-offline-note">
                Start the lightweight backend server to enable multi-device rooms, live SSE sync, and the shared M-Pesa fee-bump relayer:
                <code class="mono">npm --prefix server start</code>
              </div>
            `
            : inRoom
              ? `
                <div class="room-invite-card">
                  <div class="room-invite-top">
                    <div>
                      <div class="room-k">ROOM CODE</div>
                      <div class="room-code mono">${escapeHtml(mp.roomCode)}</div>
                    </div>
                    <div class="room-invite-actions">
                      <button type="button" class="hc-btn hc-btn-primary" id="btn-copy-room-link" data-room-invite-url="${escapeHtml(inviteUrl)}">
                        Copy Invite Link
                      </button>
                    </div>
                  </div>
                  <div class="room-invite-url mono">${escapeHtml(inviteUrl)}</div>
                  <div class="room-invite-hint">
                    Open this link on another laptop, phone, or incognito window. Each device claims its own role and syncs automatically on-chain. (${seatCount} seat${seatCount === 1 ? '' : 's'} active)
                  </div>
                </div>

                <div class="room-seats-section">
                  <div class="room-k" style="margin-bottom:6px;">
                    CLAIM A ROLE SEAT ${mp.isHost ? '· HOST CONTROLS ACTIVE' : '· LOCKED PER SESSION'}
                  </div>
                  <div class="room-seats-grid">
                    ${SANDBOX_ROLES.map((r) => {
                      const seat = mp.seats?.[r.id];
                      const isMine = seat?.clientId === myClientId && mp.ownedRole === r.id;
                      const isTaken = Boolean(seat && !isMine);
                      const statusLabel = isMine
                        ? `You · Locked (${seat.name})`
                        : isTaken
                          ? `🔒 ${seat.name}`
                          : 'Open';
                      return `
                        <div class="room-seat-cell">
                          <button
                            type="button"
                            class="room-seat-btn ${isMine ? 'is-mine' : isTaken ? 'is-taken' : ''}"
                            data-claim-room-role="${r.id}"
                            ${mp.busy || isTaken ? 'disabled' : ''}
                            title="${isTaken ? `Locked by ${escapeHtml(seat.name)}` : `Claim ${escapeHtml(r.label)}`}"
                          >
                            <span class="room-seat-role">${escapeHtml(r.label)}</span>
                            <span class="room-seat-status">${escapeHtml(statusLabel)}</span>
                          </button>
                          ${
                            mp.isHost && isTaken
                              ? `<button
                                  type="button"
                                  class="room-unlock-btn"
                                  data-host-unlock-role="${r.id}"
                                  ${mp.busy ? 'disabled' : ''}
                                  title="Release ${escapeHtml(seat.name)}'s seat"
                                >Unlock</button>`
                              : ''
                          }
                        </div>
                      `;
                    }).join('')}
                  </div>
                  <div class="room-lock-note">
                    Each seat's signing key is delivered only to its claimant. Disconnected seats auto-release after ~2.5 min${mp.isHost ? ', or unlock any seat above as host.' : '.'}
                  </div>
                </div>

                <div class="mpesa-actions" style="margin-top:14px;">
                  <button type="button" class="hc-btn" id="btn-leave-room" ${mp.busy ? 'disabled' : ''}>
                    Leave Room
                  </button>
                  <button type="button" class="hc-btn hc-btn-primary" id="btn-close-room-done" ${mp.busy ? 'disabled' : ''}>
                    Done
                  </button>
                </div>
              `
              : `
                <div class="room-setup-stack">
                  <label class="mpesa-field">
                    <span class="mpesa-label">Your Display Name</span>
                    <input
                      id="room-display-name"
                      type="text"
                      maxlength="32"
                      value="${escapeHtml(mp.displayName || '')}"
                      placeholder="e.g. Judge 1, Alice, Rider"
                      ${mp.busy ? 'disabled' : ''}
                    />
                  </label>

                  <div class="room-card-option">
                    <div class="room-opt-title">Host a New Multi-User Room</div>
                    <div class="room-opt-desc">
                      Generates a shareable invite link so multiple laptops/phones can test Buyer 1, Buyer 2, Buyer 3, and Rider live across devices.
                    </div>
                    <button type="button" class="hc-btn hc-btn-primary" id="btn-create-room" ${mp.busy ? 'disabled' : ''}>
                      ${mp.busy ? 'Creating Room…' : 'Create Multi-User Room'}
                    </button>
                  </div>

                  <form id="join-room-form" class="room-card-option">
                    <div class="room-opt-title">Join an Existing Room</div>
                    <div class="room-join-row">
                      <input
                        id="room-join-code"
                        type="text"
                        maxlength="8"
                        class="mono"
                        value="${escapeHtml(mp.joinCodeInput || '')}"
                        placeholder="Room code (e.g. HGR4)"
                        autocomplete="off"
                        ${mp.busy ? 'disabled' : ''}
                        required
                      />
                      <button type="submit" class="hc-btn" ${mp.busy ? 'disabled' : ''}>
                        ${mp.busy ? 'Joining…' : 'Join Room'}
                      </button>
                    </div>
                  </form>
                </div>
              `
        }
      </div>
    </div>
  `;
}
