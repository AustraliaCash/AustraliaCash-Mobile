import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import QRCode from 'react-native-qrcode-svg';

import {ElectrumTcpBackend} from '../../backend/ElectrumTcpBackend';
import type {WalletBackend} from '../../backend/WalletBackend';
import type {AustraliaCashOutputType} from '../../utils/derivation';
import {AUSTRALIACASH_GENESIS_HASH} from '../../utils/australiacash';
import {AustraliaCashWalletService, WalletSummary} from '../../wallet/WalletService';
import {
  completeWalletSetup,
  createWalletMnemonic,
  deleteStoredWallet,
  getStoredWalletMnemonic,
  getStoredWalletPassphrase,
  hasCompletedWalletSetup,
  hasStoredWalletMnemonic,
  restoreWalletMnemonic,
  deriveStoredWalletAddress,
} from '../../wallet/WalletVault';
import {getItem, setItem} from '../../utils/keychain';

type NetworkName = 'mainnet' | 'testnet';
type ScreenMode = 'loading' | 'welcome' | 'backup' | 'restore' | 'wallet';

const outputTypeKey = (network: NetworkName) => `AUS_${network}_OUTPUT_TYPE`;
const parseElectrumEndpoint = (value: string): {host: string; port: number} => {
  const match = value.trim().match(/^([a-zA-Z0-9.-]+):(\d{1,5})$/);
  if (!match) {
    throw new Error('Enter Electrum as hostname:port, for example electrum.example.com:50002');
  }
  const port = Number(match[2]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Electrum TLS port must be between 1 and 65535');
  }
  return {host: match[1], port};
};

const formatAUS = (satoshis: number): string =>
  (satoshis / 100000000).toFixed(8);

const parseAUS = (value: string): number => {
  const normalized = value.trim();
  if (!/^\d+(?:\.\d{1,8})?$/.test(normalized)) {
    throw new Error('Enter an amount with up to 8 decimal places');
  }
  const [whole, fraction = ''] = normalized.split('.');
  const satoshis = BigInt(whole) * 100000000n + BigInt(fraction.padEnd(8, '0') || '0');
  if (satoshis <= 0n || satoshis > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Amount is outside the supported range');
  }
  return Number(satoshis);
};

const shortHash = (value: string) =>
  value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;

const AustraliaCashWalletScreen: React.FC = () => {
  const [mode, setMode] = useState<ScreenMode>('loading');
  const [activeTab, setActiveTab] = useState<'home' | 'activity' | 'settings' | 'send' | 'receive'>('home');
  const [network] = useState<NetworkName>('mainnet');
  const [outputType, setOutputType] = useState<AustraliaCashOutputType>('bech32');
  const [phrase, setPhrase] = useState('');
  const [bip39Passphrase, setBip39Passphrase] = useState('');
  const [recoveryInput, setRecoveryInput] = useState('');
  const [address, setAddress] = useState('');
  const [balance, setBalance] = useState({confirmed: 0, unconfirmed: 0});
  const [history, setHistory] = useState<WalletSummary['history']>([]);
  const [tipHeight, setTipHeight] = useState<number | null>(null);
  const [serverVersion, setServerVersion] = useState('');
  const [sendAddress, setSendAddress] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [backend, setBackend] = useState<WalletBackend | null>(null);
  const backendRef = useRef<WalletBackend | null>(null);
  const [walletService, setWalletService] = useState<AustraliaCashWalletService | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Connecting securely');

  const loadSummary = useCallback(async (service: AustraliaCashWalletService) => {
    const summary = await service.getWalletSummary();
    const receiveAddress = await service.getNewReceiveAddress();
    setBalance(summary.balance);
    setHistory(summary.history);
    setAddress(receiveAddress);
    return summary;
  }, []);

  const connectBackend = useCallback(async () => {
    if (backendRef.current) return;
    setBusy(true);
    setError('');
    let nextBackend: WalletBackend | null = null;
    try {
      const electrum = new ElectrumTcpBackend('207.148.87.64', 50002, 'mainnet');
      nextBackend = electrum;
      await electrum.connect();
      const version = await electrum.getServerVersion();
      const genesisHash = await electrum.getGenesisHash();
      if (genesisHash !== AUSTRALIACASH_GENESIS_HASH.mainnet) {
        throw new Error('The AustraliaCash server returned an unexpected blockchain identity');
      }
      const tip = await electrum.getTipHeight();
      const service = new AustraliaCashWalletService(electrum, 'mainnet', outputType);
      await loadSummary(service);
      backendRef.current = electrum;
      setBackend(electrum);
      setWalletService(service);
      setServerVersion(Array.isArray(version) ? String(version[0]) : 'Electrum');
      setTipHeight(tip);
      setStatus('Securely connected');
    } catch (e) {
      nextBackend?.close?.();
      setError(e instanceof Error ? e.message : String(e));
      setStatus('Reconnecting');
    } finally {
      setBusy(false);
    }
  }, [outputType, loadSummary]);

  const refreshWallet = useCallback(async () => {
    if (!walletService || !backend) return;
    setBusy(true);
    setError('');
    try {
      const [tip] = await Promise.all([
        backend.getTipHeight(),
        loadSummary(walletService),
      ]);
      setTipHeight(tip);
      setStatus('Connected');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus('Refresh failed');
    } finally {
      setBusy(false);
    }
  }, [walletService, backend, loadSummary]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const savedOutputTypeValue = await getItem(outputTypeKey('mainnet'));
        const selectedOutputType: AustraliaCashOutputType =
          savedOutputTypeValue === 'legacy' || savedOutputTypeValue === 'p2sh-segwit' || savedOutputTypeValue === 'bech32m'
            ? savedOutputTypeValue
            : 'bech32';
        const hasWallet = await hasStoredWalletMnemonic();
        if (!active) return;
        setOutputType(selectedOutputType);
        if (!hasWallet) {
          setMode('welcome');
          return;
        }
        const setupComplete = await hasCompletedWalletSetup();
        if (!setupComplete) {
          setPhrase(await getStoredWalletMnemonic());
          setBip39Passphrase(await getStoredWalletPassphrase());
          setMode('backup');
          return;
        }
        const firstAddress = await deriveStoredWalletAddress('mainnet', selectedOutputType, false, 0);
        if (!active) return;
        setAddress(firstAddress.address);
        setMode('wallet');
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : String(e));
          setMode('welcome');
        }
      }
    };
    initialize();
    return () => {
      active = false;
      backendRef.current?.close?.();
      backendRef.current = null;
    };
  }, []);

  // Connect to the AustraliaCash ElectrumX TLS endpoint automatically.
  // Retry in the background until the verified mainnet backend is available.
  useEffect(() => {
    if (mode !== 'wallet' || backend) return;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      await connectBackend();
      if (active && !backendRef.current) {
        retryTimer = setTimeout(attempt, 15000);
      }
    };
    attempt().catch(() => undefined);
    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [mode, backend, connectBackend]);

  const beginCreate = async () => {
    setBusy(true);
    setError('');
    try {
      const newPhrase = await createWalletMnemonic(bip39Passphrase);
      setPhrase(newPhrase);
      setMode('backup');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const finishBackup = async () => {
    setBusy(true);
    try {
      await completeWalletSetup();
      setBip39Passphrase('');
      const firstAddress = await deriveStoredWalletAddress(network, outputType, false, 0);
      setAddress(firstAddress.address);
      setMode('wallet');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    setError('');
    try {
      await restoreWalletMnemonic(recoveryInput, bip39Passphrase);
      await completeWalletSetup();
      setRecoveryInput('');
      setBip39Passphrase('');
      const firstAddress = await deriveStoredWalletAddress(network, outputType, false, 0);
      setAddress(firstAddress.address);
      setMode('wallet');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const changeOutputType = async (nextOutputType: AustraliaCashOutputType) => {
    setOutputType(nextOutputType);
    await setItem(outputTypeKey(network), nextOutputType);
    if (!backend) {
      try {
        const nextAddress = await deriveStoredWalletAddress(network, nextOutputType, false, 0);
        setAddress(nextAddress.address);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }
    setBusy(true);
    try {
      const service = new AustraliaCashWalletService(backend, network, nextOutputType);
      await loadSummary(service);
      setWalletService(service);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const newReceiveAddress = async () => {
    if (!walletService) return;
    setBusy(true);
    try {
      setAddress(await walletService.getNewReceiveAddress());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const broadcastPrepared = async (signed: Awaited<ReturnType<AustraliaCashWalletService['prepareSend']>>) => {
    if (!walletService) return;
    setBusy(true);
    setError('');
    try {
      const txid = await walletService.broadcastPreparedTransaction(signed);
      Alert.alert('Transaction broadcast', `Transaction ID:\\n${txid}`);
      setSendAddress('');
      setSendAmount('');
      await refreshWallet();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!walletService) return;
    setBusy(true);
    setError('');
    try {
      const value = parseAUS(sendAmount);
      const signed = await walletService.prepareSend([{address: sendAddress.trim(), value}]);
      const isMainnet = network === 'mainnet';
      Alert.alert(
        isMainnet ? 'Review MAINNET transaction' : 'Review AUS transaction',
        `Network: ${network.toUpperCase()}
Recipient: ${sendAddress.trim()}
Amount: ${formatAUS(value)} AUS
Fee: ${formatAUS(signed.fee)} AUS
Change: ${formatAUS(signed.change)} AUS
Inputs: ${signed.inputCount}

${isMainnet ? 'This will broadcast a real AUS transaction. It cannot be reversed.' : 'Verify the recipient and amount before broadcasting.'}`,
        [
          {text: 'Cancel', style: 'cancel'},
          {
            text: isMainnet ? 'Broadcast real AUS' : 'Broadcast',
            style: 'destructive',
            onPress: () => {
              broadcastPrepared(signed).catch(() => undefined);
            },
          },
        ],
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const deleteWallet = () => {
    Alert.alert(
      'Delete this wallet?',
      'This removes the recovery phrase from this device. Continue only if you have safely backed it up and can restore it.',
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Delete wallet',
          style: 'destructive',
          onPress: () => {
            (async () => {
              setBusy(true);
              try {
                backendRef.current?.close?.();
                backendRef.current = null;
                setBackend(null);
                setWalletService(null);
                await deleteStoredWallet();
                setAddress('');
                setPhrase('');
                setBip39Passphrase('');
                setRecoveryInput('');
                setBalance({confirmed: 0, unconfirmed: 0});
                setHistory([]);
                setTipHeight(null);
                setMode('welcome');
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            })().catch(() => undefined);
          },
        },
      ],
    );
  };

  const copyAddress = () => {
    if (address) {
      Clipboard.setString(address);
      Alert.alert('Copied', 'Receive address copied to clipboard.');
    }
  };

  const renderButton = (label: string, onPress: () => void, disabled = false) => (
    <TouchableOpacity
      accessibilityRole="button"
      disabled={disabled || busy}
      onPress={onPress}
      style={[styles.button, (disabled || busy) && styles.buttonDisabled]}>
      <Text style={styles.buttonText}>{label}</Text>
    </TouchableOpacity>
  );

  if (mode === 'loading') {
    return <View style={styles.center}><ActivityIndicator color="#f5b942" /></View>;
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.brand}>AUSTRALIACASH</Text>
      <Text style={styles.subtitle}>Self-custody mobile wallet</Text>

      {mode === 'welcome' && (
        <View style={styles.panel}>
          <Text style={styles.heading}>Your AUS wallet</Text>
          <Text style={styles.body}>Create a new 12-word recovery phrase or restore an existing BIP39 wallet. Your recovery phrase is stored in the device Keychain/Keystore.</Text>
          <TextInput
            value={bip39Passphrase}
            onChangeText={setBip39Passphrase}
            placeholder="Optional BIP39 passphrase"
            placeholderTextColor="#7f8792"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            style={styles.input}
          />
          {renderButton('Create new wallet', beginCreate)}
          <TouchableOpacity onPress={() => setMode('restore')} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>I already have a recovery phrase</Text>
          </TouchableOpacity>
        </View>
      )}

      {mode === 'backup' && (
        <View style={styles.panel}>
          <Text style={styles.heading}>Write down your recovery phrase</Text>
          <Text style={styles.warning}>Anyone with these words can spend your AUS. Never share them or enter them into a website.</Text>
          {bip39Passphrase.length > 0 ? (
            <Text style={styles.warning}>BIP39 passphrase (also required to restore): {bip39Passphrase}. Record it separately and exactly.</Text>
          ) : null}
          <View style={styles.words}>
            {phrase.split(' ').map((word, index) => (
              <View key={index} style={styles.word}>
                <Text style={styles.wordNumber}>{index + 1}</Text>
                <Text style={styles.wordText}>{word}</Text>
              </View>
            ))}
          </View>
          {renderButton('I have safely backed up these words', finishBackup)}
        </View>
      )}

      {mode === 'restore' && (
        <View style={styles.panel}>
          <Text style={styles.heading}>Restore wallet</Text>
          <Text style={styles.body}>Enter your BIP39 recovery phrase. The app validates the phrase checksum before storing it securely.</Text>
          <TextInput
            value={recoveryInput}
            onChangeText={setRecoveryInput}
            placeholder="Enter recovery words separated by spaces"
            placeholderTextColor="#7f8792"
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, styles.recoveryInput]}
          />
          <TextInput
            value={bip39Passphrase}
            onChangeText={setBip39Passphrase}
            placeholder="Optional BIP39 passphrase"
            placeholderTextColor="#7f8792"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            style={styles.input}
          />
          {renderButton('Restore wallet', restore, recoveryInput.trim().length === 0)}
          <TouchableOpacity onPress={() => setMode('welcome')} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>Back</Text>
          </TouchableOpacity>
        </View>
      )}

      {mode === 'wallet' && (
        <View style={styles.walletShell}>
          <View style={styles.topBar}>
            <View>
              <Text style={styles.brand}>AUSTRALIACASH</Text>
              <Text style={styles.subtitle}>Your money. Your control.</Text>
            </View>
            <View style={styles.networkPill}>
              <View style={styles.onlineDot} />
              <Text style={styles.networkText}>AUS MAINNET</Text>
            </View>
          </View>

          {activeTab === 'home' && (
            <>
              <View style={styles.heroCard}>
                <Text style={styles.heroEyebrow}>TOTAL BALANCE</Text>
                <Text style={styles.heroBalance}>{walletService ? formatAUS(balance.confirmed + balance.unconfirmed) : '—'}</Text>
                <Text style={styles.heroCurrency}>AUS</Text>
                <View style={styles.heroDivider} />
                <View style={styles.balanceDetails}>
                  <View>
                    <Text style={styles.detailLabel}>AVAILABLE</Text>
                    <Text style={styles.detailValue}>{formatAUS(balance.confirmed)} AUS</Text>
                  </View>
                  <View>
                    <Text style={styles.detailLabel}>PENDING</Text>
                    <Text style={styles.detailValue}>{formatAUS(balance.unconfirmed)} AUS</Text>
                  </View>
                </View>
              </View>

              <View style={styles.actionRow}>
                <TouchableOpacity style={styles.primaryAction} onPress={() => setActiveTab('send')}>
                  <Text style={styles.actionIcon}>↑</Text>
                  <Text style={styles.primaryActionText}>Send</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondaryAction} onPress={() => setActiveTab('receive')}>
                  <Text style={styles.actionIcon}>↓</Text>
                  <Text style={styles.secondaryActionText}>Receive</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle}>Recent activity</Text>
                <TouchableOpacity onPress={() => setActiveTab('activity')}>
                  <Text style={styles.seeAll}>See all</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.listCard}>
                {history.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyTitle}>Nothing here yet</Text>
                    <Text style={styles.emptyText}>Your AUS transactions will appear here.</Text>
                  </View>
                ) : history.slice(0, 4).map(tx => (
                  <View key={tx.txid} style={styles.activityRow}>
                    <View style={styles.activityIcon}><Text style={styles.activityIconText}>↔</Text></View>
                    <View style={styles.activityInfo}>
                      <Text style={styles.activityTitle}>AUS transaction</Text>
                      <Text style={styles.activitySub}>{tx.confirmations > 0 ? `${tx.confirmations} confirmations` : 'Unconfirmed'} · ${shortHash(tx.txid)}</Text>
                    </View>
                    <Text style={styles.activityAmount}>View</Text>
                  </View>
                ))}
              </View>
            </>
          )}

          {activeTab === 'send' && (
            <>
              <Text style={styles.pageTitle}>Send AUS</Text>
              <Text style={styles.pageSubtitle}>Send AustraliaCash to another wallet.</Text>
              <View style={styles.formCard}>
                <Text style={styles.formLabel}>RECIPIENT ADDRESS</Text>
                <TextInput
                  value={sendAddress}
                  onChangeText={setSendAddress}
                  placeholder="Enter AUS address"
                  placeholderTextColor="#748092"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.modernInput}
                />
                <Text style={styles.formLabel}>AMOUNT</Text>
                <View style={styles.amountInputWrap}>
                  <TextInput
                    value={sendAmount}
                    onChangeText={setSendAmount}
                    placeholder="0.00000000"
                    placeholderTextColor="#748092"
                    keyboardType="decimal-pad"
                    style={styles.amountInput}
                  />
                  <Text style={styles.amountCurrency}>AUS</Text>
                </View>
                <Text style={styles.availableText}>Available: {formatAUS(balance.confirmed)} AUS</Text>
                {renderButton('Review transaction', send, !walletService || outputType === 'bech32m' || !sendAddress.trim() || !sendAmount.trim())}
                <Text style={styles.warning}>{outputType === 'bech32m' ? 'Taproot spending is not yet enabled. Choose another address type in Settings.' : 'Check the recipient and amount carefully. Mainnet transactions cannot be reversed.'}</Text>
              </View>
            </>
          )}

          {activeTab === 'receive' && (
            <>
              <Text style={styles.pageTitle}>Receive AUS</Text>
              <Text style={styles.pageSubtitle}>Share this address to receive AustraliaCash.</Text>
              <View style={styles.receiveCard}>
                <View style={styles.qrWrap}>
                  {address ? <QRCode value={address} size={204} backgroundColor="#ffffff" color="#090d12" /> : <ActivityIndicator color="#d9a441" />}
                </View>
                <Text style={styles.receiveLabel}>YOUR AUS ADDRESS</Text>
                <Text selectable style={styles.receiveAddress}>{address || 'Preparing address…'}</Text>
                {renderButton('Copy address', copyAddress, !address)}
                <TouchableOpacity onPress={newReceiveAddress} disabled={!walletService || busy} style={styles.newAddressButton}>
                  <Text style={styles.newAddressText}>Generate a new address</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {activeTab === 'activity' && (
            <>
              <View style={styles.activityHeader}>
                <View>
                  <Text style={styles.pageTitle}>Activity</Text>
                  <Text style={styles.pageSubtitle}>Your recent AUS transactions.</Text>
                </View>
                <TouchableOpacity onPress={refreshWallet} disabled={!walletService || busy} style={styles.refreshButton}>
                  <Text style={styles.seeAll}>Refresh</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.listCard}>
                {history.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={styles.emptyTitle}>No transactions yet</Text>
                    <Text style={styles.emptyText}>When you send or receive AUS, activity will show here.</Text>
                  </View>
                ) : history.map(tx => (
                  <View key={tx.txid} style={styles.activityRow}>
                    <View style={styles.activityIcon}><Text style={styles.activityIconText}>↔</Text></View>
                    <View style={styles.activityInfo}>
                      <Text style={styles.activityTitle}>AUS transaction</Text>
                      <Text style={styles.activitySub}>{tx.confirmations > 0 ? `${tx.confirmations} confirmations` : 'Unconfirmed'}</Text>
                      <Text style={styles.activityHash}>{tx.txid}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </>
          )}

          {activeTab === 'settings' && (
            <>
              <Text style={styles.pageTitle}>Settings</Text>
              <Text style={styles.pageSubtitle}>Wallet preferences and security.</Text>
              <View style={styles.settingsCard}>
                <Text style={styles.settingsHeading}>Address format</Text>
                <Text style={styles.settingsDescription}>Choose the address type used for new receive addresses.</Text>
                {([
                  ['bech32', 'Native SegWit', 'Recommended · AUS1 addresses'],
                  ['legacy', 'Legacy', 'Traditional address format'],
                  ['p2sh-segwit', 'Wrapped SegWit', 'Compatibility format'],
                ] as [AustraliaCashOutputType, string, string][]).map(([value, title, description]) => (
                  <TouchableOpacity key={value} onPress={() => changeOutputType(value)} style={styles.settingOption}>
                    <View style={styles.settingCopy}>
                      <Text style={styles.settingTitle}>{title}</Text>
                      <Text style={styles.settingDescription}>{description}</Text>
                    </View>
                    <View style={[styles.radioOuter, outputType === value && styles.radioSelected]}>
                      {outputType === value ? <View style={styles.radioInner} /> : null}
                    </View>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.settingsCard}>
                <Text style={styles.settingsHeading}>Network</Text>
                <View style={styles.networkStatusRow}>
                  <View style={styles.onlineDot} />
                  <Text style={styles.settingTitle}>AustraliaCash Mainnet</Text>
                  <Text style={styles.networkStatus}>{backend ? 'Connected' : 'Connecting'}</Text>
                </View>
                <Text style={styles.settingDescription}>Secure network connection is managed automatically.</Text>
                {tipHeight !== null ? <Text style={styles.settingDescription}>Block height: {tipHeight.toLocaleString()}</Text> : null}
              </View>
              <View style={styles.settingsCard}>
                <Text style={styles.settingsHeading}>Wallet security</Text>
                <Text style={styles.settingsDescription}>Keep your recovery phrase somewhere safe. Anyone with it can access your funds.</Text>
                <TouchableOpacity onPress={deleteWallet} style={styles.deleteButton}>
                  <Text style={styles.dangerText}>Delete wallet from this device</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          <View style={styles.bottomTabs}>
            {([
              ['home', '⌂', 'Home'],
              ['activity', '↔', 'Activity'],
              ['settings', '⚙', 'Settings'],
            ] as ['home' | 'activity' | 'settings', string, string][]).map(([tab, symbol, label]) => (
              <TouchableOpacity key={tab} onPress={() => setActiveTab(tab)} style={styles.bottomTab}>
                <Text style={[styles.bottomTabIcon, activeTab === tab && styles.bottomTabActive]}>{symbol}</Text>
                <Text style={[styles.bottomTabLabel, activeTab === tab && styles.bottomTabActive]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.footer}>AustraliaCash · Self-custody wallet</Text>
        </View>
      )}

      {!!error && <Text style={styles.error}>{error}</Text>}
      {busy && <ActivityIndicator style={styles.spinner} color="#f5b942" />}
      <Text style={styles.footer}>Experimental port · Not audited · Do not use real funds</Text>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#090d12'},
  content: {padding: 20, paddingTop: 58, paddingBottom: 50},
  center: {flex: 1, backgroundColor: '#090d12', alignItems: 'center', justifyContent: 'center'},
  brand: {color: '#f5b942', fontSize: 24, fontWeight: '900', letterSpacing: 2},
  subtitle: {color: '#aab2bd', fontSize: 14, marginTop: 5, marginBottom: 24},
  panel: {backgroundColor: '#151c25', borderRadius: 14, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: '#273241'},
  heading: {color: '#fff', fontSize: 19, fontWeight: '700', marginBottom: 12},
  body: {color: '#c0c8d2', fontSize: 14, lineHeight: 21, marginBottom: 16},
  warning: {color: '#f2c46d', fontSize: 13, lineHeight: 19, marginVertical: 12},
  button: {backgroundColor: '#d99c2b', paddingVertical: 13, paddingHorizontal: 16, borderRadius: 9, alignItems: 'center', justifyContent: 'center', flex: 1, marginTop: 10, marginHorizontal: 3},
  buttonDisabled: {opacity: 0.4},
  buttonText: {color: '#10151b', fontWeight: '800', fontSize: 14},
  secondaryButton: {padding: 13, alignItems: 'center'},
  secondaryButtonText: {color: '#e6b550', fontWeight: '600'},
  dangerText: {color: '#ff8a80', fontWeight: '600'},
  words: {flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginVertical: 10},
  word: {width: '31%', flexDirection: 'row', alignItems: 'center', backgroundColor: '#202b38', padding: 9, borderRadius: 7, marginBottom: 7},
  wordNumber: {color: '#8793a1', width: 20, fontSize: 11},
  wordText: {color: '#fff', fontSize: 13, fontWeight: '700'},
  input: {backgroundColor: '#0d131b', borderWidth: 1, borderColor: '#334154', color: '#fff', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 12, marginVertical: 6},
  recoveryInput: {minHeight: 120, textAlignVertical: 'top'},
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  networkPill: {backgroundColor: '#263443', borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5},
  networkText: {color: '#f5c15c', fontSize: 11, fontWeight: '800'},
  networkButtons: {flexDirection: 'row', gap: 7, marginBottom: 16},
  networkButton: {paddingVertical: 7, paddingHorizontal: 10, borderRadius: 7, backgroundColor: '#202b38'},
  networkButtonSelected: {backgroundColor: '#71511c'},
  networkButtonText: {color: '#e4e9ef', fontSize: 12, textTransform: 'capitalize'},
  label: {color: '#9aa6b4', fontSize: 12, textTransform: 'uppercase', marginTop: 10, marginBottom: 6, letterSpacing: 1},
  qrWrap: {alignSelf: 'center', backgroundColor: '#fff', padding: 12, borderRadius: 10, marginVertical: 10},
  address: {color: '#fff', fontSize: 13, lineHeight: 20, backgroundColor: '#0d131b', borderRadius: 8, padding: 10},
  balance: {color: '#fff', fontSize: 28, fontWeight: '800'},
  muted: {color: '#8d9aa8', fontSize: 12, lineHeight: 18, marginTop: 6},
  transaction: {paddingVertical: 10, borderTopWidth: 1, borderTopColor: '#293442'},
  transactionHash: {color: '#e9edf2', fontSize: 14, fontWeight: '600'},
  error: {color: '#ff8a80', backgroundColor: '#3b1e22', borderRadius: 8, padding: 12, marginVertical: 8},
  spinner: {marginVertical: 12},
  footer: {color: '#6d7885', fontSize: 11, textAlign: 'center', marginTop: 14},
});

export default AustraliaCashWalletScreen;
