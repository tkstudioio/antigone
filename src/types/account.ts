/** Mnemonic encrypted at rest (AES-GCM + PBKDF2). All binary fields are base64. */
export type EncryptedVault = {
  ciphertext: string;
  iv: string;
  salt: string;
  iterations: number;
};

/**
 * Account as persisted in `localStorage["accounts"]`. Never holds the plaintext mnemonic or the
 * passphrase: only the public data (`username`, `pubkey`) and the encrypted mnemonic.
 */
export type StoredAccount = {
  username: string;
  pubkey: string;
  vault: EncryptedVault;
};

/**
 * Unlocked account, kept **in memory only** (profile store) after the passphrase is entered.
 * `privateKey` is the hex key derived from mnemonic + passphrase.
 */
export type UnlockedAccount = {
  username: string;
  pubkey: string;
  privateKey: string;
};
