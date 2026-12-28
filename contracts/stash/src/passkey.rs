use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{Address, Bytes, BytesN, Env};

/// Computes the domain-separated 32-byte SHA-256 WebAuthn challenge bound to
/// `(contract_id, stash_id, buyer, nonce)`.
pub fn compute_passkey_challenge(
    env: &Env,
    stash_id: u64,
    buyer: &Address,
    nonce: u64,
) -> BytesN<32> {
    let mut preimage = Bytes::new(env);
    preimage.append(&env.current_contract_address().to_xdr(env));
    preimage.extend_from_slice(&stash_id.to_be_bytes());
    preimage.append(&buyer.to_xdr(env));
    preimage.extend_from_slice(&nonce.to_be_bytes());
    env.crypto().sha256(&preimage).into()
}

/// Encodes 32 raw bytes into 43 unpadded RFC 4648 §5 base64url ASCII bytes.
pub fn base64url_encode_32(input: &[u8; 32]) -> [u8; 43] {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = [0u8; 43];
    let mut i = 0;
    while i < 10 {
        let b0 = input[3 * i];
        let b1 = input[3 * i + 1];
        let b2 = input[3 * i + 2];
        out[4 * i] = TABLE[(b0 >> 2) as usize];
        out[4 * i + 1] = TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize];
        out[4 * i + 2] = TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize];
        out[4 * i + 3] = TABLE[(b2 & 0x3f) as usize];
        i += 1;
    }
    let b0 = input[30];
    let b1 = input[31];
    out[40] = TABLE[(b0 >> 2) as usize];
    out[41] = TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize];
    out[42] = TABLE[((b1 & 0x0f) << 2) as usize];
    out
}

/// Checks whether `client_data_json` contains `"challenge":"<43-byte-b64url>"`.
pub fn client_data_contains_challenge(client_data_json: &Bytes, b64_challenge: &[u8; 43]) -> bool {
    const PREFIX: &[u8; 13] = b"\"challenge\":\"";
    let mut needle = [0u8; 57];
    let mut k = 0;
    while k < 13 {
        needle[k] = PREFIX[k];
        k += 1;
    }
    while k < 56 {
        needle[k] = b64_challenge[k - 13];
        k += 1;
    }
    needle[56] = b'"';

    let hay_len = client_data_json.len();
    if hay_len < 57 {
        return false;
    }

    let max_start = hay_len - 57;
    let mut start = 0u32;
    while start <= max_start {
        let mut matched = true;
        let mut j = 0u32;
        while j < 57 {
            if client_data_json.get(start + j) != Some(needle[j as usize]) {
                matched = false;
                break;
            }
            j += 1;
        }
        if matched {
            return true;
        }
        start += 1;
    }
    false
}
