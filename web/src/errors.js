// Maps all 34 StashError codes (contracts/stash/src/errors.rs & errors.md)
export const STASH_ERRORS = {
  1: { name: 'StashNotFound', message: 'No Stash agreement exists for that ID.' },
  2: { name: 'Unauthorized', message: 'Active account is not authorized for this action.' },
  3: { name: 'BuyerNotFound', message: 'That address is not a buyer in this stash.' },
  4: { name: 'BuyerAlreadyJoined', message: 'This buyer has already joined and funded this stash.' },
  5: { name: 'InvalidAmount', message: 'Amount must be greater than zero.' },
  6: { name: 'InvalidBps', message: 'Invalid basis-point parameter (distributor_bps <= 10,000, outer_fee_bps >= 10,000).' },
  7: { name: 'InvalidMaxBuyers', message: 'Max buyers must be at least 1.' },
  8: { name: 'InvalidGeoZone', message: 'Geo-zone coordinates or radii are out of valid bounds.' },
  9: { name: 'InvalidDeadlines', message: 'Deadlines must satisfy now < pooling < delivery <= grace.' },
  10: { name: 'OutsideGeoFence', message: 'Drop-off coordinates are outside the destination outer geo-fence.' },
  11: { name: 'StashFull', message: 'Stash has reached max buyers; no more joins accepted.' },
  12: { name: 'PoolingClosed', message: 'Pooling deadline has passed; new joins are closed.' },
  13: { name: 'PoolingNotEnded', message: 'Cannot lock yet: pooling deadline has not passed and stash is not full.' },
  14: { name: 'InsufficientDeliveryPool', message: 'Total delivery deposits do not cover the rider base fee.' },
  15: { name: 'DeliveryFeeExceedsDeposit', message: 'Calculated delivery fee exceeds buyer deposit.' },
  16: { name: 'InvalidStatus', message: 'Action is not allowed in the current stash status.' },
  17: { name: 'SavingsAlreadyClaimed', message: 'This buyer has already claimed their pooling savings.' },
  18: { name: 'NoSavingsToClaim', message: 'No excess delivery deposit left to claim as savings.' },
  19: { name: 'OriginHandoverAlreadyAttested', message: 'Origin handover has already been attested by the rider.' },
  20: { name: 'OriginHandoverNotAttested', message: 'Rider must confirm pickup before any buyer can confirm delivery.' },
  21: { name: 'OriginHandoverAlreadyReleased', message: 'Goods payment has already been released to the supplier.' },
  22: { name: 'DeliveryAlreadyAttested', message: 'Delivery has already been attested for this buyer.' },
  23: { name: 'DeliveryNotAttested', message: 'Buyer must attest delivery before payout can be released.' },
  24: { name: 'DeliveryAlreadyReleased', message: 'Delivery payout has already been released for this buyer.' },
  25: { name: 'DeliveryDeadlineNotPassed', message: 'Refunds remain locked until the grace deadline passes.' },
  26: { name: 'AlreadyRefunded', message: 'This buyer has already claimed their refund.' },
  27: { name: 'NothingToRefund', message: 'This buyer has 0 refundable balance remaining.' },
  28: { name: 'PasskeyNotRegistered', message: 'Buyer did not register a P-256 passkey when joining.' },
  29: { name: 'NonceAlreadyUsed', message: 'Passkey attestation nonce was already used.' },
  30: { name: 'InvalidPasskeySignature', message: 'WebAuthn challenge or P-256 signature verification failed.' },
  31: { name: 'MathOverflow', message: 'Arithmetic overflow or underflow in contract calculation.' },
  32: { name: 'DeliveryWindowClosed', message: 'Grace window has closed; new attestations are disabled.' },
  33: { name: 'HandoverHashNotRegistered', message: 'Buyer did not register a handover hashlock code when joining.' },
  34: { name: 'InvalidHandoverCode', message: 'Handover QR / PIN code does not match the buyer’s on-chain hashlock.' },
};

export function formatContractError(err) {
  const raw = typeof err === 'string' ? err : err?.message || String(err);
  const match = raw.match(/Error\(Contract,\s*#(\d+)\)/);
  if (match) {
    const code = Number(match[1]);
    const info = STASH_ERRORS[code];
    if (info) {
      return `${info.name} (#${code}): ${info.message}`;
    }
    return `Contract error #${code}: ${raw}`;
  }
  if (/Error\(WasmVm,\s*InvalidAction\)/i.test(raw)) {
    return 'Transaction rejected by token/contract (usually insufficient TUSDC balance). Click "+1,000 TUSDC" in the account menu or Wallets tab to mint test funds and try again.';
  }
  return raw;
}
