import * as bitcoin from 'bitcoinjs-lib';
import ecc from '@bitcoinerlab/secp256k1';
import validate, {getAddressInfo, Network, AddressType} from './validate';
import {
  AUSTRALIACASH_MAINNET,
  AUSTRALIACASH_TESTNET,
  AUSTRALIACASH_REGTEST,
} from './australiacash';

bitcoin.initEccLib(ecc);

const GENERATOR_PUBLIC_KEY = Buffer.from(
  '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
  'hex',
);

describe('AustraliaCash address validation', () => {
  it('recognizes AUS mainnet legacy and wrapped SegWit addresses', () => {
    const legacy = bitcoin.payments.p2pkh({
      pubkey: GENERATOR_PUBLIC_KEY,
      network: AUSTRALIACASH_MAINNET,
    }).address!;
    const wrapped = bitcoin.payments.p2sh({
      redeem: bitcoin.payments.p2wpkh({
        pubkey: GENERATOR_PUBLIC_KEY,
        network: AUSTRALIACASH_MAINNET,
      }),
      network: AUSTRALIACASH_MAINNET,
    }).address!;

    expect(getAddressInfo(legacy).type).toBe(AddressType.p2pkh);
    expect(validate(legacy, Network.mainnet)).toBe(true);
    expect(validate(legacy, Network.testnet)).toBe(true);
    expect(getAddressInfo(wrapped).network).toBe(Network.mainnet);
    expect(validate(wrapped, Network.mainnet)).toBe(true);
    expect(validate(wrapped, Network.testnet)).toBe(false);
  });

  it('recognizes mainnet, testnet and regtest witness HRPs', () => {
    const mainnet = bitcoin.payments.p2wpkh({
      pubkey: GENERATOR_PUBLIC_KEY,
      network: AUSTRALIACASH_MAINNET,
    }).address!;
    const testnet = bitcoin.payments.p2wpkh({
      pubkey: GENERATOR_PUBLIC_KEY,
      network: AUSTRALIACASH_TESTNET,
    }).address!;
    const regtest = bitcoin.payments.p2wpkh({
      pubkey: GENERATOR_PUBLIC_KEY,
      network: AUSTRALIACASH_REGTEST,
    }).address!;

    expect(validate(mainnet, Network.mainnet)).toBe(true);
    expect(validate(mainnet, Network.testnet)).toBe(false);
    expect(validate(testnet, Network.testnet)).toBe(true);
    expect(validate(regtest, Network.regtest)).toBe(true);
  });

  it('treats the shared testnet/regtest P2SH prefix as ambiguous', () => {
    const address = bitcoin.payments.p2sh({
      redeem: bitcoin.payments.p2wpkh({
        pubkey: GENERATOR_PUBLIC_KEY,
        network: AUSTRALIACASH_TESTNET,
      }),
      network: AUSTRALIACASH_TESTNET,
    }).address!;

    expect(validate(address, Network.testnet)).toBe(true);
    expect(validate(address, Network.regtest)).toBe(true);
    expect(validate(address, Network.mainnet)).toBe(false);
  });

  it('rejects invalid Base58 checksums and unsupported address prefixes', () => {
    const address = bitcoin.payments.p2pkh({
      pubkey: GENERATOR_PUBLIC_KEY,
      network: AUSTRALIACASH_MAINNET,
    }).address!;
    const corrupted = address.slice(0, -1) + (address.endsWith('1') ? '2' : '1');

    expect(validate(corrupted)).toBe(false);
    expect(validate('LTC-address-not-AUS')).toBe(false);
  });
});
