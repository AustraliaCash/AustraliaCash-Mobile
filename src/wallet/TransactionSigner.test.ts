import * as bitcoin from 'bitcoinjs-lib';
import ecc from '@bitcoinerlab/secp256k1';
import {WalletBackend} from '../backend/WalletBackend';
import {getAustraliaCashMasterKey} from '../utils/derivation';
import {AUSTRALIACASH_MAINNET, AUSTRALIACASH_TESTNET} from '../utils/australiacash';
import {buildAndSignTransaction, SpendableUtxo} from './TransactionSigner';

bitcoin.initEccLib(ecc);

const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('AustraliaCash local transaction signer', () => {
  it('verifies previous outputs, signs a P2WPKH spend and creates change', async () => {
    const master = getAustraliaCashMasterKey(MNEMONIC, '', 'testnet');
    const child = master.derivePath("m/84'/1'/0'/0/0");
    const sourceAddress = bitcoin.payments.p2wpkh({
      pubkey: child.publicKey,
      network: AUSTRALIACASH_TESTNET,
    }).address!;
    const sourceScript = bitcoin.address.toOutputScript(sourceAddress, AUSTRALIACASH_TESTNET);

    const previous = new bitcoin.Transaction();
    previous.addInput(Buffer.alloc(32), 0xffffffff);
    previous.addOutput(sourceScript, 100000);

    const recipientAddress = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(
        '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        'hex',
      ),
      network: AUSTRALIACASH_TESTNET,
    }).address!;

    const utxo: SpendableUtxo = {
      txid: previous.getId(),
      vout: 0,
      value: 100000,
      height: 1,
      scriptPubKey: sourceScript.toString('hex'),
      address: sourceAddress,
      index: 0,
      internal: false,
      outputType: 'bech32',
    };

    const backend: WalletBackend = {
      id: 'test-backend',
      network: 'testnet',
      getGenesisHash: async () => '',
      getTipHeight: async () => 1,
      getBalance: async () => ({confirmed: 0, unconfirmed: 0}),
      getHistory: async () => [],
      getUtxos: async () => [],
      getRawTransaction: async txid => {
        if (txid !== previous.getId()) throw new Error('unexpected txid');
        return previous.toHex();
      },
      estimateFee: async targetBlocks => ({satoshisPerVbyte: 1, targetBlocks}),
      broadcastTransaction: async () => '0'.repeat(64),
    };

    const signed = await buildAndSignTransaction({
      mnemonic: MNEMONIC,
      network: 'testnet',
      backend,
      utxos: [utxo],
      recipients: [{address: recipientAddress, value: 50000}],
      feeRateSatsPerVbyte: 1,
      changeAddressIndex: 0,
      changeOutputType: 'bech32',
    });

    const transaction = bitcoin.Transaction.fromHex(signed.hex);
    expect(transaction.ins).toHaveLength(1);
    expect(transaction.outs).toHaveLength(2);
    expect(transaction.getId()).toBe(signed.txid);
    expect(signed.inputCount).toBe(1);
    expect(signed.fee).toBeGreaterThan(0);
    expect(signed.change).toBeGreaterThan(0);
  });

  it('signs a mainnet P2WPKH transaction with the mainnet derivation path', async () => {
    const master = getAustraliaCashMasterKey(MNEMONIC, '', 'mainnet');
    const child = master.derivePath("m/84'/0'/0'/0/0");
    const sourceAddress = bitcoin.payments.p2wpkh({
      pubkey: child.publicKey,
      network: AUSTRALIACASH_MAINNET,
    }).address!;
    const sourceScript = bitcoin.address.toOutputScript(sourceAddress, AUSTRALIACASH_MAINNET);

    const previous = new bitcoin.Transaction();
    previous.addInput(Buffer.alloc(32), 0xffffffff);
    previous.addOutput(sourceScript, 100000);

    const recipientAddress = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(
        '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        'hex',
      ),
      network: AUSTRALIACASH_MAINNET,
    }).address!;

    const utxo: SpendableUtxo = {
      txid: previous.getId(),
      vout: 0,
      value: 100000,
      height: 1,
      scriptPubKey: sourceScript.toString('hex'),
      address: sourceAddress,
      index: 0,
      internal: false,
      outputType: 'bech32',
    };

    const backend: WalletBackend = {
      id: 'mainnet-test-backend',
      network: 'mainnet',
      getGenesisHash: async () => '',
      getTipHeight: async () => 1,
      getBalance: async () => ({confirmed: 0, unconfirmed: 0}),
      getHistory: async () => [],
      getUtxos: async () => [],
      getRawTransaction: async txid => {
        if (txid !== previous.getId()) throw new Error('unexpected txid');
        return previous.toHex();
      },
      estimateFee: async targetBlocks => ({satoshisPerVbyte: 1, targetBlocks}),
      broadcastTransaction: async () => '0'.repeat(64),
    };

    const signed = await buildAndSignTransaction({
      mnemonic: MNEMONIC,
      network: 'mainnet',
      backend,
      utxos: [utxo],
      recipients: [{address: recipientAddress, value: 50000}],
      feeRateSatsPerVbyte: 1,
      changeAddressIndex: 0,
      changeOutputType: 'bech32',
    });

    const transaction = bitcoin.Transaction.fromHex(signed.hex);
    expect(transaction.ins).toHaveLength(1);
    expect(transaction.outs).toHaveLength(2);
    expect(transaction.getId()).toBe(signed.txid);
    expect(signed.inputCount).toBe(1);
    expect(signed.fee).toBeGreaterThan(0);
    expect(signed.change).toBeGreaterThan(0);
  });
});
