'use server';

/**
 * Wallet-signed buyer actions (Phase 2).
 *
 * Each buyer action is split in two halves:
 *
 *   prepare*  — authenticates the user, enforces policy (registered buyer
 *               wallet, sanctions screening), and returns the transaction(s)
 *               the browser wallet should sign. It NEVER signs and NEVER
 *               submits. No database writes happen here, so a user who rejects
 *               the MetaMask prompt leaves zero half-state behind.
 *
 *   record*   — called after the wallet has submitted and the receipt has
 *               confirmed. Re-reads the receipt server-side (the client is not
 *               trusted for outcomes), then mirrors the result into Supabase.
 *
 * The chain remains the source of truth (CLAUDE.md §3). These writes are the
 * same fast-read mirror the indexer maintains; every record* write is shaped to
 * be idempotent with the indexer's handlers so whichever lands second is a
 * no-op rather than a conflict.
 *
 * Only BUYER actions live here. Supplier actions remain server-signed for now
 * (P2-3b); oracle and arbitrator stay server-signed by design.
 */

import { parseEventLogs, keccak256, stringToBytes, type Address, type Hex } from 'viem';
import { EscrowAbi, EscrowFactoryAbi } from '@puente/shared';
import { MockSanctionsScreeningProvider } from '@puente/shared/mocks';
import { createSupabaseServerClient } from '../supabase/server';
import { getServiceClient } from '../supabase/service';
import { publicClient } from '../chain';
import { deployment } from '../deployments';
import { walletMismatchMessage, type PrepareResult, type RecordResult } from '../buyer-tx';

const FACTORY_ADDR = deployment.EscrowFactory.proxy as Address;
const ESCROW_ADDR = deployment.Escrow.address as Address;
const USDC_ADDR = deployment.usdcAddress as Address;

const BL_VERIFIED_TYPE = keccak256(stringToBytes('BL_VERIFIED'));
const RECEIPT_CONFIRMED_TYPE = keccak256(stringToBytes('RECEIPT_CONFIRMED'));

const FX_RATE = '0.053';
const FX_SOURCE_CURRENCY = 'MXN';

// ── Auth + wallet guard ──────────────────────────────────────────────────────

interface BuyerContext {
  userId: string;
  orgId: string;
  orgName: string;
  orgCountry: string;
  wallet: string;
}

/**
 * Resolve the signed-in user and assert that `connectedAddress` is the buyer
 * wallet registered to their organization in org_wallets.
 *
 * This mirrors the client-side gate. It is repeated here because the client
 * check is a UX affordance, not a security boundary — a prepared transaction
 * must never be handed out for a wallet the org does not control.
 */
async function requireBuyerWallet(
  connectedAddress: string,
): Promise<{ ok: true; ctx: BuyerContext } | { ok: false; error: string }> {
  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'Not signed in.' };

  const connected = (connectedAddress ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(connected)) {
    return { ok: false, error: 'No wallet connected.' };
  }

  const db = getServiceClient();
  const { data: profile } = await db
    .from('users')
    .select('organization_id, organization:organizations(name, country)')
    .eq('id', user.id)
    .maybeSingle();
  if (!profile) return { ok: false, error: 'Complete onboarding first.' };

  const { data: registered } = await db
    .from('org_wallets')
    .select('wallet_address')
    .eq('organization_id', profile.organization_id)
    .eq('role', 'buyer')
    .eq('wallet_address', connected)
    .maybeSingle();

  if (!registered) return { ok: false, error: walletMismatchMessage(connected) };

  // Supabase types a to-one embed as an array; normalise defensively.
  const orgRel = profile.organization as unknown as
    | { name: string; country: string }
    | { name: string; country: string }[]
    | null;
  const org = Array.isArray(orgRel) ? orgRel[0] : orgRel;

  return {
    ok: true,
    ctx: {
      userId: user.id,
      orgId: profile.organization_id as string,
      orgName: org?.name ?? '',
      orgCountry: org?.country ?? '',
      wallet: connected,
    },
  };
}

async function screenParty(name: string, walletAddress: string, country: string): Promise<string | null> {
  const sanctions = new MockSanctionsScreeningProvider();
  const result = await sanctions.screen({ name, walletAddress, country });
  if (result.cleared) return null;
  const match = result.matches[0];
  return `Sanctions match for "${name}": ${match?.list} — ${match?.detail}`;
}

/** Fetch a confirmed receipt and reject anything that did not succeed on-chain. */
async function requireSuccessfulReceipt(hash: Hex) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${hash} reverted on-chain.`);
  }
  return receipt;
}

// ── 1. createEscrow ──────────────────────────────────────────────────────────

export async function prepareCreateEscrow(input: {
  connectedAddress: string;
  supplierId: string;
  amountUsdc: string;
  tranche1Pct: number;
}): Promise<PrepareResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  const db = getServiceClient();
  const { data: supplier } = await db
    .from('suppliers')
    .select('id, legal_name, wallet_address, registration_country')
    .eq('id', input.supplierId)
    .eq('buyer_organization_id', ctx.orgId)
    .maybeSingle();
  if (!supplier) return { ok: false, error: 'Supplier not found for this organization.' };

  // Sanctions screening on both parties before any escrow can be created.
  const buyerHit = await screenParty(ctx.orgName, ctx.wallet, ctx.orgCountry);
  if (buyerHit) return { ok: false, error: buyerHit };
  const supplierHit = await screenParty(
    supplier.legal_name,
    supplier.wallet_address,
    supplier.registration_country,
  );
  if (supplierHit) return { ok: false, error: supplierHit };

  const amount = parseFloat(input.amountUsdc);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Enter a valid USDC amount.' };
  }
  const amountAtomic = BigInt(Math.round(amount * 1_000_000));

  const tranche1 = Number(input.tranche1Pct) || 30;
  if (tranche1 < 1 || tranche1 > 99) {
    return { ok: false, error: 'Tranche 1 percentage must be between 1 and 99.' };
  }

  return {
    ok: true,
    steps: [
      {
        kind: 'createEscrow',
        address: FACTORY_ADDR,
        supplier: supplier.wallet_address as Address,
        amount: amountAtomic.toString(),
        milestones: [
          { milestoneType: BL_VERIFIED_TYPE, pct: tranche1 },
          { milestoneType: RECEIPT_CONFIRMED_TYPE, pct: 100 - tranche1 },
        ],
        label: 'Create escrow',
      },
    ],
  };
}

/**
 * Mirror a confirmed createEscrow into Supabase.
 *
 * All escrow terms are read back out of the on-chain EscrowCreated event rather
 * than taken from the client, so a tampered client cannot record terms that
 * differ from what the chain accepted.
 */
export async function recordCreateEscrow(input: {
  connectedAddress: string;
  hash: Hex;
}): Promise<RecordResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  try {
    const receipt = await requireSuccessfulReceipt(input.hash);

    const logs = parseEventLogs({
      abi: EscrowFactoryAbi,
      logs: receipt.logs,
      eventName: 'EscrowCreated',
    });
    const args = logs[0]?.args;
    if (!args) return { ok: false, error: 'EscrowCreated event not found in transaction receipt.' };

    if (args.buyer.toLowerCase() !== ctx.wallet) {
      return { ok: false, error: 'Escrow buyer does not match the connected wallet.' };
    }

    const escrowId = args.escrowId.toString();
    const db = getServiceClient();

    const { data: supplier } = await db
      .from('suppliers')
      .select('id')
      .ilike('wallet_address', args.supplier.toLowerCase())
      .eq('buyer_organization_id', ctx.orgId)
      .limit(1)
      .maybeSingle();

    // onConflict escrow_id matches the indexer's upsert, so whichever writer
    // lands second updates rather than collides.
    const { data: txRow, error: txErr } = await db
      .from('transactions')
      .upsert(
        {
          escrow_id: escrowId,
          buyer_organization_id: ctx.orgId,
          supplier_id: supplier?.id ?? null,
          amount: args.amount.toString(),
          fee: args.fee.toString(),
          currency: 'USDC',
          state: 'Created',
          token_address: args.token.toLowerCase(),
          escrow_address: ESCROW_ADDR.toLowerCase(),
          oracle_address: args.oracle.toLowerCase(),
          arbitrator_address: args.arbitrator.toLowerCase(),
          fx_rate_source_currency: FX_SOURCE_CURRENCY,
          fx_rate: FX_RATE,
          creation_tx_hash: input.hash,
        },
        { onConflict: 'escrow_id' },
      )
      .select('id')
      .single();

    if (txErr || !txRow) return { ok: false, error: txErr?.message ?? 'Failed to record transaction.' };

    // Milestone percentages come from the on-chain record, not the form.
    const record = (await publicClient.readContract({
      address: ESCROW_ADDR,
      abi: EscrowAbi,
      functionName: 'getEscrow',
      args: [args.escrowId],
    })) as { milestones: ReadonlyArray<{ milestoneType: string; pct: bigint }> };

    for (let i = 0; i < record.milestones.length; i++) {
      const m = record.milestones[i];
      await db.from('milestones').upsert(
        {
          transaction_id: txRow.id,
          index: i,
          milestone_type: m.milestoneType,
          pct: Number(m.pct),
          state: 'pending',
        },
        { onConflict: 'transaction_id,index' },
      );
    }

    await db.from('audit_events').insert({
      transaction_id: txRow.id,
      event_type: 'escrow_created',
      actor_address: ctx.wallet,
      actor_user_id: ctx.userId,
      onchain_tx_hash: input.hash,
      block_number: receipt.blockNumber.toString(),
      data: { escrow_id: escrowId, amount: args.amount.toString(), fee: args.fee.toString() },
    });

    return { ok: true, transactionId: txRow.id as string };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── 2. approve + fund ────────────────────────────────────────────────────────

/**
 * Two sequential signatures: USDC.approve(Escrow, amount + fee), then
 * Escrow.fund(escrowId). Deliberately not bundled — the buyer sees and approves
 * the spend limit separately from the transfer, matching
 * packages/contracts/scripts/seed-test-transaction.ts steps 2 and 3.
 *
 * The approval is always re-issued rather than conditioned on the current
 * allowance: an extra approve costs negligible gas and keeps the flow a fixed,
 * predictable two prompts even if a previous fund attempt was abandoned midway.
 */
export async function prepareFund(input: {
  connectedAddress: string;
  transactionId: string;
}): Promise<PrepareResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  const db = getServiceClient();
  const { data: tx } = await db
    .from('transactions')
    .select('escrow_id, amount, fee, supplier:suppliers(legal_name, wallet_address, registration_country)')
    .eq('id', input.transactionId)
    .eq('buyer_organization_id', ctx.orgId)
    .maybeSingle();
  if (!tx) return { ok: false, error: 'Transaction not found for this organization.' };

  const supRel = tx.supplier as unknown as
    | { legal_name: string; wallet_address: string; registration_country: string }
    | { legal_name: string; wallet_address: string; registration_country: string }[]
    | null;
  const supplier = Array.isArray(supRel) ? supRel[0] : supRel;

  // Sanctions screening runs immediately before funding (CLAUDE.md §8).
  const buyerHit = await screenParty(ctx.orgName, ctx.wallet, ctx.orgCountry);
  if (buyerHit) return { ok: false, error: buyerHit };
  if (supplier) {
    const supplierHit = await screenParty(
      supplier.legal_name,
      supplier.wallet_address,
      supplier.registration_country,
    );
    if (supplierHit) return { ok: false, error: supplierHit };
  }

  // Read the escrow on-chain so the approval matches exactly what fund() pulls.
  const record = (await publicClient.readContract({
    address: ESCROW_ADDR,
    abi: EscrowAbi,
    functionName: 'getEscrow',
    args: [BigInt(tx.escrow_id)],
  })) as { buyer: string; amount: bigint; fee: bigint };

  if (record.buyer.toLowerCase() !== ctx.wallet) {
    return {
      ok: false,
      error: `This escrow's on-chain buyer is ${record.buyer}. Connect that wallet to fund it.`,
    };
  }

  const total = record.amount + record.fee;

  return {
    ok: true,
    steps: [
      {
        kind: 'usdcApprove',
        address: USDC_ADDR,
        spender: ESCROW_ADDR,
        amount: total.toString(),
        label: 'Approve USDC',
      },
      {
        kind: 'fund',
        address: ESCROW_ADDR,
        escrowId: tx.escrow_id as string,
        label: 'Fund escrow',
      },
    ],
  };
}

export async function recordFunded(input: {
  connectedAddress: string;
  transactionId: string;
  hash: Hex;
}): Promise<RecordResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  try {
    const receipt = await requireSuccessfulReceipt(input.hash);
    const db = getServiceClient();

    const logs = parseEventLogs({ abi: EscrowAbi, logs: receipt.logs, eventName: 'EscrowFunded' });
    const args = logs[0]?.args;
    if (!args) return { ok: false, error: 'EscrowFunded event not found in transaction receipt.' };

    const now = new Date().toISOString();
    await db
      .from('transactions')
      .update({ state: 'Funded', funding_tx_hash: input.hash, funded_at: now, updated_at: now })
      .eq('id', input.transactionId)
      .eq('buyer_organization_id', ctx.orgId);

    await db.from('audit_events').insert({
      transaction_id: input.transactionId,
      event_type: 'escrow_funded',
      actor_address: ctx.wallet,
      actor_user_id: ctx.userId,
      onchain_tx_hash: input.hash,
      block_number: receipt.blockNumber.toString(),
      data: { amount: args.amount.toString(), fee: args.fee.toString() },
    });

    await db.from('audit_events').insert({
      transaction_id: input.transactionId,
      event_type: 'sanctions_screen_cleared',
      actor_user_id: ctx.userId,
      data: { screened_at: now },
    });

    return { ok: true, transactionId: input.transactionId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── 3. confirmReceipt ────────────────────────────────────────────────────────

export async function prepareConfirmReceipt(input: {
  connectedAddress: string;
  transactionId: string;
}): Promise<PrepareResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  const db = getServiceClient();
  const { data: tx } = await db
    .from('transactions')
    .select('escrow_id')
    .eq('id', input.transactionId)
    .eq('buyer_organization_id', ctx.orgId)
    .maybeSingle();
  if (!tx) return { ok: false, error: 'Transaction not found for this organization.' };

  return {
    ok: true,
    steps: [
      {
        kind: 'confirmReceipt',
        address: ESCROW_ADDR,
        escrowId: tx.escrow_id as string,
        label: 'Confirm receipt',
      },
    ],
  };
}

export async function recordReceiptConfirmed(input: {
  connectedAddress: string;
  transactionId: string;
  hash: Hex;
}): Promise<RecordResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  try {
    const receipt = await requireSuccessfulReceipt(input.hash);
    const db = getServiceClient();

    // Released amount comes from the FundsReleased event — authoritative, and
    // correct for any tranche split (not just the default 30/70).
    const logs = parseEventLogs({ abi: EscrowAbi, logs: receipt.logs, eventName: 'FundsReleased' });
    const released = logs[0]?.args?.amount?.toString() ?? null;

    const now = new Date().toISOString();

    await db
      .from('milestones')
      .update({ state: 'released', released_amount: released, release_tx_hash: input.hash, released_at: now })
      .eq('transaction_id', input.transactionId)
      .eq('index', 1);

    await db
      .from('transactions')
      .update({ state: 'Completed', completed_at: now, updated_at: now })
      .eq('id', input.transactionId)
      .eq('buyer_organization_id', ctx.orgId);

    await db.from('audit_events').insert({
      transaction_id: input.transactionId,
      event_type: 'receipt_confirmed',
      actor_address: ctx.wallet,
      actor_user_id: ctx.userId,
      onchain_tx_hash: input.hash,
      block_number: receipt.blockNumber.toString(),
      data: { released_amount: released },
    });

    return { ok: true, transactionId: input.transactionId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── 4. raiseDispute ──────────────────────────────────────────────────────────

export async function prepareRaiseDispute(input: {
  connectedAddress: string;
  transactionId: string;
}): Promise<PrepareResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  const db = getServiceClient();
  const { data: tx } = await db
    .from('transactions')
    .select('escrow_id')
    .eq('id', input.transactionId)
    .eq('buyer_organization_id', ctx.orgId)
    .maybeSingle();
  if (!tx) return { ok: false, error: 'Transaction not found for this organization.' };

  return {
    ok: true,
    steps: [
      {
        kind: 'raiseDispute',
        address: ESCROW_ADDR,
        escrowId: tx.escrow_id as string,
        label: 'Raise dispute',
      },
    ],
  };
}

export async function recordDisputeRaised(input: {
  connectedAddress: string;
  transactionId: string;
  hash: Hex;
  reason: string;
}): Promise<RecordResult> {
  const auth = await requireBuyerWallet(input.connectedAddress);
  if (!auth.ok) return { ok: false, error: auth.error };
  const { ctx } = auth;

  try {
    const receipt = await requireSuccessfulReceipt(input.hash);
    const db = getServiceClient();
    const now = new Date().toISOString();

    // disputes.transaction_id is UNIQUE — upsert keeps a retry idempotent.
    await db
      .from('disputes')
      .upsert(
        {
          transaction_id: input.transactionId,
          raised_by_user_id: ctx.userId,
          state: 'open',
          reason: input.reason,
        },
        { onConflict: 'transaction_id' },
      );

    await db
      .from('transactions')
      .update({ state: 'Disputed', updated_at: now })
      .eq('id', input.transactionId)
      .eq('buyer_organization_id', ctx.orgId);

    await db.from('audit_events').insert({
      transaction_id: input.transactionId,
      event_type: 'dispute_raised',
      actor_address: ctx.wallet,
      actor_user_id: ctx.userId,
      onchain_tx_hash: input.hash,
      block_number: receipt.blockNumber.toString(),
      data: { reason: input.reason },
    });

    return { ok: true, transactionId: input.transactionId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
