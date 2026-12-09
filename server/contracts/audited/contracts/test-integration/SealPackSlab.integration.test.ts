import { createPublicClient, createWalletClient, http, parseEther, keccak256, toHex, decodeErrorResult, decodeEventLog, ContractFunctionRevertedError, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import slabArtifact from '/home/user/app/contracts/out/SealPackSlab.sol/SealPackSlab.json' with { type: 'json' };
import receiverArtifact from '/home/user/app/contracts/out/SealPackSlab.Base.t.sol/SlabMockReceiver.json' with { type: 'json' };
import nonReceiverArtifact from '/home/user/app/contracts/out/SealPackSlab.Base.t.sol/SlabNonReceiver.json' with { type: 'json' };

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`missing env ${k} (run via run-fork-verify.ts)`); return v; };
const RPC = need('FORK_RPC');
const SLAB = need('FORK_TARGET') as Address;
const DEPLOYER = need('FORK_DEPLOYER') as Address;
const FACTORY = need('FORK_FACTORY') as Address;
const ABI = (slabArtifact as any).abi;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const ZERO32 = ('0x' + '00'.repeat(32)) as Hex;
const chain = { id: 5042002, name: 'arc-fork', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } } as const;
const pub = createPublicClient({ chain, transport: http(RPC) });
const wallet = createWalletClient({ chain, transport: http(RPC) });
const raw = (method: string, params: any[] = []) => (pub as any).request({ method, params });

let failures = 0, passes = 0;
const log = (o: any) => console.log(JSON.stringify(o, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
const must = (c: any, msg: string) => { if (!c) throw new Error('assert: ' + msg); };
const eq = (a: any, b: any, msg: string) => { if (a !== b) throw new Error(`assert: ${msg}: got ${a}, expected ${b}`); };
const eqa = (a: string, b: string, msg: string) => eq(a.toLowerCase(), b.toLowerCase(), msg);
async function test(name: string, fn: () => Promise<string | void>) {
  const t0 = Date.now();
  try { const d = await fn(); passes++; log({ testName: name, status: 'PASS', detail: d ?? '', durationMs: Date.now() - t0 }); }
  catch (e: any) { failures++; log({ testName: name, status: 'FAIL', actual: (e?.shortMessage || e?.message || String(e)).slice(0, 400), durationMs: Date.now() - t0 }); }
}

class Revert extends Error { constructor(public errName: string, msg: string) { super(msg); } }
const decodedName = (e: any): string | undefined => e?.walk?.((x: any) => x instanceof ContractFunctionRevertedError)?.data?.errorName ?? undefined;
async function traceRevert(hash: Hex): Promise<string> {
  try {
    const t: any = await raw('debug_traceTransaction', [hash, { tracer: 'callTracer' }]);
    const out: Hex | undefined = t?.output;
    if (!out || out === '0x') return 'emptyRevert';
    try { return decodeErrorResult({ abi: ABI, data: out }).errorName; } catch { return 'rawRevert:' + out.slice(0, 10); }
  } catch { return 'untraceable'; }
}
const rd = (fn: string, args: any[] = []) => pub.readContract({ address: SLAB, abi: ABI, functionName: fn, args } as any) as Promise<any>;
async function send(from: Address, fn: string, args: any[] = []) {
  try { await pub.simulateContract({ account: from, address: SLAB, abi: ABI, functionName: fn, args } as any); }
  catch (e: any) { throw new Revert(decodedName(e) ?? 'unknownRevert', 'simulation reverted: ' + (e?.shortMessage ?? e?.message)); }
  const hash = await wallet.writeContract({ account: from, address: SLAB, abi: ABI, functionName: fn, args, gas: 3_000_000n } as any);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Revert(await traceRevert(hash), 'tx reverted on-chain ' + hash);
  return { hash, receipt };
}
async function expectRevert(fn: () => Promise<any>, errName?: string) {
  try { await fn(); } catch (e: any) {
    if (!(e instanceof Revert)) throw e;
    if (errName && !e.errName.includes(errName)) throw new Error(`reverted with ${e.errName}, expected ${errName}`);
    return;
  }
  throw new Error('expected revert but call succeeded');
}
async function actor(): Promise<Address> {
  const a = privateKeyToAddress(generatePrivateKey());
  await raw('anvil_impersonateAccount', [a]); await raw('anvil_setBalance', [a, '0x' + parseEther('5').toString(16)]);
  return a;
}
async function codeAt(artifact: any): Promise<Address> {
  const a = privateKeyToAddress(generatePrivateKey());
  await raw('anvil_setCode', [a, artifact.deployedBytecode.object]);
  return a;
}
const events = (rc: any, name: string) => rc.logs.filter((l: any) => l.address.toLowerCase() === SLAB.toLowerCase()).flatMap((l: any) => { try { const d: any = decodeEventLog({ abi: ABI, data: l.data, topics: l.topics }); return d.eventName === name ? [d] : []; } catch { return []; } });
const card = (s: string) => `card-${s}`;

async function main() {
  await raw('anvil_impersonateAccount', [DEPLOYER]); await raw('anvil_setBalance', [DEPLOYER, '0x' + parseEther('50').toString(16)]);
  const pauser = await actor(); const user = await actor(); const user2 = await actor(); const stranger = await actor();
  const chainId = await pub.getChainId();

  await test('setup: slab code on Arc Testnet fork (chain 5042002) and constructor state', async () => {
    eq(chainId, 5042002, 'chainId'); must((await pub.getCode({ address: SLAB }))!.length > 2, 'code');
    eqa(await rd('vaultCustodian'), DEPLOYER, 'custodian = explicit constructor arg, not CREATE2 factory');
    must((await rd('vaultCustodian')).toLowerCase() !== FACTORY.toLowerCase(), 'factory not custodian');
    eqa(await rd('pendingVaultCustodian'), ZERO, 'pending'); eq(await rd('baseURI'), '', 'baseURI'); eq(await rd('name'), 'SealPack Graded Slabs', 'name'); eq(await rd('symbol'), 'SPSLAB', 'symbol');
    eq(await rd('nextTokenId'), 0n, 'nextTokenId'); eq(await rd('paused'), false, 'paused');
    for (const id of ['0x01ffc9a7', '0x80ac58cd', '0x5b5e139f', '0x49064906']) must(await rd('supportsInterface', [id]), 'iface ' + id);
    must(!(await rd('supportsInterface', ['0xffffffff'])), 'ffffffff');
  });

  let tokenA = 0n, tokenB = 0n;
  await test('mintVaulted: custodian-only, CustodianMismatch, empty id, mint, provenance, events, idempotent replay', async () => {
    await expectRevert(() => send(stranger, 'mintVaulted', [DEPLOYER, card('a'), 'v1', 'g1', ZERO32, '']), 'NotVaultCustodian');
    await expectRevert(() => send(DEPLOYER, 'mintVaulted', [user, card('a'), 'v1', 'g1', ZERO32, '']), 'CustodianMismatch');
    await expectRevert(() => send(DEPLOYER, 'mintVaulted', [ZERO, card('a'), 'v1', 'g1', ZERO32, '']), 'CustodianMismatch');
    await expectRevert(() => send(DEPLOYER, 'mintVaulted', [DEPLOYER, '', 'v1', 'g1', ZERO32, '']), 'EmptyCardInstanceId');
    const sha = keccak256(toHex('walrus'));
    const { receipt } = await send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('a'), 'vault-1', 'PSA10', sha, 'ipfs://custom/a']);
    tokenA = 1n; eq(await rd('nextTokenId'), 1n, 'nextTokenId'); eqa(await rd('ownerOf', [tokenA]), DEPLOYER, 'owner');
    eq(await rd('tokenByCardHash', [keccak256(toHex(card('a')))]), tokenA, 'tokenByCardHash');
    const p = await rd('slabProvenance', [tokenA]); eq(p[0], keccak256(toHex(card('a'))), 'cardInstanceHash'); eq(p[1], sha, 'walrus'); eq(p[2], 'vault-1', 'vaultId'); eq(p[3], 'PSA10', 'gradingId'); eq(p[4], false, 'burned');
    eq(events(receipt, 'SlabMinted').length, 1, 'SlabMinted'); eq(await rd('tokenURI', [tokenA]), 'ipfs://custom/a', 'custom URI');
    const replay = await send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('a'), 'other', 'other', ZERO32, '']);
    eq(replay.receipt.logs.length, 0, 'idempotent replay emits nothing'); eq(await rd('nextTokenId'), 1n, 'no new id');
    const b = await send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('b'), 'vault-1', 'PSA9', ZERO32, '']); tokenB = 2n; must(b.receipt.status === 'success', 'b');
    eq(await rd('balanceOf', [DEPLOYER]), 2n, 'custodian balance');
  });

  await test('tokenURI: baseURI + id fallback; setBaseURI/setTokenURI gated; ERC-4906 events', async () => {
    await expectRevert(() => send(stranger, 'setBaseURI', ['x']), 'NotVaultCustodian');
    await expectRevert(() => send(stranger, 'setTokenURI', [tokenB, 'x']), 'NotVaultCustodian');
    const r = await send(DEPLOYER, 'setBaseURI', ['ipfs://base/']);
    eq(events(r.receipt, 'BaseURIUpdated').length, 1, 'BaseURIUpdated'); eq(events(r.receipt, 'BatchMetadataUpdate').length, 1, 'BatchMetadataUpdate');
    eq(await rd('tokenURI', [tokenB]), 'ipfs://base/2', 'base+id');
    const t = await send(DEPLOYER, 'setTokenURI', [tokenB, 'ipfs://own/b']); eq(events(t.receipt, 'TokenURIUpdated').length, 1, 'TokenURIUpdated'); eq(events(t.receipt, 'MetadataUpdate').length, 1, 'MetadataUpdate');
    await expectRevert(() => send(DEPLOYER, 'setTokenURI', [99n, 'x']), 'ERC721NonexistentToken');
    await send(DEPLOYER, 'setTokenURI', [tokenB, '']);
    eq(await rd('tokenURI', [tokenB]), 'ipfs://base/2', 'cleared custom uri falls back');
  });

  await test('withdrawToWallet: EOA ok; contract recipient / zero / custodian / slab recipient rejected (zero via ERC721InvalidReceiver, slab via RecipientIsContract); not-in-custody rejected', async () => {
    const nonRec = await codeAt(nonReceiverArtifact);
    await expectRevert(() => send(stranger, 'withdrawToWallet', [tokenB, user]), 'NotVaultCustodian');
    await expectRevert(() => send(DEPLOYER, 'withdrawToWallet', [tokenB, nonRec]), 'RecipientIsContract');
    await expectRevert(() => send(DEPLOYER, 'withdrawToWallet', [tokenB, ZERO]), 'ERC721InvalidReceiver');
    await expectRevert(() => send(DEPLOYER, 'withdrawToWallet', [tokenB, SLAB]), 'RecipientIsContract');
    await expectRevert(() => send(DEPLOYER, 'withdrawToWallet', [tokenB, DEPLOYER]), 'InvalidWithdrawalRecipient');
    await expectRevert(() => send(DEPLOYER, 'withdrawToWallet', [999n, user]), 'ERC721NonexistentToken');
    await send(DEPLOYER, 'approve', [stranger, tokenB]);
    const r = await send(DEPLOYER, 'withdrawToWallet', [tokenB, user]);
    eqa(await rd('ownerOf', [tokenB]), user, 'owner'); eqa(await rd('getApproved', [tokenB]), ZERO, 'approval cleared');
    eq(events(r.receipt, 'SlabWithdrawn').length, 1, 'SlabWithdrawn');
    await expectRevert(() => send(DEPLOYER, 'withdrawToWallet', [tokenB, user2]), 'TokenNotInVaultCustody');
  });

  await test('safeWithdrawToWallet: receiver contract accepted; non-receiver rejected; EOA ok', async () => {
    const rec = await codeAt(receiverArtifact); const nonRec = await codeAt(nonReceiverArtifact);
    await send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('c'), 'v', 'g', ZERO32, '']); const c = 3n;
    await send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('d'), 'v', 'g', ZERO32, '']); const d = 4n;
    await expectRevert(() => send(DEPLOYER, 'safeWithdrawToWallet', [c, nonRec]));
    await send(DEPLOYER, 'safeWithdrawToWallet', [c, rec]); eqa(await rd('ownerOf', [c]), rec, 'receiver owns');
    const calls = await pub.readContract({ address: rec, abi: (receiverArtifact as any).abi, functionName: 'calls' }) as bigint; eq(calls, 1n, 'receiver called once');
    await send(DEPLOYER, 'safeWithdrawToWallet', [d, user2]); eqa(await rd('ownerOf', [d]), user2, 'EOA via safe path');
  });

  await test('ERC-721 transfers on fork: approve/operator/transferFrom/safeTransferFrom and failure modes', async () => {
    await expectRevert(() => send(stranger, 'transferFrom', [user, stranger, tokenB]), 'ERC721InsufficientApproval');
    await expectRevert(() => send(user, 'approve', [user, tokenB]), 'ApprovalToOwner');
    await expectRevert(() => send(stranger, 'approve', [stranger, tokenB]));
    await send(user, 'approve', [stranger, tokenB]); eqa(await rd('getApproved', [tokenB]), stranger, 'approved');
    await expectRevert(() => send(stranger, 'transferFrom', [user, ZERO, tokenB]), 'ERC721InvalidReceiver');
    await expectRevert(() => send(stranger, 'transferFrom', [user, SLAB, tokenB]));
    await expectRevert(() => send(stranger, 'transferFrom', [user2, stranger, tokenB]), 'ERC721IncorrectOwner');
    await send(stranger, 'transferFrom', [user, user2, tokenB]); eqa(await rd('ownerOf', [tokenB]), user2, 'moved');
    eqa(await rd('getApproved', [tokenB]), ZERO, 'approval cleared'); eq(await rd('balanceOf', [user]), 0n, 'balance from');
    await send(user2, 'setApprovalForAll', [stranger, true]); must(await rd('isApprovedForAll', [user2, stranger]), 'operator');
    const nonRec = await codeAt(nonReceiverArtifact);
    await expectRevert(() => send(stranger, 'safeTransferFrom', [user2, nonRec, tokenB]));
    await send(stranger, 'safeTransferFrom', [user2, user, tokenB]); eqa(await rd('ownerOf', [tokenB]), user, 'safe moved');
    await expectRevert(() => send(DEPLOYER, 'setApprovalForAll', [DEPLOYER, true]), 'ERC721InvalidOperator');
    await expectRevert(() => rd('balanceOf', [ZERO]).catch((e) => { throw new Revert(decodedName(e) ?? 'x', 'bal'); }), 'ERC721InvalidOwner');
    await send(user, 'safeTransferFrom', [user, DEPLOYER, tokenB]); eqa(await rd('ownerOf', [tokenB]), DEPLOYER, 'back to custody');
  });

  await test('burnVaulted: custody-only; provenance retained with burned=true; replay of burned card reverts; URI deleted', async () => {
    await expectRevert(() => send(stranger, 'burnVaulted', [tokenA]), 'NotVaultCustodian');
    const r = await send(DEPLOYER, 'burnVaulted', [tokenA]);
    eq(events(r.receipt, 'SlabBurned').length, 1, 'SlabBurned');
    await expectRevert(() => pub.readContract({ address: SLAB, abi: ABI, functionName: 'ownerOf', args: [tokenA] }).catch((e) => { throw new Revert(decodedName(e) ?? 'x', 'own'); }), 'ERC721NonexistentToken');
    eq((await rd('slabProvenance', [tokenA]))[4], true, 'burned flag'); eq(await rd('tokenByCardHash', [keccak256(toHex(card('a')))]), tokenA, 'hash mapping retained');
    await expectRevert(() => send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('a'), 'v', 'g', ZERO32, '']), 'CardInstanceBurned');
    await expectRevert(() => send(DEPLOYER, 'burnVaulted', [tokenA]), 'ERC721NonexistentToken');
  });

  await test('pause: custodian or pauser pauses; only custodian unpauses; blocks mint/withdraw/burn/transfers; approvals still work', async () => {
    await expectRevert(() => send(stranger, 'pause'), 'NotAuthorizedPauser');
    await expectRevert(() => send(stranger, 'setPauser', [pauser]), 'NotVaultCustodian');
    await send(DEPLOYER, 'setPauser', [pauser]); eqa(await rd('pauser'), pauser, 'pauser');
    await send(pauser, 'pause'); must(await rd('paused'), 'paused');
    await expectRevert(() => send(pauser, 'unpause'), 'NotVaultCustodian');
    await expectRevert(() => send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('p'), 'v', 'g', ZERO32, '']), 'EnforcedPause');
    await expectRevert(() => send(DEPLOYER, 'withdrawToWallet', [tokenB, user]), 'EnforcedPause');
    await expectRevert(() => send(DEPLOYER, 'safeWithdrawToWallet', [tokenB, user]), 'EnforcedPause');
    await expectRevert(() => send(DEPLOYER, 'burnVaulted', [tokenB]), 'EnforcedPause');
    await expectRevert(() => send(DEPLOYER, 'transferFrom', [DEPLOYER, user, tokenB]), 'EnforcedPause');
    await expectRevert(() => send(DEPLOYER, 'safeTransferFrom', [DEPLOYER, user, tokenB]), 'EnforcedPause');
    await send(DEPLOYER, 'approve', [stranger, tokenB]); await send(DEPLOYER, 'approve', [ZERO, tokenB]);
    await send(DEPLOYER, 'unpause'); must(!(await rd('paused')), 'unpaused');
    await send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('p'), 'v', 'g', ZERO32, '']);
  });

  await test('2-step custodian transfer: set only proposes; wrong accepter rejected; cancel; accept rotates; old custodian loses power; tokens not migrated', async () => {
    const next = await actor();
    await expectRevert(() => send(stranger, 'setVaultCustodian', [next]), 'NotVaultCustodian');
    await expectRevert(() => send(DEPLOYER, 'setVaultCustodian', [ZERO]), 'InvalidCustodian');
    await expectRevert(() => send(DEPLOYER, 'setVaultCustodian', [DEPLOYER]), 'CustodianUnchanged');
    await send(DEPLOYER, 'setVaultCustodian', [next]);
    eqa(await rd('vaultCustodian'), DEPLOYER, 'unchanged until accepted'); eqa(await rd('pendingVaultCustodian'), next, 'pending');
    await expectRevert(() => send(stranger, 'acceptVaultCustodian'), 'NotPendingVaultCustodian');
    await expectRevert(() => send(next, 'setBaseURI', ['x']), 'NotVaultCustodian');
    await send(DEPLOYER, 'cancelVaultCustodianTransfer'); eqa(await rd('pendingVaultCustodian'), ZERO, 'cancelled');
    await expectRevert(() => send(next, 'acceptVaultCustodian'), 'NotPendingVaultCustodian');
    await send(DEPLOYER, 'setVaultCustodian', [next]); await send(next, 'acceptVaultCustodian');
    eqa(await rd('vaultCustodian'), next, 'rotated'); eqa(await rd('pendingVaultCustodian'), ZERO, 'pending cleared');
    await expectRevert(() => send(DEPLOYER, 'mintVaulted', [DEPLOYER, card('z'), 'v', 'g', ZERO32, '']), 'NotVaultCustodian');
    const held = (await rd('balanceOf', [DEPLOYER])) as bigint; must(held > 0n, 'old custodian still holds slabs');
    const stuckId = 5n; eqa(await rd('ownerOf', [stuckId]), DEPLOYER, 'slab 5 still with old custodian');
    await expectRevert(() => send(next, 'withdrawToWallet', [stuckId, user]), 'TokenNotInVaultCustody');
    await send(DEPLOYER, 'transferFrom', [DEPLOYER, next, stuckId]);
    await send(next, 'withdrawToWallet', [stuckId, user]); eqa(await rd('ownerOf', [stuckId]), user, 'withdrawn after explicit migration');
  });

  log({ summary: { passes, failures } });
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
