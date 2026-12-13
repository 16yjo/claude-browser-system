#!/usr/bin/env node
// Claude Browser System (cbs): one dedicated, isolated Chrome for Testing that
// agent-browser and chrome-devtools-mcp both attach to over a loopback CDP port.
// Usage: node cbs.mjs ensure|status|stop|restart|mode [headless|headed]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROFILE = path.join(ROOT, 'BrowserProfile');
export const DOWNLOADS = path.join(ROOT, 'Downloads');
const CONFIG = path.join(ROOT, 'config.json');
const LOCK = path.join(ROOT, 'state', 'launch.lock');
const RUNNING = path.join(ROOT, 'state', 'running.json');

const readJson = (f, d = {}) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const config = () => ({ port: 9333, mode: 'headless', ...readJson(CONFIG) });
export const PORT = Number(process.env.CBS_PORT || config().port);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Prefer config.chromePath, else the newest Chrome for Testing in ROOT/chrome
// (`npx @puppeteer/browsers install chrome@stable --path <ROOT>/chrome`) or from `agent-browser install`.
// Never falls back to the system Chrome: that is the user's personal browser.
export function findChrome() {
  const c = config().chromePath;
  if (c && fs.existsSync(c)) return c;
  const found = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.toLowerCase() === 'chrome.exe' || e.name === 'chrome') found.push(p);
    }
  };
  for (const base of [path.join(ROOT, 'chrome'), path.join(os.homedir(), '.agent-browser', 'browsers')]) {
    if (fs.existsSync(base)) walk(base, 0);
  }
  found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!found.length) throw new Error(`Chrome for Testing not found. Run: npx @puppeteer/browsers install chrome@stable --path ${path.join(ROOT, 'chrome')}`);
  return found[0];
}

async function probe() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

function cdp(wsUrl, method) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const t = setTimeout(() => { ws.close(); reject(new Error('CDP timeout')); }, 3000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method }));
    ws.onmessage = (m) => { clearTimeout(t); ws.close(); resolve(JSON.parse(m.data).result); };
    ws.onerror = () => { clearTimeout(t); reject(new Error('CDP connection failed')); };
  });
}

// The browser on our port is ours only if its browser-process PID is the one we spawned with the
// dedicated --user-data-dir (recorded in running.json). Verified once per launch, then cached.
async function ownedBy(info) {
  const run = readJson(RUNNING, null);
  if (!run) return false;
  if (run.verifiedWs === info.webSocketDebuggerUrl) return true;
  try {
    const { processInfo } = await cdp(info.webSocketDebuggerUrl, 'SystemInfo.getProcessInfo');
    if (processInfo.find((p) => p.type === 'browser')?.id !== run.pid) return false;
    fs.writeFileSync(RUNNING, JSON.stringify({ ...run, verifiedWs: info.webSocketDebuggerUrl }));
    return true;
  } catch { return false; }
}

function seedProfile() {
  fs.mkdirSync(path.join(PROFILE, 'Default'), { recursive: true });
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  const prefs = path.join(PROFILE, 'Default', 'Preferences');
  if (fs.existsSync(prefs)) return;
  // First run only: downloads stay inside the system folder; never offer to save passwords.
  fs.writeFileSync(prefs, JSON.stringify({
    download: { default_directory: DOWNLOADS, prompt_for_download: false },
    savefile: { default_directory: DOWNLOADS },
    credentials_enable_service: false,
    profile: { password_manager_enabled: false },
  }));
}

function launch(mode) {
  const args = [
    `--user-data-dir=${PROFILE}`,
    `--remote-debugging-port=${PORT}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    ...(mode === 'headed' ? [] : ['--headless=new', '--window-size=1280,900']),
    'about:blank',
  ];
  const chrome = findChrome();
  const child = spawn(chrome, args, { detached: true, stdio: 'ignore', windowsHide: mode !== 'headed' });
  child.unref();
  fs.writeFileSync(RUNNING, JSON.stringify({ pid: child.pid, mode, chrome, port: PORT, started: new Date().toISOString() }));
}

// Idempotent: returns the browser WebSocket endpoint, launching the dedicated browser if needed.
export async function ensure(mode = config().mode) {
  let info = await probe();
  if (info) {
    if (!(await ownedBy(info))) throw new Error(`Port ${PORT} is served by a browser that is NOT the dedicated profile. Refusing to attach.`);
    return info.webSocketDebuggerUrl;
  }
  seedProfile();
  let fd;
  try { fd = fs.openSync(LOCK, 'wx'); } catch {
    if (Date.now() - fs.statSync(LOCK).mtimeMs > 30000) { fs.rmSync(LOCK, { force: true }); return ensure(mode); }
  }
  try {
    if (fd !== undefined) launch(mode); // else another process is launching; just wait for it
    for (let i = 0; i < 100; i++) {
      await sleep(200);
      info = await probe();
      if (info && (await ownedBy(info))) return info.webSocketDebuggerUrl;
    }
    throw new Error(`Dedicated browser did not start on port ${PORT} within 20s.`);
  } finally {
    if (fd !== undefined) { fs.closeSync(fd); fs.rmSync(LOCK, { force: true }); }
  }
}

// Graceful close via CDP so cookies and session state are flushed to the profile.
export async function stop() {
  const info = await probe();
  if (!info) return false;
  if (!(await ownedBy(info))) throw new Error(`Port ${PORT} is not the dedicated browser; not touching it.`);
  await new Promise((resolve) => {
    const ws = new WebSocket(info.webSocketDebuggerUrl);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    ws.onclose = ws.onerror = () => resolve();
    setTimeout(resolve, 5000);
  });
  for (let i = 0; i < 50 && (await probe()); i++) await sleep(200);
  return true;
}

export async function status() {
  const info = await probe();
  const run = readJson(RUNNING, null);
  return {
    running: !!info,
    dedicatedProfileVerified: info ? await ownedBy(info) : null,
    mode: info ? run?.mode : null,
    defaultMode: config().mode,
    port: PORT,
    cdp: `http://127.0.0.1:${PORT}`,
    profile: PROFILE,
    downloads: DOWNLOADS,
    browser: info?.Browser ?? null,
    chrome: (() => { try { return findChrome(); } catch (e) { return e.message; } })(),
  };
}

async function main([cmd = 'status', arg]) {
  if (cmd === 'ensure') {
    await ensure(arg === 'headed' || arg === 'headless' ? arg : undefined);
    console.log(JSON.stringify(await status(), null, 2));
  } else if (cmd === 'status') console.log(JSON.stringify(await status(), null, 2));
  else if (cmd === 'stop') console.log((await stop()) ? 'stopped' : 'not running');
  else if (cmd === 'restart') { await stop(); await ensure(arg); console.log(JSON.stringify(await status(), null, 2)); }
  else if (cmd === 'mode') {
    if (arg !== 'headed' && arg !== 'headless') throw new Error('usage: cbs mode headless|headed');
    fs.writeFileSync(CONFIG, JSON.stringify({ ...readJson(CONFIG), mode: arg }, null, 2));
    await stop();
    await ensure(arg);
    console.log(JSON.stringify(await status(), null, 2));
  } else throw new Error('usage: cbs ensure [headed|headless] | status | stop | restart [mode] | mode headless|headed');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`cbs: ${e.message}`); process.exit(1); });
}
