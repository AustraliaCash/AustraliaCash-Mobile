import * as bitcoin from 'bitcoinjs-lib';
import ecc from '@bitcoinerlab/secp256k1';
import {
  getAustraliaCashDerivationPath,
  getAustraliaCashMasterKey,
  AustraliaCashNetworkName,
  AustraliaCashOutputType,
} from '../utils/derivation';
import {
  AUSTRALIACASH_MAINNET,
  AUSTRALIACASH_TESTNET,
  AUSTRALIACASH_REGTEST,
} from '../utils/australiacash';
import {WalletBackend, WalletUtxo} from '../backend/WalletBackend';

const NETWORKS = {
  mainnet: AUSTRALIACASH_MAINNET,
  testnet: AUSTRALIACASH_TESTNET,
  regtest: AUSTRALIACASH_REGTEST,
} as const;

export type SpendableUtxo = WalletUtxo & {
  index: number;
  internal: boolean;
  outputType: AustraliaCashOutputType;
};

export interface TransactionRecipient {
  address: string;
  value: number;
}

export interface SignedTransaction {
  hex: string;
  txid: string;
  fee: number;
  change: number;
  inputCount: number;
}

const INPUT_VBYTES: Partial<Record<AustraliaCashOutputType, number>> = {
  legacy: 148,
  'p2sh-segwit': 91,
  bech32: 68,
};

const compactSizeLength = (length: number): number => (length < 253 ? 1 : 3);

const outputVbytes = (scriptLength: number): number =>
  8 + compactSizeLength(scriptLength) + scriptLength;

/**
 * Build and sign a standard single-signature transaction locally.
 *
 * Every previous transaction is fetched and checked against its txid, output
 * index, amount and script before signing. This avoids trusting an Electrum
 * server's claimed UTXO value/script. Taproot inputs are deliberately rejected
 * until BIP86 tweaked-key signing has its own verified test vectors.
 */
export async function buildAndSignTransaction(args: {
  mnemonic: string;
  bip39Passphrase?: string;
  network: AustraliaCashNetworkName;
  backend: WalletBackend;
  utxos: SpendableUtxo[];
  recipients: TransactionRecipient[];
  feeRateSatsPerVbyte: number;
  changeAddressIndex: number;
  changeOutputType: AustraliaCashOutputType;
}): Promise<SignedTransaction> {
  const {
    mnemonic,
    bip39Passphrase = '',
    network,
    backend,
    utxos,
    recipients,
    feeRateSatsPerVbyte,
    changeAddressIndex,
    changeOutputType,
  } = args;

  if (backend.network !== network) throw new Error('Wallet/backend network mismatch');
  if (network === 'mainnet') {
    throw new Error('Mainnet spending is disabled in this experimental build');
  }
  if (!utxos.length) throw new Error('No spendable UTXOs supplied');
  if (!recipients.length) throw new Error('At least one recipient is required');
  if (!Number.isFinite(feeRateSatsPerVbyte) || feeRateSatsPerVbyte <= 0 || feeRateSatsPerVbyte > 1000) {
    throw new Error('Invalid transaction fee rate');
  }
  if (!Number.isSafeInteger(changeAddressIndex) || changeAddressIndex < 0) {
    throw new Error('Invalid change address index');
  }

  if (changeOutputType === 'bech32m') {
    throw new Error('Taproot change outputs are not enabled until BIP86 signing is independently verified');
  }

  const bitcoinNetwork = NETWORKS[network];
  const masterKey = getAustraliaCashMasterKey(mnemonic, bip39Passphrase, network);
  const recipientTotal = recipients.reduce((total, recipient) => {
    if (!Number.isSafeInteger(recipient.value) || recipient.value < 546) {
      throw new Error('Recipient amount is invalid or below the conservative dust threshold');
    }
    bitcoin.address.toOutputScript(recipient.address, bitcoinNetwork);
    return total + recipient.value;
  }, 0);
  if (!Number.isSafeInteger(recipientTotal)) throw new Error('Recipient total is too large');

  const recipientOutputSize = recipients.reduce((total, recipient) => {
    const script = bitcoin.address.toOutputScript(recipient.address, bitcoinNetwork);
    return total + outputVbytes(script.length);
  }, 0);

  const changePath = getAustraliaCashDerivationPath(
    network,
    changeOutputType,
    true,
    changeAddressIndex,
  );
  const changeKey = masterKey.derivePath(changePath);
  const changePayment =
    changeOutputType === 'legacy'
      ? bitcoin.payments.p2pkh({pubkey: changeKey.publicKey, network: bitcoinNetwork})
      : changeOutputType === 'p2sh-segwit'
        ? bitcoin.payments.p2sh({
            redeem: bitcoin.payments.p2wpkh({pubkey: changeKey.publicKey, network: bitcoinNetwork}),
            network: bitcoinNetwork,
          })
        : bitcoin.payments.p2wpkh({pubkey: changeKey.publicKey, network: bitcoinNetwork});

  if (!changePayment.address || !changePayment.output) {
    throw new Error('Unable to derive AUS change address');
  }

  const changeOutputSize = outputVbytes(changePayment.output.length);
  const sorted = [...utxos].sort((a, b) => b.value - a.value);
  const selected: SpendableUtxo[] = [];
  let selectedTotal = 0;
  let fee = 0;
  let change = 0;
  let found = false;

  for (const utxo of sorted) {
    if (!Number.isSafeInteger(utxo.value) || utxo.value <= 0) {
      throw new Error('UTXO has an invalid value');
    }
    if (!Number.isSafeInteger(utxo.vout) || utxo.vout < 0 || !/^[0-9a-f]{64}$/i.test(utxo.txid)) {
      throw new Error('UTXO outpoint is invalid');
    }
    if (utxo.outputType === 'bech32m') {
      throw new Error('Taproot spending is not enabled until BIP86 signing is independently verified');
    }

    selected.push(utxo);
    selectedTotal += utxo.value;

    const inputSize = selected.reduce((total, input) => {
      const size = INPUT_VBYTES[input.outputType];
      if (size === undefined) throw new Error('Unsupported transaction input type');
      return total + size;
    }, 0);
    const noChangeFee = Math.ceil((10 + inputSize + recipientOutputSize) * feeRateSatsPerVbyte);
    const withChangeFee = Math.ceil(
      (10 + inputSize + recipientOutputSize + changeOutputSize) * feeRateSatsPerVbyte,
    );

    if (selectedTotal >= recipientTotal + withChangeFee + 546) {
      fee = withChangeFee;
      change = selectedTotal - recipientTotal - fee;
      found = true;
      break;
    }
    if (selectedTotal >= recipientTotal + noChangeFee) {
      fee = selectedTotal - recipientTotal;
      change = 0;
      found = true;
      break;
    }
  }

  if (!found) throw new Error('Insufficient funds for amount and estimated network fee');

  const psbt = new bitcoin.Psbt({network: bitcoinNetwork});
  psbt.setVersion(2);

  for (const utxo of selected) {
    const path = getAustraliaCashDerivationPath(
      network,
      utxo.outputType,
      utxo.internal,
      utxo.index,
    );
    const child = masterKey.derivePath(path);
    const derivedAddress =
      utxo.outputType === 'legacy'
        ? bitcoin.payments.p2pkh({pubkey: child.publicKey, network: bitcoinNetwork}).address
        : utxo.outputType === 'p2sh-segwit'
          ? bitcoin.payments.p2sh({
              redeem: bitcoin.payments.p2wpkh({pubkey: child.publicKey, network: bitcoinNetwork}),
              network: bitcoinNetwork,
            }).address
          : bitcoin.payments.p2wpkh({pubkey: child.publicKey, network: bitcoinNetwork}).address;

    if (derivedAddress !== utxo.address) {
      throw new Error('UTXO address does not match the supplied wallet derivation path');
    }

    const expectedScript = bitcoin.address.toOutputScript(derivedAddress!, bitcoinNetwork);
    const claimedScript = Buffer.from(utxo.scriptPubKey, 'hex');
    if (!expectedScript.equals(claimedScript)) {
      throw new Error('UTXO script does not match the derived wallet address');
    }

    const rawPreviousTransaction = await backend.getRawTransaction(utxo.txid);
    const previousTransaction = bitcoin.Transaction.fromHex(rawPreviousTransaction);
    if (previousTransaction.getId() !== utxo.txid.toLowerCase()) {
      throw new Error('Previous transaction hash does not match the UTXO');
    }
    const previousOutput = previousTransaction.outs[utxo.vout];
    if (!previousOutput) throw new Error('UTXO output index does not exist');
    if (previousOutput.value !== utxo.value || !previousOutput.script.equals(expectedScript)) {
      throw new Error('UTXO value or script failed previous-transaction verification');
    }

    const input: any = {
      hash: utxo.txid,
      index: utxo.vout,
      sequence: 0xfffffffd,
      nonWitnessUtxo: Buffer.from(rawPreviousTransaction, 'hex'),
    };

    if (utxo.outputType !== 'legacy') {
      input.witnessUtxo = {
        script: previousOutput.script,
        value: previousOutput.value,
      };
    }
    if (utxo.outputType === 'p2sh-segwit') {
      const redeem = bitcoin.payments.p2wpkh({
        pubkey: child.publicKey,
        network: bitcoinNetwork,
      }).output;
      if (!redeem) throw new Error('Unable to build wrapped SegWit redeem script');
      input.redeemScript = redeem;
    }

    psbt.addInput(input);
  }

  for (const recipient of recipients) {
    psbt.addOutput({address: recipient.address, value: recipient.value});
  }
  if (change >= 546) {
    psbt.addOutput({address: changePayment.address, value: change});
  } else if (change > 0) {
    fee += change;
    change = 0;
  }

  for (let index = 0; index < selected.length; index++) {
    const utxo = selected[index];
    const path = getAustraliaCashDerivationPath(
      network,
      utxo.outputType,
      utxo.internal,
      utxo.index,
    );
    psbt.signInput(index, masterKey.derivePath(path));
  }

  if (!psbt.validateSignaturesOfAllInputs((publicKey, messageHash, signature) =>
    ecc.verify(messageHash, publicKey, signature),
  )) {
    throw new Error('One or more transaction signatures failed verification');
  }
  psbt.finalizeAllInputs();

  const transaction = psbt.extractTransaction();
  return {
    hex: transaction.toHex(),
    txid: transaction.getId(),
    fee,
    change,
    inputCount: selected.length,
  };
}
