/**
 * AustraliaCash network parameters mirrored from AustraliaCash-Core dev4.
 *
 * Keep these values in sync with src/kernel/chainparams.cpp in Core.
 * Mainnet and testnet intentionally share P2PKH/WIF and BIP32 version bytes;
 * Base58 P2PKH addresses therefore cannot identify the network by prefix alone.
 */
export const AUSTRALIACASH_MAINNET = {
  messagePrefix: '\\x19AustraliaCash Signed Message:\\n',
  bech32: 'aus',
  bip32: {
    public: 0x0777c31d,
    private: 0x0566aaf2,
  },
  pubKeyHash: 23,
  scriptHash: 63,
  wif: 23,
};

export const AUSTRALIACASH_TESTNET = {
  messagePrefix: '\\x19AustraliaCash Signed Message:\\n',
  bech32: 'taus',
  bip32: {
    public: 0x0777c31d,
    private: 0x0566aaf2,
  },
  pubKeyHash: 23,
  scriptHash: 5,
  wif: 23,
};

export const AUSTRALIACASH_REGTEST = {
  messagePrefix: '\\x19AustraliaCash Signed Message:\\n',
  bech32: 'raus',
  bip32: {
    public: 0x0777c31d,
    private: 0x0566aaf2,
  },
  pubKeyHash: 23,
  scriptHash: 5,
  wif: 23,
};
