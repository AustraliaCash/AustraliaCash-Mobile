/**
 * AustraliaCash network parameters from AustraliaCash-Core dev4:
 * src/kernel/chainparams.cpp (Main, TestNet and RegTest parameter classes).
 *
 * Base58 prefixes and extended-key versions are shared across all three
 * networks. The witness HRP is the reliable network discriminator.
 */
export const AUSTRALIACASH_MAINNET = {
  messagePrefix: '\x1eAustraliacash Signed Message:\n',
  bech32: 'aus',
  bip32: {
    public: 0x0777c31d,
    private: 0x0566aaf2,
  },
  pubKeyHash: 23,
  scriptHash: 63,
  wif: 23,
} as const;

export const AUSTRALIACASH_TESTNET = {
  messagePrefix: '\x1eAustraliacash Signed Message:\n',
  bech32: 'taus',
  bip32: {
    public: 0x0777c31d,
    private: 0x0566aaf2,
  },
  pubKeyHash: 23,
  scriptHash: 5,
  wif: 23,
} as const;

export const AUSTRALIACASH_REGTEST = {
  messagePrefix: '\x1eAustraliacash Signed Message:\n',
  bech32: 'raus',
  bip32: {
    public: 0x0777c31d,
    private: 0x0566aaf2,
  },
  pubKeyHash: 23,
  scriptHash: 5,
  wif: 23,
} as const;

export type AustraliaCashNetwork =
  | typeof AUSTRALIACASH_MAINNET
  | typeof AUSTRALIACASH_TESTNET
  | typeof AUSTRALIACASH_REGTEST;
