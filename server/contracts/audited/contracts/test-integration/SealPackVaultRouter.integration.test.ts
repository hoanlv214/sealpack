import { createPublicClient, createWalletClient, http, parseEther, keccak256, toHex, parseAbi, decodeEventLog, decodeErrorResult, ContractFunctionRevertedError, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import artifact from '/home/user/app/contracts/out/SealPackVaultRouter.sol/SealPackVaultRouter.json' with { type: 'json' };

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k} (run via run-fork-verify.ts)`); return v; };
const RPC = need('FORK_RPC');
const ROUTER = need('FORK_TARGET') as Address;
const DEPLOYER = need('FORK_DEPLOYER') as Address;
const FACTORY = need('FORK_FACTORY') as Address;
const USDC = '0x3600000000000000000000000000000000000000' as Address;
const ABI = (artifact as any).abi;
const ERC20 = parseAbi([
  'function totalSupply() view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function transfer(address,uint256) returns (bool)',
  'function allowance(address,address) view returns (uint256)',
]);

const chain = { id: 5042002, name: 'arc-fork', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } } as const;
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, transport: http(RPC) });
const raw = (method: string, params: any[] = []) => (pub as any).request({ method, params });

const U = (n: number | bigint) => BigInt(n) * 10n ** 6n;      // usdc6 units from whole USDC
const N = (usdc6: bigint) => usdc6 * 10n ** 12n;               // usdc6 -> native wei
const ZERO32 = ('0x' + '00'.repeat(32)) as Hex;
const h = (s: string) => keccak256(toHex(s));
const Kind = { PACK_OPEN: 0, GRAIL_VAULT: 1, BATTLE_CREATE: 2, BATTLE_JOIN: 3, GIFT_PACK: 4 } as const;
const Status = { NONE: 0, PENDING: 1, SETTLED: 2, REFUNDED: 3 } as const;

let failures = 0, passes = 0;
const results: Record<string, 'PASS' | 'FAIL'> = {};
const log = (o: any) => console.log(JSON.stringify(o, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
const must = (c: any, msg: string) => { if (!c) throw new Error('assert: ' + msg); };
const eq = (a: any, b: any, msg: string) => { if (a !== b) throw new Error(`assert: ${msg}: got ${a}, expected ${b}`); };

async function test(name: string, fn: () => Promise<string | void>) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    passes++; results[name] = 'PASS';
    log({ testName: name, status: 'PASS', detail: detail ?? '', durationMs: Date.now() - t0 });
  } catch (e: any) {
    failures++; results[name] = 'FAIL';
    log({ testName: name, status: 'FAIL', actual: (e?.shortMessage || e?.message || String(e)).slice(0, 400), durationMs: Date.now() - t0 });
  }
}

const rd = (fn: string, args: any[] = []) => pub.readContract({ address: ROUTER, abi: ABI, functionName: fn, args } as any) as Promise<any>;
const usdcBal = (a: Address) => pub.readContract({ address: USDC, abi: ERC20, functionName: 'balanceOf', args: [a] }) as Promise<bigint>;
const nat = (a: Address) => pub.getBalance({ address: a });

async function impersonate(a: Address, balanceWei: bigint) {
  await raw('anvil_impersonateAccount', [a]);
  await raw('anvil_setBalance', [a, '0x' + balanceWei.toString(16)]);
}
const GAS_HEAD = parseEther('1');
async function actor(usdcWhole = 100): Promise<Address> {
  const a = privateKeyToAddress(generatePrivateKey());
  await impersonate(a, parseEther(String(usdcWhole)) + GAS_HEAD);
  return a;
}

type Tx = { hash: Hex; receipt: any; gasCost: bigint };
/** A revert observed either in eth_call simulation or on-chain (mined with status 0). */
class Revert extends Error { constructor(public errName: string, msg: string) { super(msg); } }
function decodedName(e: any): string | undefined {
  const r = e?.walk?.((x: any) => x instanceof ContractFunctionRevertedError);
  return r?.data?.errorName ?? undefined;
}
async function traceRevert(hash: Hex): Promise<string> {
  try {
    const t: any = await raw('debug_traceTransaction', [hash, { tracer: 'callTracer' }]);
    const out: Hex | undefined = t?.output;
    if (!out || out === '0x') return 'emptyRevert';
    try { return decodeErrorResult({ abi: ABI, data: out }).errorName; } catch { return 'rawRevert:' + out.slice(0, 10); }
  } catch { return 'untraceable'; }
}
async function sendRouter(from: Address, fn: string, args: any[] = [], value?: bigint, opts: { noSim?: boolean } = {}): Promise<Tx> {
  if (!opts.noSim) {
    try { await pub.simulateContract({ account: from, address: ROUTER, abi: ABI, functionName: fn, args, value } as any); }
    catch (e: any) { throw new Revert(decodedName(e) ?? 'unknownRevert', 'simulation reverted: ' + (e?.shortMessage ?? e?.message)); }
  }
  // explicit gas: never rely on estimateGas, so a revert is mined and observable
  const hash = await wallet.writeContract({ account: from, address: ROUTER, abi: ABI, functionName: fn, args, value, gas: 3_000_000n } as any);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Revert(await traceRevert(hash), 'tx reverted on-chain ' + hash);
  return { hash, receipt, gasCost: receipt.gasUsed * receipt.effectiveGasPrice };
}
async function sendToken(from: Address, fn: 'approve' | 'transfer', args: any[]): Promise<Tx> {
  const hash = await wallet.writeContract({ account: from, address: USDC, abi: ERC20, functionName: fn, args, gas: 500_000n } as any);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('token tx reverted ' + hash);
  return { hash, receipt, gasCost: receipt.gasUsed * receipt.effectiveGasPrice };
}
/** Passes only if fn throws a Revert whose decoded error name contains errName (when given). Any non-Revert error is a failure. */
async function expectRevert(fn: () => Promise<any>, errName?: string) {
  try { await fn(); } catch (e: any) {
    if (!(e instanceof Revert)) throw e;
    if (errName && !e.errName.includes(errName)) throw new Error(`reverted with ${e.errName}, expected ${errName}: ${e.message.slice(0, 200)}`);
    return;
  }
  throw new Error('expected revert but call succeeded');
}
const revertNative = (from: Address, fn: string, args: any[], value: bigint, err?: string) => expectRevert(() => sendRouter(from, fn, args, value), err);

/** Payer pays gas from the same pool, so the ERC-20 view moves by (native delta)/1e12 (floor view), not by the bare principal. */
const view6 = (nativeWei: bigint) => nativeWei / 10n ** 12n;
const warp = async (secs: number) => { await raw('evm_increaseTime', [secs]); await raw('evm_mine', []); };
const now = async () => Number((await pub.getBlock()).timestamp);

async function snapshotPool() {
  return { rn: await nat(ROUTER), ru: await usdcBal(ROUTER), locked: (await rd('lockedEscrowUsdc6')) as bigint, avail: (await rd('availableLiquidityUsdc6')) as bigint };
}
async function checkEscrow(label: string, from: Address, fn: string, args: any[], value: bigint | undefined, kind: number, refId: Hex, amt6: bigint, native: boolean, machineId = 0, packCount = 0, recipient?: Address) {
  const pre = await snapshotPool();
  const payerNatPre = await nat(from);
  const oid = (await rd('nextOrderId', [from, kind, refId])) as Hex;
  const tx = await sendRouter(from, fn, args, value);
  const post = await snapshotPool();
  eq(post.rn - pre.rn, N(amt6), `${label}: router native delta`);
  eq(post.ru - pre.ru, amt6, `${label}: router erc20 delta`);
  eq(post.locked - pre.locked, amt6, `${label}: locked delta`);
  eq(post.avail, pre.avail, `${label}: avail unchanged`);
  eq(post.rn, post.ru * 10n ** 12n, `${label}: native == usdc*1e12`);
  const payerNatPost = await nat(from);
  eq(payerNatPre - payerNatPost, N(amt6) + tx.gasCost, `${label}: payer native delta (amount + gas)`);
  const o = (await rd('getOrder', [oid])) as any;
  eq(o.payer.toLowerCase(), from.toLowerCase(), `${label}: payer`);
  eq(Number(o.kind), kind, `${label}: kind`);
  eq(Number(o.status), Status.PENDING, `${label}: status`);
  eq(o.paidNative, native, `${label}: paidNative`);
  eq(Number(o.machineId), machineId, `${label}: machineId`);
  eq(Number(o.packCount), packCount, `${label}: packCount`);
  eq(o.amountUsdc6, amt6, `${label}: amount`);
  eq(o.refId, refId, `${label}: refId`);
  if (recipient) eq(o.recipient.toLowerCase(), recipient.toLowerCase(), `${label}: recipient`);
  const bn = await pub.getBlock({ blockNumber: tx.receipt.blockNumber });
  eq(BigInt(o.refundAfter), bn.timestamp + 3600n, `${label}: refundAfter = ts + 1h`);
  // event
  let found = false;
  for (const l of tx.receipt.logs) {
    if (l.address.toLowerCase() !== ROUTER.toLowerCase()) continue;
    try { const d: any = decodeEventLog({ abi: ABI, data: l.data, topics: l.topics }); if (d.eventName === 'OrderEscrowed') { found = true; eq(d.args.orderId, oid, `${label}: event orderId`); } } catch {}
  }
  must(found, `${label}: OrderEscrowed emitted`);
  return { oid, tx };
}

async function main() {
  // ---------- setup / probes ----------
  await test('setup: router code at predicted address + chain', async () => {
    const code = await pub.getCode({ address: ROUTER });
    must(code && code !== '0x', 'no code');
    return `chainId ${await pub.getChainId()}`;
  });
  await test('setup: Arc USDC precompile live (totalSupply/decimals)', async () => {
    const ts = await pub.readContract({ address: USDC, abi: ERC20, functionName: 'totalSupply' });
    const d = await pub.readContract({ address: USDC, abi: ERC20, functionName: 'decimals' });
    eq(Number(d), 6, 'decimals');
    return `totalSupply ${ts}`;
  });
  await impersonate(DEPLOYER, parseEther('50'));
  await impersonate(FACTORY, parseEther('5'));

  await test('constructor: roles/defaults as deployed', async () => {
    const DEFAULT_ADMIN = ZERO32;
    for (const r of [DEFAULT_ADMIN, h('RELAYER_ROLE'), h('PAUSER_ROLE')])
      must(await rd('hasRole', [r, DEPLOYER]), 'deployer role ' + r);
    must(!(await rd('hasRole', [DEFAULT_ADMIN, FACTORY])), 'factory must NOT be admin');
    must(!(await rd('hasRole', [h('RELAYER_ROLE'), FACTORY])), 'factory not relayer');
    eq(await rd('machinePrices', [0]), 100000n, 'price0'); eq(await rd('machinePrices', [1]), 250000n, 'price1'); eq(await rd('machinePrices', [2]), 500000n, 'price2');
    eq(((await rd('usdc')) as string).toLowerCase(), USDC, 'usdc');
    eq(await rd('escrowTimeout'), 3600n, 'timeout');
  });

  await test('views: usdcBalance*1e12 == router native balance, isSolvent (fresh)', async () => {
    const ub = (await rd('usdcBalance')) as bigint;
    eq(ub * 10n ** 12n, await nat(ROUTER), 'balance equality');
    must(await rd('isSolvent'), 'solvent');
  });

  // ---------- (1) native rails ----------
  const refs = (s: string) => h('ref:' + s);
  await test('(1) openPack native, machine 0 x1 (0.1 USDC)', async () => {
    const a = await actor(); const r = refs('p1');
    const { tx } = await checkEscrow('openPack', a, 'openPack', [0, 1, r, h('w')], N(100_000n), Kind.PACK_OPEN, r, 100_000n, true, 0, 1);
    return 'tx ' + tx.hash;
  });
  await test('(1) openPack native, machine 2 x5 (2.5 USDC) and machine 1 x3', async () => {
    const a = await actor(); const r1 = refs('p2'), r2 = refs('p3');
    await checkEscrow('openPack m2x5', a, 'openPack', [2, 5, r1, ZERO32], N(2_500_000n), Kind.PACK_OPEN, r1, 2_500_000n, true, 2, 5);
    const { tx } = await checkEscrow('openPack m1x3', a, 'openPack', [1, 3, r2, ZERO32], N(750_000n), Kind.PACK_OPEN, r2, 750_000n, true, 1, 3);
    eq(await rd('orderNonce', [a]), 2n, 'nonce');
    return 'tx ' + tx.hash;
  });
  await test('(1) openPack native reverts: wrong value, dust, zero, bad packCount, disabled machine', async () => {
    const a = await actor(); const r = refs('p-bad');
    await revertNative(a, 'openPack', [0, 1, r, ZERO32], N(99_999n), 'IncorrectPayment');
    await revertNative(a, 'openPack', [0, 1, r, ZERO32], N(100_001n), 'IncorrectPayment');
    await revertNative(a, 'openPack', [0, 1, r, ZERO32], N(100_000n) + 1n, 'DustNotAllowed');
    await revertNative(a, 'openPack', [0, 1, r, ZERO32], 0n, 'ZeroAmount');
    await revertNative(a, 'openPack', [0, 2, r, ZERO32], N(200_000n), 'InvalidPackCount');
    await revertNative(a, 'openPack', [9, 1, r, ZERO32], N(100_000n), 'MachineDisabled');
  });
  await test('(1) contributeVault native (0.5 USDC) + below-min + dust revert', async () => {
    const a = await actor(); const r = refs('v1');
    const { tx } = await checkEscrow('contributeVault', a, 'contributeVault', [r, h('wv')], N(500_000n), Kind.GRAIL_VAULT, r, 500_000n, true);
    await revertNative(a, 'contributeVault', [r, ZERO32], N(99_999n), 'ContributionTooSmall');
    await revertNative(a, 'contributeVault', [r, ZERO32], N(500_000n) + 5n, 'DustNotAllowed');
    await revertNative(a, 'contributeVault', [r, ZERO32], 0n, 'ZeroAmount');
    return 'tx ' + tx.hash;
  });
  await test('(1) createBattle native (machine 1 x3)', async () => {
    const a = await actor(); const r = refs('b1');
    const { tx } = await checkEscrow('createBattle', a, 'createBattle', [r, 1, 3], N(750_000n), Kind.BATTLE_CREATE, r, 750_000n, true, 1, 3);
    await revertNative(a, 'createBattle', [r, 1, 3], N(750_000n) - N(1n), 'IncorrectPayment');
    return 'tx ' + tx.hash;
  });
  await test('(1) joinBattle native (any positive amount, 0.3 USDC) + zero/dust revert', async () => {
    const a = await actor(); const r = refs('b1');
    const { tx } = await checkEscrow('joinBattle', a, 'joinBattle', [r], N(300_000n), Kind.BATTLE_JOIN, r, 300_000n, true);
    await revertNative(a, 'joinBattle', [r], 0n, 'ZeroAmount');
    await revertNative(a, 'joinBattle', [r], 1n, 'DustNotAllowed');
    return 'tx ' + tx.hash;
  });
  await test('(1) createGiftPack native (machine 0 x5) + zero recipient revert', async () => {
    const a = await actor(); const r = refs('g1'); const rcp = privateKeyToAddress(generatePrivateKey());
    const { tx } = await checkEscrow('createGiftPack', a, 'createGiftPack', [r, rcp, 0, 5], N(500_000n), Kind.GIFT_PACK, r, 500_000n, true, 0, 5, rcp);
    await revertNative(a, 'createGiftPack', [r, '0x0000000000000000000000000000000000000000', 0, 5], N(500_000n), 'ZeroAddress');
    return 'tx ' + tx.hash;
  });
  await test('(1) depositLiquidity native (3 USDC): available up, locked unchanged, dust/zero revert', async () => {
    const a = await actor(); const pre = await snapshotPool();
    const tx = await sendRouter(a, 'depositLiquidity', [], N(3_000_000n));
    const post = await snapshotPool();
    eq(post.avail - pre.avail, 3_000_000n, 'avail'); eq(post.locked, pre.locked, 'locked');
    eq(post.rn - pre.rn, N(3_000_000n), 'router native'); eq(post.ru - pre.ru, 3_000_000n, 'router usdc');
    await revertNative(a, 'depositLiquidity', [], 1_000_000_000_000n + 1n, 'DustNotAllowed');
    await revertNative(a, 'depositLiquidity', [], 0n, 'ZeroAmount');
    return 'tx ' + tx.hash;
  });

  // ---------- (2) ERC-20 companions ----------
  async function erc20Actor() { const a = await actor(); await sendToken(a, 'approve', [ROUTER, 10n ** 12n]); return a; }
  async function checkEscrow20(label: string, from: Address, fn: string, args: any[], kind: number, refId: Hex, amt6: bigint, machineId = 0, packCount = 0, recipient?: Address) {
    const pre = await snapshotPool(); const payerUPre = await usdcBal(from);
    const oid = (await rd('nextOrderId', [from, kind, refId])) as Hex;
    const tx = await sendRouter(from, fn, args);
    const post = await snapshotPool();
    eq(post.ru - pre.ru, amt6, `${label}: router erc20 delta`);
    eq(post.rn - pre.rn, N(amt6), `${label}: router native delta`);
    eq(post.locked - pre.locked, amt6, `${label}: locked delta`);
    // payer native delta in wei = amount*1e12 + gas
    const o = (await rd('getOrder', [oid])) as any;
    eq(Number(o.status), Status.PENDING, `${label}: pending`); eq(o.paidNative, false, `${label}: paidNative false`);
    eq(o.amountUsdc6, amt6, `${label}: amount`); eq(Number(o.kind), kind, 'kind');
    eq(Number(o.machineId), machineId, 'machineId'); eq(Number(o.packCount), packCount, 'packCount');
    if (recipient) eq(o.recipient.toLowerCase(), recipient.toLowerCase(), 'recipient');
    must(payerUPre >= amt6, 'payer had funds');
    return { oid, tx };
  }
  await test('(2) openPackWithERC20 (after approve) + no-allowance revert', async () => {
    const a = await actor(); const r = refs('e-p1');
    await expectRevert(() => sendRouter(a, 'openPackWithERC20', [0, 1, r, ZERO32]));
    await sendToken(a, 'approve', [ROUTER, 10n ** 12n]);
    const aNatPre = await nat(a);
    const { tx } = await checkEscrow20('openPackWithERC20', a, 'openPackWithERC20', [2, 3, r, h('w')], Kind.PACK_OPEN, r, 1_500_000n, 2, 3);
    eq(aNatPre - (await nat(a)), N(1_500_000n) + tx.gasCost, 'payer native delta');
    await expectRevert(() => sendRouter(a, 'openPackWithERC20', [0, 4, r, ZERO32]), 'InvalidPackCount');
    await expectRevert(() => sendRouter(a, 'openPackWithERC20', [9, 1, r, ZERO32]), 'MachineDisabled');
    return 'tx ' + tx.hash;
  });
  await test('(2) contributeVaultWithERC20 + below-min + zero revert', async () => {
    const a = await erc20Actor(); const r = refs('e-v1');
    const { tx } = await checkEscrow20('contributeVaultWithERC20', a, 'contributeVaultWithERC20', [r, 400_000n, h('w')], Kind.GRAIL_VAULT, r, 400_000n);
    await expectRevert(() => sendRouter(a, 'contributeVaultWithERC20', [r, 99_999n, ZERO32]), 'ContributionTooSmall');
    await expectRevert(() => sendRouter(a, 'contributeVaultWithERC20', [r, 0n, ZERO32]), 'ZeroAmount');
    return 'tx ' + tx.hash;
  });
  await test('(2) createBattleWithERC20', async () => {
    const a = await erc20Actor(); const r = refs('e-b1');
    const { tx } = await checkEscrow20('createBattleWithERC20', a, 'createBattleWithERC20', [r, 0, 3], Kind.BATTLE_CREATE, r, 300_000n, 0, 3);
    return 'tx ' + tx.hash;
  });
  await test('(2) joinBattleWithERC20 + zero revert', async () => {
    const a = await erc20Actor(); const r = refs('e-b1');
    const { tx } = await checkEscrow20('joinBattleWithERC20', a, 'joinBattleWithERC20', [r, 123_456n], Kind.BATTLE_JOIN, r, 123_456n);
    await expectRevert(() => sendRouter(a, 'joinBattleWithERC20', [r, 0n]), 'ZeroAmount');
    return 'tx ' + tx.hash;
  });
  await test('(2) createGiftPackWithERC20 + zero recipient revert', async () => {
    const a = await erc20Actor(); const r = refs('e-g1'); const rcp = privateKeyToAddress(generatePrivateKey());
    const { tx } = await checkEscrow20('createGiftPackWithERC20', a, 'createGiftPackWithERC20', [r, rcp, 1, 1], Kind.GIFT_PACK, r, 250_000n, 1, 1, rcp);
    await expectRevert(() => sendRouter(a, 'createGiftPackWithERC20', [r, '0x0000000000000000000000000000000000000000', 1, 1]), 'ZeroAddress');
    return 'tx ' + tx.hash;
  });
  await test('(2) depositLiquidityERC20 (2 USDC): available up, no entitlement, zero revert, no-allowance revert', async () => {
    const a = await actor();
    await expectRevert(() => sendRouter(a, 'depositLiquidityERC20', [1_000_000n]));
    await sendToken(a, 'approve', [ROUTER, 10n ** 12n]);
    const pre = await snapshotPool();
    const tx = await sendRouter(a, 'depositLiquidityERC20', [2_000_000n]);
    const post = await snapshotPool();
    eq(post.avail - pre.avail, 2_000_000n, 'avail'); eq(post.ru - pre.ru, 2_000_000n, 'erc20'); eq(post.rn - pre.rn, N(2_000_000n), 'native');
    eq(post.locked, pre.locked, 'locked');
    await expectRevert(() => sendRouter(a, 'depositLiquidityERC20', [0n]), 'ZeroAmount');
    return 'tx ' + tx.hash;
  });

  // ---------- (3) invariants ----------
  await test('(3) usdcBalance()*1e12 == router native balance; isSolvent; balance == locked+avail exactly', async () => {
    const ub = (await rd('usdcBalance')) as bigint; const rn = await nat(ROUTER);
    eq(ub * 10n ** 12n, rn, 'native == usdc*1e12'); must(await rd('isSolvent'), 'isSolvent');
    const l = (await rd('lockedEscrowUsdc6')) as bigint, v = (await rd('availableLiquidityUsdc6')) as bigint;
    eq(await rd('totalAccountedUsdc6'), l + v, 'total accounted');
    eq(ub, l + v, 'no unaccounted funds (all funds through explicit entry points)');
    return `usdcBalance ${ub}, locked ${l}, avail ${v}`;
  });

  // ---------- (5a) settle / buyback / withdraw prior to warps ----------
  await test('(5) settleOrder: non-relayer reverts; relayer settles native order; locked->available; double settle reverts', async () => {
    const a = await actor(); const r = refs('s1');
    const { oid } = await checkEscrow('open for settle', a, 'openPack', [1, 1, r, ZERO32], N(250_000n), Kind.PACK_OPEN, r, 250_000n, true, 1, 1);
    const stranger = await actor(1);
    await expectRevert(() => sendRouter(stranger, 'settleOrder', [oid, h('rev')]), 'AccessControl');
    const pre = await snapshotPool();
    const tx = await sendRouter(DEPLOYER, 'settleOrder', [oid, h('rev')]);
    const post = await snapshotPool();
    eq(pre.locked - post.locked, 250_000n, 'locked down'); eq(post.avail - pre.avail, 250_000n, 'avail up');
    eq(post.rn, pre.rn, 'no token movement'); eq(post.ru, pre.ru, 'no token movement erc20');
    eq(Number(((await rd('getOrder', [oid])) as any).status), Status.SETTLED, 'settled');
    await expectRevert(() => sendRouter(DEPLOYER, 'settleOrder', [oid, h('rev')]), 'OrderNotPending');
    await expectRevert(() => sendRouter(DEPLOYER, 'settleOrder', [h('nonexistent'), h('rev')]), 'OrderNotPending');
    // settled order cannot be refunded
    await expectRevert(() => sendRouter(DEPLOYER, 'relayerRefund', [oid, 'x']), 'OrderNotPending');
    await expectRevert(() => sendRouter(a, 'claimRefund', [oid]), 'OrderNotPending');
    return 'tx ' + tx.hash;
  });

  await test('(5) executeBuyback: pays recipient (native + ERC-20 view), replay/limits/liquidity/access reverts, never touches locked escrow', async () => {
    // fresh liquidity + a large locked pending escrow
    const dep = await actor(2000);
    await sendRouter(dep, 'depositLiquidity', [], N(U(300)));
    const big = await actor(50); const rr = refs('lock-big');
    await sendRouter(big, 'contributeVault', [rr, ZERO32], N(U(20)));
    const rcp = privateKeyToAddress(generatePrivateKey());
    const pre = await snapshotPool();
    const idA = h('pull-A');
    const tx = await sendRouter(DEPLOYER, 'executeBuyback', [idA, rcp, U(40), h('rv')]);
    const post = await snapshotPool();
    eq(await usdcBal(rcp), U(40), 'recipient erc20'); eq(await nat(rcp), N(U(40)), 'recipient native');
    eq(pre.avail - post.avail, U(40), 'avail down'); eq(post.locked, pre.locked, 'locked unchanged');
    eq(pre.ru - post.ru, U(40), 'router balance down');
    must(await rd('usedBuybacks', [idA]), 'usedBuybacks');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [idA, rcp, U(1), ZERO32]), 'BuybackAlreadyUsed');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('pull-B'), rcp, U(101), ZERO32]), 'SingleBuybackLimitExceeded');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('pull-C'), '0x0000000000000000000000000000000000000000', U(1), ZERO32]), 'ZeroAddress');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('pull-D'), rcp, 0n, ZERO32]), 'ZeroAmount');
    const stranger = await actor(1);
    await expectRevert(() => sendRouter(stranger, 'executeBuyback', [h('pull-E'), rcp, U(1), ZERO32]), 'AccessControl');
    must(await rd('isSolvent'), 'solvent');
    return 'tx ' + tx.hash;
  });

  await test('(5) executeBuyback cannot exceed availableLiquidity even though router holds locked escrow', async () => {
    // drain available to a small known amount first via withdrawSurplus
    const avail0 = (await rd('availableLiquidityUsdc6')) as bigint;
    const sink = privateKeyToAddress(generatePrivateKey());
    await sendRouter(DEPLOYER, 'withdrawSurplus', [sink, avail0 - 5_000_000n]);
    const avail = (await rd('availableLiquidityUsdc6')) as bigint; eq(avail, 5_000_000n, 'avail now 5');
    const locked = (await rd('lockedEscrowUsdc6')) as bigint;
    must(locked > 5_000_000n, 'locked > avail for meaningful test: ' + locked);
    must((await usdcBal(ROUTER)) >= avail + locked, 'router physically holds enough to overpay');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('pull-F'), sink, avail + 1n, ZERO32]), 'InsufficientLiquidity');
    const pre = await snapshotPool();
    await sendRouter(DEPLOYER, 'executeBuyback', [h('pull-G'), sink, avail, ZERO32]); // exactly all available
    const post = await snapshotPool();
    eq(post.avail, 0n, 'avail 0'); eq(post.locked, pre.locked, 'locked intact');
    must(post.ru >= post.locked, 'router still covers locked'); must(await rd('isSolvent'), 'solvent');
    eq(post.rn, post.locked * 10n ** 12n, 'balance == locked exactly');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('pull-H'), sink, 1n, ZERO32]), 'InsufficientLiquidity');
  });

  await test('(5) withdrawSurplus: admin only, ≤ available, never locked escrow; works while paused', async () => {
    const dep = await actor(50);
    await sendRouter(dep, 'depositLiquidity', [], N(U(10)));
    const sink = privateKeyToAddress(generatePrivateKey());
    const stranger = await actor(1);
    await expectRevert(() => sendRouter(stranger, 'withdrawSurplus', [sink, 1n]), 'AccessControl');
    const avail = (await rd('availableLiquidityUsdc6')) as bigint; const locked = (await rd('lockedEscrowUsdc6')) as bigint;
    await expectRevert(() => sendRouter(DEPLOYER, 'withdrawSurplus', [sink, avail + 1n]), 'InsufficientLiquidity');
    await expectRevert(() => sendRouter(DEPLOYER, 'withdrawSurplus', [sink, 0n]), 'ZeroAmount');
    await expectRevert(() => sendRouter(DEPLOYER, 'withdrawSurplus', ['0x0000000000000000000000000000000000000000', 1n]), 'ZeroAddress');
    await sendRouter(DEPLOYER, 'pause');
    const tx = await sendRouter(DEPLOYER, 'withdrawSurplus', [sink, 4_000_000n]);
    await sendRouter(DEPLOYER, 'unpause');
    eq(await usdcBal(sink), 4_000_000n, 'sink got');
    eq(await rd('availableLiquidityUsdc6'), avail - 4_000_000n, 'avail');
    eq(await rd('lockedEscrowUsdc6'), locked, 'locked intact');
    // withdraw everything remaining available; locked must remain fully backed
    await sendRouter(DEPLOYER, 'withdrawSurplus', [sink, avail - 4_000_000n]);
    eq(await rd('availableLiquidityUsdc6'), 0n, 'avail 0');
    eq(await usdcBal(ROUTER), locked, 'router balance == locked exactly');
    must(await rd('isSolvent'), 'solvent');
    await expectRevert(() => sendRouter(DEPLOYER, 'withdrawSurplus', [sink, 1n]), 'InsufficientLiquidity');
    return 'tx ' + tx.hash;
  });

  // ---------- (4) cross-rail refunds + pause behaviour ----------
  await test('(4) native-paid order: claimRefund early reverts; non-payer reverts; after warp >1h pays payer via ERC-20 path', async () => {
    const a = await actor(); const r = refs('cr1');
    const { oid } = await checkEscrow('cr native', a, 'openPack', [2, 1, r, ZERO32], N(500_000n), Kind.PACK_OPEN, r, 500_000n, true, 2, 1);
    await expectRevert(() => sendRouter(a, 'claimRefund', [oid]), 'RefundNotReady');
    const other = await actor(1);
    await expectRevert(() => sendRouter(other, 'claimRefund', [oid]), 'NotPayer');
    await warp(3601);
    // settle after expiry forbidden
    await expectRevert(() => sendRouter(DEPLOYER, 'settleOrder', [oid, ZERO32]), 'OrderExpired');
    const pre = await snapshotPool(); const uPre = await usdcBal(a); const nPre = await nat(a);
    const tx = await sendRouter(a, 'claimRefund', [oid]);
    const post = await snapshotPool();
    eq((await usdcBal(a)) - uPre, view6(await nat(a)) - view6(nPre), 'payer ERC-20 view tracks the unified pool (principal minus gas)');
    eq((await nat(a)) - nPre + tx.gasCost, N(500_000n), 'payer native wei up by principal*1e12 (net of gas)');
    eq(pre.locked - post.locked, 500_000n, 'locked down'); eq(pre.ru - post.ru, 500_000n, 'router down');
    eq(post.rn, post.ru * 10n ** 12n, 'native==usdc*1e12'); must(await rd('isSolvent'), 'solvent');
    eq(Number(((await rd('getOrder', [oid])) as any).status), Status.REFUNDED, 'REFUNDED');
    await expectRevert(() => sendRouter(a, 'claimRefund', [oid]), 'OrderNotPending');
    await expectRevert(() => sendRouter(DEPLOYER, 'relayerRefund', [oid, 'again']), 'OrderNotPending');
    return 'tx ' + tx.hash;
  });
  await test('(4) ERC-20-paid order refunded after warp: payer gets funds back (native view too)', async () => {
    const a = await erc20Actor(); const r = refs('cr2');
    const { oid } = await checkEscrow20('cr erc20', a, 'openPackWithERC20', [1, 1, r, ZERO32], Kind.PACK_OPEN, r, 250_000n, 1, 1);
    await warp(3601);
    const uPre = await usdcBal(a); const nPre = await nat(a);
    const tx = await sendRouter(a, 'claimRefund', [oid]);
    eq((await usdcBal(a)) - uPre, view6(await nat(a)) - view6(nPre), 'erc20 view tracks pool'); eq((await nat(a)) - nPre + tx.gasCost, N(250_000n), 'native exact: principal back, net of gas');
    return 'tx ' + tx.hash;
  });
  // Time boundary: txs are mined at an exact timestamp (evm_setNextBlockTimestamp) with explicit gas and NO simulation,
  // so the on-chain `block.timestamp` comparison is what is observed. Revert names come from debug_traceTransaction.
  async function mineAt(ts: bigint, from: Address, fn: string, args: any[]) {
    await raw('evm_setNextBlockTimestamp', [Number(ts)]);
    const tx = await sendRouter(from, fn, args, undefined, { noSim: true });
    const bn = await pub.getBlock({ blockNumber: tx.receipt.blockNumber });
    eq(bn.timestamp, ts, `mined exactly at ${ts}`);
    return tx;
  }
  async function revertAt(ts: bigint, from: Address, fn: string, args: any[], name: string) {
    await raw('evm_setNextBlockTimestamp', [Number(ts)]);
    let seen: Revert | undefined;
    try { await sendRouter(from, fn, args, undefined, { noSim: true }); } catch (e: any) { if (e instanceof Revert) seen = e; else throw e; }
    must(seen, `${fn} at ${ts} must revert on-chain`);
    must(seen!.errName === name || seen!.errName === 'untraceable', `${fn} at ${ts}: expected ${name}, got ${seen!.errName}`);
    return seen!.errName;
  }
  await test('(4) claimRefund boundary: ts == refundAfter-1 reverts RefundNotReady; ts == refundAfter succeeds (block.timestamp >= refundAfter)', async () => {
    await warp(10);
    const a = await actor(); const r = refs('cr-b1');
    const { oid } = await checkEscrow('cr boundary', a, 'contributeVault', [r, ZERO32], N(200_000n), Kind.GRAIL_VAULT, r, 200_000n, true);
    const ra = BigInt(((await rd('getOrder', [oid])) as any).refundAfter);
    const n1 = await revertAt(ra - 1n, a, 'claimRefund', [oid], 'RefundNotReady');
    eq(Number(((await rd('getOrder', [oid])) as any).status), Status.PENDING, 'still pending after reverted claim');
    const uPre = await usdcBal(a); const nPre = await nat(a);
    const claim = await mineAt(ra, a, 'claimRefund', [oid]);
    eq((await nat(a)) - nPre + claim.gasCost, N(200_000n), 'refund principal paid at exactly refundAfter (native exact, net of gas)');
    eq((await usdcBal(a)) - uPre, view6(await nat(a)) - view6(nPre), 'ERC-20 view consistent');
    eq(Number(((await rd('getOrder', [oid])) as any).status), Status.REFUNDED, 'REFUNDED');
    return `revert name at refundAfter-1: ${n1}`;
  });
  await test('(4) settleOrder boundary: ts == refundAfter-1 settles; ts == refundAfter reverts OrderExpired; payer then refunds', async () => {
    await warp(10);
    const a = await actor(); const r1 = refs('cr-b2'), r2 = refs('cr-b3');
    const { oid: o1 } = await checkEscrow('settle boundary 1', a, 'contributeVault', [r1, ZERO32], N(200_000n), Kind.GRAIL_VAULT, r1, 200_000n, true);
    await warp(10);
    const { oid: o2 } = await checkEscrow('settle boundary 2', a, 'contributeVault', [r2, ZERO32], N(300_000n), Kind.GRAIL_VAULT, r2, 300_000n, true);
    const ra1 = BigInt(((await rd('getOrder', [o1])) as any).refundAfter);
    const ra2 = BigInt(((await rd('getOrder', [o2])) as any).refundAfter);
    must(ra2 > ra1 + 1n, 'orders separated in time');
    await mineAt(ra1 - 1n, DEPLOYER, 'settleOrder', [o1, ZERO32]);
    eq(Number(((await rd('getOrder', [o1])) as any).status), Status.SETTLED, 'o1 settled one second before deadline');
    const name = await revertAt(ra2, DEPLOYER, 'settleOrder', [o2, ZERO32], 'OrderExpired');
    eq(Number(((await rd('getOrder', [o2])) as any).status), Status.PENDING, 'o2 still pending');
    const nPre = await nat(a);
    const claim = await mineAt(ra2 + 1n, a, 'claimRefund', [o2]);
    eq((await nat(a)) - nPre + claim.gasCost, N(300_000n), 'payer refunded (net of gas) after relayer lost the right to settle');
    return `revert name at refundAfter: ${name}`;
  });
  await test('(4) relayerRefund works immediately and while paused; claimRefund works while paused; new activity blocked while paused', async () => {
    const a = await actor(); const b = await actor(); const r = refs('cr3'), r2 = refs('cr4');
    const { oid: o1 } = await checkEscrow('rr1', a, 'contributeVault', [r, ZERO32], N(600_000n), Kind.GRAIL_VAULT, r, 600_000n, true);
    const { oid: o2 } = await checkEscrow('rr2', b, 'createBattle', [r2, 0, 1], N(100_000n), Kind.BATTLE_CREATE, r2, 100_000n, true, 0, 1);
    const stranger = await actor(1);
    await expectRevert(() => sendRouter(stranger, 'relayerRefund', [o1, 'nope']), 'AccessControl');
    await sendRouter(DEPLOYER, 'pause');
    must(await rd('paused'), 'paused');
    // new activity blocked
    await revertNative(a, 'openPack', [0, 1, refs('x'), ZERO32], N(100_000n), 'EnforcedPause');
    await revertNative(a, 'depositLiquidity', [], N(100_000n), 'EnforcedPause');
    await expectRevert(() => sendRouter(DEPLOYER, 'settleOrder', [o1, ZERO32]), 'EnforcedPause');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('p-paused'), a, 1n, ZERO32]), 'EnforcedPause');
    // relayerRefund while paused, immediately (not expired)
    const uPre = await usdcBal(a); const nPre = await nat(a);
    const tx = await sendRouter(DEPLOYER, 'relayerRefund', [o1, 'fulfilment failed']);
    eq((await usdcBal(a)) - uPre, 600_000n, 'payer got ERC-20'); eq((await nat(a)) - nPre, N(600_000n), 'payer native (no gas for payer)');
    eq(Number(((await rd('getOrder', [o1])) as any).status), Status.REFUNDED, 'refunded');
    // claimRefund while paused after expiry
    await warp(3601);
    const nPre2 = await nat(b);
    const claim2 = await sendRouter(b, 'claimRefund', [o2]);
    eq((await nat(b)) - nPre2 + claim2.gasCost, N(100_000n), 'claim while paused pays principal (net of gas)');
    await sendRouter(DEPLOYER, 'unpause');
    must(!(await rd('paused')), 'unpaused');
    must(await rd('isSolvent'), 'solvent');
    return 'tx ' + tx.hash;
  });
  await test('(4) pause/unpause only PAUSER_ROLE', async () => {
    const s = await actor(1);
    await expectRevert(() => sendRouter(s, 'pause'), 'AccessControl');
    await expectRevert(() => sendRouter(s, 'unpause'), 'AccessControl');
  });

  if (await rd('paused')) await sendRouter(DEPLOYER, 'unpause'); // never let one failure cascade through pause state
  // ---------- (5b) daily cap window ----------
  await test('(5) executeBuyback daily cap: window accrual, DailyBuybackLimitExceeded, reset after 24h', async () => {
    const dep = await actor(5000);
    await sendRouter(dep, 'depositLiquidity', [], N(U(500)));
    await sendRouter(DEPLOYER, 'setBuybackLimits', [U(100), U(150)]);
    // move to fresh window
    await warp(86400 + 5);
    const rcp = privateKeyToAddress(generatePrivateKey());
    await sendRouter(DEPLOYER, 'executeBuyback', [h('d1'), rcp, U(100), ZERO32]);
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('d2'), rcp, U(51), ZERO32]), 'DailyBuybackLimitExceeded');
    await sendRouter(DEPLOYER, 'executeBuyback', [h('d3'), rcp, U(50), ZERO32]);
    eq(await rd('dailyBuybackSpent'), U(150), 'spent');
    await expectRevert(() => sendRouter(DEPLOYER, 'executeBuyback', [h('d4'), rcp, 1n, ZERO32]), 'DailyBuybackLimitExceeded');
    await warp(86400 + 1);
    await sendRouter(DEPLOYER, 'executeBuyback', [h('d5'), rcp, U(100), ZERO32]);
    eq(await rd('dailyBuybackSpent'), U(100), 'window reset');
    eq(await usdcBal(rcp), U(250), 'recipient total');
    must(await rd('isSolvent'), 'solvent');
    // limits validity
    await expectRevert(() => sendRouter(DEPLOYER, 'setBuybackLimits', [0n, U(1)]), 'InvalidBuybackLimits');
    await expectRevert(() => sendRouter(DEPLOYER, 'setBuybackLimits', [U(2), U(1)]), 'InvalidBuybackLimits');
  });

  // ---------- admin config ----------
  await test('admin: setMachinePrice / setEscrowTimeout / setMinVaultContribution gated + bounds + effect on new orders', async () => {
    const s = await actor(1);
    await expectRevert(() => sendRouter(s, 'setMachinePrice', [5, 1n]), 'AccessControl');
    await expectRevert(() => sendRouter(DEPLOYER, 'setMachinePrice', [5, 1_000_001n * 10n ** 6n]), 'MachinePriceTooHigh');
    await sendRouter(DEPLOYER, 'setMachinePrice', [5, 123_000n]);
    const a = await actor(); const r = refs('adm');
    await checkEscrow('machine 5', a, 'openPack', [5, 3, r, ZERO32], N(369_000n), Kind.PACK_OPEN, r, 369_000n, true, 5, 3);
    await sendRouter(DEPLOYER, 'setMachinePrice', [5, 0n]);
    await revertNative(a, 'openPack', [5, 1, r, ZERO32], N(123_000n), 'MachineDisabled');
    await expectRevert(() => sendRouter(DEPLOYER, 'setEscrowTimeout', [599n]), 'InvalidEscrowTimeout');
    await expectRevert(() => sendRouter(DEPLOYER, 'setEscrowTimeout', [86401n]), 'InvalidEscrowTimeout');
    await sendRouter(DEPLOYER, 'setEscrowTimeout', [600n]);
    const r2 = refs('adm2');
    const oid = (await rd('nextOrderId', [a, Kind.GRAIL_VAULT, r2])) as Hex;
    const tx = await sendRouter(a, 'contributeVault', [r2, ZERO32], N(150_000n));
    const bn = await pub.getBlock({ blockNumber: tx.receipt.blockNumber });
    eq(BigInt(((await rd('getOrder', [oid])) as any).refundAfter), bn.timestamp + 600n, 'new timeout applied');
    await sendRouter(DEPLOYER, 'setEscrowTimeout', [3600n]);
    await sendRouter(DEPLOYER, 'setMinVaultContributionUsdc6', [500_000n]);
    await revertNative(a, 'contributeVault', [r2, ZERO32], N(499_999n), 'ContributionTooSmall');
    await sendRouter(DEPLOYER, 'setMinVaultContributionUsdc6', [100_000n]);
    await expectRevert(() => sendRouter(DEPLOYER, 'setMinVaultContributionUsdc6', [0n]), 'ZeroAmount');
  });

  // ---------- (6) plain native send ----------
  await test('(6) plain native send to router reverts on-chain (no receive/fallback); balance unchanged', async () => {
    // NOTE: wallet.sendTransaction resolves with a hash as soon as the tx is accepted, even if it later reverts.
    // The earlier "call succeeded" result came from not reading the receipt. Check the receipt status instead.
    const a = await actor(); const pre = await nat(ROUTER); const preU = await usdcBal(ROUTER);
    const sendRaw = async (value: bigint, data?: Hex) => {
      const hash = await wallet.sendTransaction({ account: a, to: ROUTER, value, data, gas: 300_000n } as any);
      const rc = await pub.waitForTransactionReceipt({ hash });
      return { hash, status: rc.status as string, trace: await traceRevert(hash) };
    };
    const t1 = await sendRaw(N(U(1)));
    eq(t1.status, 'reverted', 'plain send tx status');
    const t2 = await sendRaw(0n);
    eq(t2.status, 'reverted', 'empty zero-value call status');
    const t3 = await sendRaw(N(U(1)), '0xdeadbeef');
    eq(t3.status, 'reverted', 'unknown selector with value status');
    eq(await nat(ROUTER), pre, 'router native unchanged'); eq(await usdcBal(ROUTER), preU, 'router erc20 view unchanged');
    // eth_call view of the same plain send must also revert
    await pub.call({ account: a, to: ROUTER, value: N(U(1)) } as any).then(() => { throw new Error('eth_call plain send succeeded'); }, (e: any) => { if (String(e?.message).includes('eth_call plain send succeeded')) throw e; });
    return `plain=${t1.status}/${t1.trace} empty=${t2.status} selector=${t3.status}`;
  });
  await test('(6) unaccounted native force-funding cannot break solvency or accounting', async () => {
    // Force extra native balance onto the router (the only way funds can arrive without an entrypoint, e.g. selfdestruct/coinbase).
    const before = { l: (await rd('lockedEscrowUsdc6')) as bigint, v: (await rd('availableLiquidityUsdc6')) as bigint, ub: (await rd('usdcBalance')) as bigint };
    await raw('anvil_setBalance', [ROUTER, '0x' + (before.ub * 10n ** 12n + N(U(7)) + 123n).toString(16)]);
    must(await rd('isSolvent'), 'still solvent with extra funds');
    eq(await rd('lockedEscrowUsdc6'), before.l, 'locked unchanged'); eq(await rd('availableLiquidityUsdc6'), before.v, 'available unchanged');
    // The extra funds are NOT withdrawable via withdrawSurplus (bounded by available only)
    const sink = privateKeyToAddress(generatePrivateKey());
    await expectRevert(() => sendRouter(DEPLOYER, 'withdrawSurplus', [sink, before.v + 1n]), 'InsufficientLiquidity');
    await raw('anvil_setBalance', [ROUTER, '0x' + (before.ub * 10n ** 12n).toString(16)]); // restore exact parity for later checks
    return 'extra 7.000000000123 USDC: solvent, accounting unchanged, not withdrawable (documented limitation)';
  });
  await test('(6) native value sent to a non-payable ERC-20 companion reverts', async () => {
    const a = await actor(); await sendToken(a, 'approve', [ROUTER, 10n ** 12n]);
    await revertNative(a, 'openPackWithERC20', [0, 1, refs('np'), ZERO32], N(100_000n));
    await revertNative(a, 'depositLiquidityERC20', [100_000n], N(100_000n));
  });

  // ---------- final ----------
  await test('final: invariants after full run (balance parity, solvency, exact accounting)', async () => {
    const ub = (await rd('usdcBalance')) as bigint;
    eq(ub * 10n ** 12n, await nat(ROUTER), 'native == usdc*1e12'); must(await rd('isSolvent'), 'solvent');
    const l = (await rd('lockedEscrowUsdc6')) as bigint, v = (await rd('availableLiquidityUsdc6')) as bigint;
    eq(ub, l + v, 'exact accounting');
    return `usdcBalance ${ub}, locked ${l}, avail ${v}`;
  });

  // ---------- factory ownership sanity ----------
  await test('factory address holds no roles (explicit-role constructor, no factory lock)', async () => {
    for (const r of [ZERO32, h('RELAYER_ROLE'), h('PAUSER_ROLE')]) must(!(await rd('hasRole', [r, FACTORY])), 'factory has role');
  });

  log({ summary: { passes, failures } });
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
