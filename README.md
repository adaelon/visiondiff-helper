# ⚡ VisionDiff Sync Helper (`31 KB .exe`) & LoL MCP Server

> **Live 8K Interactive Replay Viewer, AI Coach & ARAM Mayhem Showcase Plaza:** **[https://visiondiff.com](https://visiondiff.com)** (中文版：**[https://visiondiff.com/zh/](https://visiondiff.com/zh/)**)

This public repository contains the **100% auditable client-side components** of [VisionDiff](https://visiondiff.com):
1. **`helper/VisionDiffHelper.cs` (`31.5 KB` Portable Windows `.exe`)** — Zero-install desktop sync bridge that reads official League Client LCU match timelines and local `Replays/*.rofl` files so **[visiondiff.com](https://visiondiff.com)** can load your matches in 1 click without hunting for files.
2. **`mcp/loltutor_mcp.mjs` (9-Tool League of Legends MCP Server)** — Standard JSON-RPC 2.0 `stdio` Model Context Protocol server connecting **Claude Code, Cursor, OpenAI Codex, and Antigravity** to deterministic 240-ray fog-of-war raycasting, 128×128 A* escape margins, and 600 ARAM Mayhem augment penetration math.

---

## 🛡 Riot Vanguard & Anti-Cheat Safety Guarantee (防封号与隐私安全架构)

Why is `VisionDiffHelper.exe` open-sourced here? So any player or security researcher can verify every single line of `helper/VisionDiffHelper.cs` (~500 lines of dependency-free C#):

- **Zero Game Memory Access**: Never attaches to `League of Legends.exe`, never reads process memory, never hooks DirectX, and never injects DLLs. 100% compliant with Riot Vanguard.
- **Official Data Sources Only**:
  1. Official Riot LCU REST API (`https://127.0.0.1:<app-port>/lol-match-history/v1/...`) post-match timelines;
  2. Unencrypted JSON trailer block inside local `Documents/League of Legends/Replays/*.rofl` files.
- **Loopback-Only Binding**: Binds strictly to `127.0.0.1:4175` (never exposed to LAN/WAN) to hand match JSON directly to your own browser tab on `https://visiondiff.com`.
- **Reproducible 31 KB Build**: Compiled using the standard `.NET Framework 4.x csc.exe` pre-installed on every Windows 10/11 PC—zero third-party packers, zero NuGet binaries:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\helper\build.ps1
  ```

---

## 🚀 Quick Start for Players (普通玩家一键使用)

1. Download **[VisionDiffHelper.exe](https://github.com/adaelon/visiondiff-helper/releases/latest)** (or click **`⚡ 同步本机 / Sync PC`** directly on **[https://visiondiff.com](https://visiondiff.com)**);
2. Double-click `VisionDiffHelper.exe` (portable `31.5 KB`, no Node.js or installation needed);
3. Click **`🚀 送到 VisionDiff 网页复盘 / 投稿`** (or keep *"Auto-open after match"* checked) — your browser opens **[visiondiff.com](https://visiondiff.com)** with full 8K fog-of-war playback, DeepSeek AI coaching, `1080×1320` social flex poster export, and 1-click Showcase Plaza submission!

---

## 🤖 Connect Claude Code / Cursor / Codex via MCP

Requires Node.js 18+ (zero `npm install` external dependencies!). Add to your `.mcp.json` or Claude Desktop config:

```json
{
  "mcpServers": {
    "visiondiff-lol": {
      "command": "node",
      "args": ["/absolute/path/to/visiondiff-helper/mcp/loltutor_mcp.mjs"]
    }
  }
}
```

### Included 9 Deterministic MCP Tools
- `lol_list_scenarios`, `lol_open_scenario`, `lol_inspect_board`, `lol_simulate_action`, `lol_push_spotlight`
- `lol_import_live_match`, `lol_audit_hex_build`, `lol_simulate_hex_swap`, `lol_lookup_hex_augment`

---

## Disclaimer
VisionDiff isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties.
