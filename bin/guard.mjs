#!/usr/bin/env node
// Claude Code PreToolUse hook (Bash/PowerShell) for agent-browser commands.
// 1. Blocks options that could attach to the user's personal browser or profiles.
// 2. Starts the dedicated browser (and verifies it owns port 9333) before commands that need it,
//    since agent-browser's user config attaches to 127.0.0.1:9333 with per-session pinned tabs.
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
let cmd = '';
try { cmd = JSON.parse(Buffer.concat(chunks).toString('utf8')).tool_input?.command ?? ''; } catch { process.exit(0); }
if (!/agent-browser|AGENT_BROWSER_/.test(cmd)) process.exit(0);

const deny = (reason) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
  process.exit(0);
};

const AB = String.raw`\bagent-browser(?:\.exe|\.cmd)?(?:\s+--?[\w-]+(?:[= ](?!-)\S+)?)*\s+`;
// Each segment from the agent-browser token on, so flags of a preceding program (e.g. `claude -p`) don't count.
const segments = cmd.split(/&&|\|\||;|\|/).map((s) => s.slice(s.search(/\bagent-browser/))).filter((s) => /^agent-browser/.test(s));
const ab = segments.join(' ');
const banned = [
  [/--auto-connect\b(?!\s*(=\s*)?false)/, '--auto-connect (attaches to a personal Chrome)'],
  [/--profile\b/, '--profile'],
  [/--cdp\b(?![\s=]+(?:["']?(?:https?:\/\/|ws:\/\/)?(?:127\.0\.0\.1|localhost):)?9333(?![\d.])["']?(?:\s|$))/, '--cdp other than the dedicated port 9333'],
  [/--executable-path\b/, '--executable-path'],
  [/(^|\s)(-p|--provider)(\s+|=)\S/, '--provider'],
  [new RegExp(AB + '(connect|profiles)\\b'), 'connect/profiles commands'],
  [/\bAGENT_BROWSER_(AUTO_CONNECT|CDP|PROFILE|EXECUTABLE_PATH|PROVIDER|CONFIG|PLUGINS)\b/, 'overriding browser selection via env'],
  [/--config\b/, '--config (replaces the trusted user config)'],
];
// Env overrides can be set in an earlier statement (e.g. PowerShell `$env:X=...;`), so check the whole command.
const hit = banned.find(([re]) => re.test(re.source.includes('AGENT_BROWSER_') ? cmd : ab));
if (hit) deny(`Blocked ${hit[1]}: Claude may use only the dedicated isolated browser. See skill browser-automation.`);

// Commands that never need the live browser.
const noBrowser = new RegExp(AB + '(read\\s+["\']?https?://|(skills|doctor|install|upgrade|plugin|close|session|help)\\b)|--version|-V\\b|--help');
if (segments.length && !segments.every((s) => noBrowser.test(s))) {
  try {
    const { ensure } = await import('./cbs.mjs');
    await ensure();
  } catch (e) {
    deny(`Dedicated browser unavailable: ${e.message}`);
  }
}
