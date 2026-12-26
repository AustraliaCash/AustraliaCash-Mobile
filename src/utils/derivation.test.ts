import {
  getAustraliaCashDerivationPath,
  mnemonicToAustraliaCashSeed,
} from './derivation';

const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('AustraliaCash descriptor derivation', () => {
  it('uses Core dev4 mainnet descriptor paths', () => {
    expect(getAustraliaCashDerivationPath('mainnet', 'legacy')).toBe(
      "m/44'/0'/0'/0'/0/0",
    );
    expect(getAustraliaCashDerivationPath('mainnet', 'bech32', true, 7)).toBe(
      "m/84'/0'/0'/0'/1/7",
    );
    expect(getAustraliaCashDerivationPath('mainnet', 'bech32m', false, 2)).toBe(
      "m/86'/0'/0'/0'/0/2",
    );
  });

  it('uses Core dev4 test-chain coin type and receive/change branches', () => {
    expect(getAustraliaCashDerivationPath('testnet', 'legacy')).toBe(
      "m/44'/1'/0'/0'/0/0",
    );
    expect(getAustraliaCashDerivationPath('regtest', 'p2sh-segwit', true, 3)).toBe(
      "m/49'/1'/0'/0'/1/3",
    );
  });

  it('derives the standard BIP39 seed with passphrase', () => {
    const seed = Buffer.from(mnemonicToAustraliaCashSeed(TEST_MNEMONIC, 'TREZOR')).toString('hex');
    expect(seed).toBe(
      'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04',
    );
  });

  it('rejects invalid recovery phrases', () => {
    expect(() => mnemonicToAustraliaCashSeed('not a valid recovery phrase')).toThrow(
      'Invalid BIP39 recovery phrase',
    );
  });
});
