# Claude Browser System

A dedicated, isolated browser for AI coding agents.

AI agents that drive a browser usually attach to *your* Chrome: your cookies, your logged-in email, your bank tab. Claude Browser System gives the agent its own Chrome for Testing with its own profile, on a fixed loopback port, and a hook that blocks the agent from ever reaching your personal browser.

Two tools share the one browser:

- [agent-browser](https://www.npmjs.com/package/agent-browser) (CLI), for clicking, forms and scraping
- [chrome-devtools-mcp](https://www.npmjs.com/package/chrome-devtools-mcp) (MCP server), for console, network and performance debugging

## What you get

- **Isolation.** A separate Chrome for Testing binary and profile. It never falls back to the system Chrome.
- **Ownership check.** Before it attaches, it verifies over CDP that the browser on the port is the process it launched with the dedicated profile. A different browser on that port is refused.
- **Guard hook.** A Claude Code `PreToolUse` hook denies agent-browser options that could reach a personal browser (`--auto-connect`, `--profile`, `--cdp` to another port, `--executable-path`, `--provider`, `--config`, and env overrides).
- **Lazy start.** The browser starts on first use, headless by default. The MCP proxy starts it before each tool call if needed.
- **Persistent logins, without credentials in the agent.** Switch to a visible window, sign in yourself once, and the session stays in the dedicated profile.

## Files

| Path | What |
|---|---|
| `bin/cbs.mjs` | Launcher: `node bin/cbs.mjs status \| ensure \| stop \| restart \| mode headed \| mode headless` |
| `bin/cdm-proxy.mjs` | Stdio MCP proxy for chrome-devtools-mcp that ensures the browser is up before each `tools/call` |
| `bin/guard.mjs` | Claude Code PreToolUse hook (Bash/PowerShell) for agent-browser commands |
| `config.json` | `mode` (`headless`/`headed`), `port` (default 9333), optional `chromePath`, optional `cdmPackage` |
| `skill/SKILL.md` | Claude Code skill telling the agent how to use the browser |

Created at runtime and git-ignored: `BrowserProfile/`, `Downloads/`, `state/`, `chrome/`.

## Setup

Requires Node.js 22+ (for the built-in `WebSocket`).

```bash
git clone <this repo> claude-browser-system && cd claude-browser-system
npm i -g agent-browser chrome-devtools-mcp
npx @puppeteer/browsers install chrome@stable --path ./chrome
node bin/cbs.mjs ensure
```

Wire it into Claude Code (user level):

1. **agent-browser**: in `~/.agent-browser/config.json` set `"cdp": 9333` and `"pinTab": true`.
2. **MCP server**: add a user-scope server named `chrome-devtools` that runs `node <install-dir>/bin/cdm-proxy.mjs`.
3. **Hook**: in `~/.claude/settings.json`:

   ```json
   {
     "hooks": {
       "PreToolUse": [
         { "matcher": "Bash|PowerShell", "hooks": [{ "type": "command", "command": "node <install-dir>/bin/guard.mjs" }] }
       ]
     }
   }
   ```

4. **Skill**: copy `skill/SKILL.md` to `~/.claude/skills/browser-automation/SKILL.md` and replace `<install-dir>`.

## Signing in to a site

```bash
node bin/cbs.mjs mode headed     # visible "Chrome for Testing" window
# sign in yourself in that window
node bin/cbs.mjs mode headless
```

The agent never types passwords. The cookies stay in `BrowserProfile/`. Treat that folder like a password vault and never commit or share it.

## License

MIT
