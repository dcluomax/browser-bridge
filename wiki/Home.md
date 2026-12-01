<p align="center">
  <img src="https://raw.githubusercontent.com/dcluomax/browser-bridge/main/docs/assets/hero-banner.svg" alt="Browser Bridge — Local MCP Server, Browser Extension, and Python SDK" width="100%" />
</p>

Welcome to the official **Browser Bridge Wiki**!

**Browser Bridge** connects local AI coding agents (GitHub Copilot, Claude Desktop / Claude Code, Cursor, Windsurf, Cline, and any MCP client) and local Python scripts directly to **your own signed-in Microsoft Edge, Google Chrome, Brave, or Mozilla Firefox tabs** — with zero open TCP ports, explicit per-tab user consent, and automatic per-domain performance learning.

---

## Quick Navigation

| Section | Pages |
| --- | --- |
| **Start Here** | [[Getting Started]] · [[Upgrade Notes]] · [[Browser Extension Guide]] · [[MCP Client Setup]] |
| **Tools, Routines & SDK** | [[MCP Tools Reference]] · [[Site Memory and WebMCP]] · [[Python SDK and Local IPC]] |
| **Architecture & Security** | [[Architecture Deep Dive]] · [[Security and Privacy Model]] |
| **Operations & Development** | [[CLI and Troubleshooting]] · [[Versioning and Site JSON Policy]] · [[Contributing and Development]] |

---

## System Overview

<p align="center">
  <img src="https://raw.githubusercontent.com/dcluomax/browser-bridge/main/docs/assets/architecture.svg" alt="Browser Bridge system architecture and security isolation" width="100%" />
</p>

### Four Core Pillars: Local · Secure · FAST · Self-Evolving

1. **100% LOCAL — Your Real Browser & SSO:** Zero cloud relays, zero remote containers, and zero browser driver downloads. Sign in once in your normal browser and share only the specific tab you want an agent to read or assist with.
2. **ZERO-PORT SECURE — OS Isolation & 3-Layer ACLs:** Communication uses OS-enforced `CurrentUserOnly` Windows Named Pipes (`\\.\pipe\browser-bridge.<SID>.*`) and `0700`/`0600` Unix Domain Sockets — never localhost HTTP or WebSocket ports — backed by `--read-only`, Global Read-Only Lock, per-tab `Read-Only`/`Read-Write` grants, and automatic credential redaction.
3. **NATIVE FAST — ~1.5 MB Rust Binary & ~1.1 ms IPC:** Standalone native Rust host (~8 MB RAM) paired with a zero-dependency Python SDK over direct OS pipes (`~1.1 ms` median RTT), 1-RTT lazy DOM snapshots, and background focus-free screenshots.
4. **SELF-EVOLVING — 30 Timestamped `routines/*.json` Playbooks (`PATCH 0.13.Z`), `SiteLearner`, Teach Recorder & WebMCP:** Ships **30** `schemaVersion: 2` timestamped site optimization JSONs delivering **15×–1,800× network-excluded speedups** (Perplexity **`>2,400×` `0-Net` snap**, Medium **`>1,800×` `0-Net` snap / `39×` post-net**, SharePoint/Office Online **`35.9 s -> ~1.6 s`**, Weverse **`17.1×`**, Gitea/Codeberg Actions **`21.4 s -> ~450 ms`**, MuseScore **`13.3 s -> ~120 ms`**, Google Sheets **`31×–45×` `0-Net` cell R/W**, Google Search **`28×` post-net**, Google Docs **`10 ms` `0-Net` Kix `<canvas>`**, LeetCode dual-Monaco & cover fix, Azure DevOps `.bolt-page`, GitHub **`50 ms` `0-Net` README**) with upgrade auto-merge and `[STALE]` drift detection — see [[Upgrade Notes]], [[Versioning and Site JSON Policy]], and [[Site Memory and WebMCP]].
