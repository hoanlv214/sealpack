/**
 * Arc Testnet fork verification runner.
 *
 * For each target it starts a fresh fork (deploys the contract through the Create2Factory on a fork of
 * Arc Testnet with the real USDC state), runs the matching integration script against it, and ALWAYS tears the
 * fork process group down in a `finally` block (also on SIGINT/SIGTERM and unexpected errors).
 *
 *   bun run contracts/test-integration/run-fork-verify.ts            # both targets
 *   bun run contracts/test-integration/run-fork-verify.ts router     # one target
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';

const APP = '/home/user/app';
const LOG = `${APP}/contracts/test-integration/last-run.log`;
const TARGETS: Record<string, { contract: string; args: string; script: string }> = {
  router: { contract: 'SealPackVaultRouter', args: '["$DEPLOYER","$DEPLOYER","$DEPLOYER"]', script: 'SealPackVaultRouter.integration.test.ts' },
  slab: { contract: 'SealPackSlab', args: '["","$DEPLOYER"]', script: 'SealPackSlab.integration.test.ts' },
};

type Ready = { forkRpcUrl: string; predictedAddress: string; deployerAddress: string; factory: string; forkBinary?: string };
const live = new Set<ChildProcess>();

function note(s: string) { console.log(s); appendFileSync(LOG, s + '\n'); }

async function killGroup(child: ChildProcess) {
  if (!child.pid) return;
  const exited = new Promise<void>((res) => child.once('exit', () => res()));
  try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
  const timeout = new Promise<void>((res) => setTimeout(res, 8000));
  await Promise.race([exited, timeout]);
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  live.delete(child);
}
function leftoverForks(): string {
  const r = spawnSync('bash', ['-c', "pgrep -af 'anvil-arc|compass-deploy.ts' | grep -v pgrep | cut -c1-80"], { encoding: 'utf8' });
  return (r.stdout || '').trim();
}

async function startFork(t: { contract: string; args: string }): Promise<{ child: ChildProcess; ready: Ready }> {
  const child = spawn('bun', ['run', 'compass:deploy', t.contract, t.args, '--mode', 'verify', '--blockchain', 'ARC-TESTNET', '--compass-chain', 'Arc_Testnet'], {
    cwd: APP, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  live.add(child);
  let out = '';
  const ready = await new Promise<Ready>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fork did not become ready in 240s\n' + out.slice(-800))), 240_000);
    const onData = (b: Buffer) => {
      out += b.toString();
      const i = out.indexOf('"status": "fork-ready"');
      if (i < 0) return;
      const start = out.lastIndexOf('{', i); const end = out.indexOf('\n}', i);
      if (start < 0 || end < 0) return;
      clearTimeout(timer);
      try { resolve(JSON.parse(out.slice(start, end + 2))); } catch (e) { reject(e); }
    };
    child.stdout!.on('data', onData); child.stderr!.on('data', onData);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`fork process exited early (code ${code})\n` + out.slice(-800).replace(/_rpc_token=[^&"\s]+/g, '_rpc_token=REDACTED'))); });
  });
  return { child, ready };
}

async function runTarget(key: string): Promise<{ passes: number; failures: number }> {
  const t = TARGETS[key];
  note(`\n=== ${t.contract}: starting Arc Testnet fork ===`);
  let child: ChildProcess | undefined;
  try {
    const started = await startFork(t);
    child = started.child;
    const r = started.ready;
    note(`fork ready: binary=${r.forkBinary ?? 'n/a'} target=${r.predictedAddress} deployer=${r.deployerAddress}`);
    const res = spawnSync('bun', ['run', `${APP}/contracts/test-integration/${t.script}`], {
      cwd: APP, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, FORK_RPC: r.forkRpcUrl, FORK_TARGET: r.predictedAddress, FORK_DEPLOYER: r.deployerAddress, FORK_FACTORY: r.factory },
    });
    note(res.stdout ?? ''); if (res.stderr) note(res.stderr);
    const m = [...(res.stdout ?? '').matchAll(/"summary":\{"passes":(\d+),"failures":(\d+)\}/g)].pop();
    if (!m) return { passes: 0, failures: 1 };
    return { passes: Number(m[1]), failures: Number(m[2]) };
  } finally {
    if (child) await killGroup(child);
    note(`=== ${t.contract}: fork torn down ===`);
  }
}

async function main() {
  writeFileSync(LOG, `fork verification run ${new Date().toISOString()}\n`);
  const keys = process.argv[2] ? [process.argv[2]] : ['router', 'slab'];
  const cleanup = async () => { await Promise.all([...live].map(killGroup)); };
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { cleanup().finally(() => process.exit(130)); });
  let totalP = 0, totalF = 0;
  try {
    for (const k of keys) { const { passes, failures } = await runTarget(k); totalP += passes; totalF += failures; note(`${k}: ${passes} passed, ${failures} failed`); }
  } finally {
    await cleanup();
    const left = leftoverForks();
    note(`leftover fork processes after teardown: ${left || 'none'}`);
  }
  note(`TOTAL: ${totalP} passed, ${totalF} failed`);
  process.exit(totalF ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
