import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let stateDir: string;
let previousState: string | undefined;

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruflo-proxy-activation-'));
  previousState = process.env.RUFLO_STATE_DIR;
  process.env.RUFLO_STATE_DIR = stateDir;
  vi.resetModules();
  vi.doMock('../src/funnel/index.js', () => ({ funnelStateDir: () => stateDir }));
});

afterEach(() => {
  if (previousState === undefined) delete process.env.RUFLO_STATE_DIR;
  else process.env.RUFLO_STATE_DIR = previousState;
  fs.rmSync(stateDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('effective Meta-Proxy activation', () => {
  it('rejects a non-loopback bind before any version request', async () => {
    const { probeEffectiveProxy } = await import('../src/proxy/activation.js');
    fs.writeFileSync(path.join(stateDir, 'proxy-config.toml'), 'bind = "0.0.0.0:11435"\n');
    let fetched = false;
    await expect(probeEffectiveProxy(async () => {
      fetched = true;
      return new Response('{}');
    })).rejects.toThrow(/non-loopback/i);
    expect(fetched).toBe(false);
  });

  it('serializes two installer callers with the shared lease', async () => {
    const { acquireProxyInstallLease } = await import('../src/proxy/activation.js');
    const releaseFirst = await acquireProxyInstallLease();
    let waited = false;
    const releaseSecond = await acquireProxyInstallLease(async () => {
      waited = true;
      releaseFirst();
    });
    expect(waited).toBe(true);
    expect(fs.existsSync(path.join(stateDir, 'meta-proxy-install.lock'))).toBe(true);
    releaseSecond();
  });

  it('leaves the lease holder\'s files alone when the lease is not acquired', async () => {
    const { acquireProxyInstallLease, installAndActivateProxy } = await import('../src/proxy/activation.js');
    const { proxyBinaryPath } = await import('../src/proxy/paths.js');
    const binary = proxyBinaryPath();
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, 'new');
    fs.writeFileSync(`${binary}.rollback`, 'old');
    const release = await acquireProxyInstallLease();
    vi.useFakeTimers();
    try {
      const outcome = expect(installAndActivateProxy('1.0.0')).rejects.toThrow(/install lease\.$/);
      await vi.runAllTimersAsync();
      await outcome;
    } finally {
      vi.useRealTimers();
      release();
    }
    expect(fs.readFileSync(binary, 'utf8')).toBe('new');
    expect(fs.readFileSync(`${binary}.rollback`, 'utf8')).toBe('old');
  }, 20_000);

  it('restarts an external proxy it stopped when the install fails', async () => {
    const external = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'meta-proxy.exe' : 'meta-proxy');
    let running: number | null = 41;
    const launched: string[] = [];
    vi.doMock('node:child_process', () => ({
      spawn: (binary: string) => { launched.push(binary); running = 42; return { pid: 42, unref() {} }; },
      spawnSync: () => ({ status: 0, stdout: external }),
    }));
    vi.doMock('../src/proxy/install.js', () => ({ installProxy: async () => { throw new Error('download failed'); } }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (running === null) throw new Error('nothing listening');
      return new Response(JSON.stringify({ version: '0.9.0', pid: running }));
    });
    vi.spyOn(process, 'kill').mockImplementation(() => { running = null; return true; });
    const { installAndActivateProxy } = await import('../src/proxy/activation.js');

    await expect(installAndActivateProxy('1.0.0')).rejects.toThrow(/download failed.*restored and verified/);
    expect(launched).toEqual([external]);
  });
});
