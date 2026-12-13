#!/usr/bin/env node
// Stdio MCP proxy for chrome-devtools-mcp. Before forwarding each tools/call it makes sure the
// dedicated browser is running (cheap loopback probe), so the browser starts lazily on first use
// and recovers after a restart or a headed/headless switch. Everything else passes through as-is.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensure, PORT, ROOT } from './cbs.mjs';

const cfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { return {}; } })();
const pkg = cfg.cdmPackage || path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'chrome-devtools-mcp');
const entry = path.join(pkg, 'out', 'Default', 'gen', 'src', 'bin', 'chrome-devtools-mcp.js');

const child = spawn(process.execPath, [
  entry,
  `--browserUrl=http://127.0.0.1:${PORT}`,
  '--no-usage-statistics',
  '--no-performance-crux',
  ...process.argv.slice(2),
], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1' } });

// Write whole lines only, so proxy-generated replies never interleave with the child's output.
function lines(stream, onLine) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
  stream.on('end', () => { if (buf) onLine(buf); });
}
lines(child.stdout, (l) => process.stdout.write(l + '\n'));

let queue = Promise.resolve();
lines(process.stdin, (line) => {
  queue = queue.then(async () => {
    let msg;
    try { msg = JSON.parse(line); } catch { /* not JSON: pass through */ }
    if (msg?.method === 'tools/call') {
      try { await ensure(); } catch (e) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: `Dedicated browser unavailable: ${e.message}` }] } }) + '\n');
        return;
      }
    }
    child.stdin.write(line + '\n');
  });
});
process.stdin.on('end', () => queue.then(() => child.stdin.end()));
child.on('exit', (code) => process.exit(code ?? 0));
