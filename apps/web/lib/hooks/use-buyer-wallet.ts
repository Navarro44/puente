'use client';

/**
 * useBuyerWallet — client-side gate for buyer actions.
 *
 * Resolves the connected MetaMask account against the buyer wallet registered
 * to the user's organization in org_wallets (passed down from the server
 * component that rendered the page).
 *
 * This is a UX affordance only: it decides whether a button is enabled and what
 * to tell the user. The authoritative check is repeated server-side inside every
 * prepare* action — see lib/actions/buyer-actions.ts.
 */

import { useAccount, useConnect, useSwitchChain } from 'wagmi';
import { baseSepolia } from 'wagmi/chains';
import { walletMismatchMessage } from '../buyer-tx';

export type BuyerWalletStatus =
  | 'disconnected'
  | 'no-registered-wallet'
  | 'mismatch'
  | 'wrong-chain'
  | 'ready';

export interface BuyerWalletState {
  status: BuyerWalletStatus;
  /** Connected account, lowercased. Null when disconnected. */
  address: string | null;
  /** True only when the connected account may sign buyer actions. */
  canSign: boolean;
  /** Human-readable explanation when canSign is false. */
  message: string | null;
  connect: () => void;
  switchToBaseSepolia: () => void;
  isConnecting: boolean;
}

export function useBuyerWallet(registeredWallet: string | null): BuyerWalletState {
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { switchChain } = useSwitchChain();

  const connected = address ? address.toLowerCase() : null;
  const registered = registeredWallet ? registeredWallet.toLowerCase() : null;

  const doConnect = () => {
    const injected = connectors.find((c) => c.id === 'injected') ?? connectors[0];
    if (injected) connect({ connector: injected });
  };
  const doSwitch = () => switchChain({ chainId: baseSepolia.id });

  const base = {
    address: connected,
    connect: doConnect,
    switchToBaseSepolia: doSwitch,
    isConnecting: isPending,
  };

  if (!isConnected || !connected) {
    return {
      ...base,
      status: 'disconnected',
      canSign: false,
      message: 'Connect your wallet to sign this action.',
    };
  }

  if (!registered) {
    return {
      ...base,
      status: 'no-registered-wallet',
      canSign: false,
      message:
        'This organization has no buyer wallet registered. Add one in /settings/wallets before signing.',
    };
  }

  if (connected !== registered) {
    return {
      ...base,
      status: 'mismatch',
      canSign: false,
      message: walletMismatchMessage(connected),
    };
  }

  if (chainId !== baseSepolia.id) {
    return {
      ...base,
      status: 'wrong-chain',
      canSign: false,
      message: 'Wrong network. Switch to Base Sepolia to continue.',
    };
  }

  return { ...base, status: 'ready', canSign: true, message: null };
}
