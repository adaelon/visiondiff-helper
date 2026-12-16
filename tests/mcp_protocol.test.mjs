import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAppServer } from "../server/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SCRIPT = path.join(__dirname, "..", "mcp", "loltutor_mcp.mjs");

class StdioMcpClient {
  constructor(port, useContentLength = false) {
    this.useContentLength = useContentLength;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.proc = spawn(process.execPath, [MCP_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LOLTUTOR_PORT: String(port) },
    });
    this.proc.stdout.on("data", (chunk) => this._onData(chunk));
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length > 0) {
      if (this.useContentLength) {
        const sep = this.buf.indexOf("\r\n\r\n");
        if (sep === -1) return;
        const header = this.buf.subarray(0, sep).toString("utf8");
        const m = header.match(/Content-Length:\s*(\d+)/i);
        const len = Number(m[1]);
        if (this.buf.length < sep + 4 + len) return;
        const body = this.buf.subarray(sep + 4, sep + 4 + len).toString("utf8");
        this.buf = this.buf.subarray(sep + 4 + len);
        this._resolveMsg(JSON.parse(body));
      } else {
        const nl = this.buf.indexOf(0x0a);
        if (nl === -1) return;
        const line = this.buf.subarray(0, nl).toString("utf8").trim();
        this.buf = this.buf.subarray(nl + 1);
        if (line) this._resolveMsg(JSON.parse(line));
      }
    }
  }

  _resolveMsg(msg) {
    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p.rej(new Error(msg.error.message));
      else p.res(msg.result);
    }
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      if (this.useContentLength) {
        const bl = Buffer.byteLength(payload, "utf8");
        this.proc.stdin.write(`Content-Length: ${bl}\r\n\r\n${payload}`);
      } else {
        this.proc.stdin.write(`${payload}\n`);
      }
    });
  }

  async callTool(name, args = {}) {
    const res = await this.request("tools/call", { name, arguments: args });
    assert.equal(res.isError, false, `MCP tool ${name} returned error: ${res.content?.[0]?.text}`);
    return JSON.parse(res.content[0].text);
  }

  close() {
    try {
      this.proc.kill();
    } catch {}
  }
}

test("1. MCP JSON-RPC 2.0 双协议兼容：支持 newline stdio 与 Content-Length 握手及 9 项教练工具枚举", async () => {
  const srv = createAppServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();

  const clientNl = new StdioMcpClient(port, false);
  const clientCl = new StdioMcpClient(port, true);
  try {
    const init1 = await clientNl.request("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(init1.serverInfo.name, "loltutor");
    const tools1 = await clientNl.request("tools/list");
    assert.equal(tools1.tools.length, 9);

    const init2 = await clientCl.request("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(init2.serverInfo.name, "loltutor");
    const tools2 = await clientCl.request("tools/list");
    assert.equal(tools2.tools.length, 9);
  } finally {
    clientNl.close();
    clientCl.close();
    await new Promise((r) => srv.close(r));
  }
});

test("2. MCP <-> 8K 沙盘双向实时闭环：.rofl 元数据解析、死局自动回拨、浏览器拖子同步、反事实推演与 SSE 聚光灯推送", async () => {
  const srv = createAppServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const mcp = new StdioMcpClient(port, false);

  // Subscribe an SSE client just like the browser's EventSource('/api/events')
  const sseEvents = [];
  const sseReq = http.get(`${baseUrl}/api/events`, (res) => {
    let chunkStr = "";
    res.on("data", (d) => {
      chunkStr += d.toString("utf8");
      const parts = chunkStr.split("\n\n");
      chunkStr = parts.pop() || "";
      for (const p of parts) {
        const line = p.split("\n").find((l) => l.startsWith("data: "));
        if (line) sseEvents.push(JSON.parse(line.slice(6)));
      }
    });
  });

  try {
    await mcp.request("initialize", { protocolVersion: "2024-11-05" });

    // A) List scenarios & real local .rofl files
    const listOut = await mcp.callTool("lol_list_replays_and_scenarios", { roflLimit: 4 });
    assert.ok(listOut.scenarios.length >= 2, "应列出至少 2 个内置召唤师峡谷复盘场景");
    assert.ok(Array.isArray(listOut.localRoflReplays), "应返回本地 .rofl 录像列表");
    if (listOut.localRoflReplays.length > 0) {
      assert.equal(listOut.localRoflReplays[0].participantCount, 10, "真实 .rofl 应解析出 10 名对局玩家");
    }

    // B) Open death timestamp 03:42 via natural language -> verify auto-rewind to 03:18 decision point!
    const opened = await mcp.callTool("lol_open_scenario", {
      query: "复盘3分42秒上路贾克斯被盲僧抓死那波",
      timeSec: "03:42",
    });
    assert.equal(opened.scenarioId, "top_lee_gank_0342");
    assert.equal(opened.clock, "03:18", "阵亡时刻 03:42 必须自动回拨至最后可挽回决策点 03:18");
    assert.ok(opened.rewoundNote && opened.rewoundNote.includes("03:18"));
    assert.ok(opened.physicsReferee.safetyMarginSec < 0, "初始压深站位逃生余量应为负数");
    assert.ok(opened.enemyPovLedger.hiddenFromEnemyCount >= 1, "迷雾隔离必须过滤未露头我方友军");

    // C) Simulate user dragging `blue_top` (Jax) back toward Blue Top T1 in the browser!
    const dragRes = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        updatedBy: "browser",
        overrides: {
          positions: { blue_top: { x: 1750, y: 11550 } },
          hpPcts: {},
          addedEntities: [],
          removedIds: [],
        },
      }),
    });
    assert.equal(dragRes.status, 200);

    // D) MCP calls `lol_get_board_state` -> immediately sees user's browser drag & improved safety margin!
    const afterDrag = await mcp.callTool("lol_get_board_state", {});
    assert.equal(afterDrag.userOverridesCount, 1, "MCP 必须立刻读取到用户在网页上的鼠标拖子微调");
    const jaxUnit = afterDrag.units.find((u) => u.id === "blue_top");
    assert.equal(jaxUnit.x, 1750);
    assert.ok(
      afterDrag.physicsReferee.safetyMarginSec > opened.physicsReferee.safetyMarginSec + 4.0,
      "贾克斯后撤后 A* 逃生净余量必须显著改善"
    );

    // E) MCP equips items onto Jax (`三相之力` + `水银之靴`) & spawns `凯特琳` + `疾射火炮` (650+150=800 range)!
    const jaxEquipped = await mcp.callTool("lol_update_champion_loadout", {
      entityId: "blue_top",
      level: 11,
      items: ["三相之力", "水银之靴"],
    });
    assert.equal(jaxEquipped.ok, true);
    assert.equal(jaxEquipped.updatedChampion.level, 11);
    assert.equal(jaxEquipped.updatedChampion.moveSpeed, 395, "贾克斯350基础移速 + 水银鞋45移速应等于395");
    assert.equal(jaxEquipped.updatedChampion.abilityHaste, 15, "三相之力应提供15技能急速");
    assert.ok(jaxEquipped.afterSafetyMarginSec > jaxEquipped.beforeSafetyMarginSec, "穿鞋提升移速后A*逃生余量必须进一步增加");

    const caitSpawned = await mcp.callTool("lol_update_champion_loadout", {
      spawnChampion: {
        champion: "凯特琳",
        team: "blue",
        x: 3100,
        y: 12100,
        level: 13,
        items: ["疾射火炮", "无尽之刃"],
      },
    });
    assert.equal(caitSpawned.updatedChampion.champion, "Caitlyn");
    assert.equal(caitSpawned.updatedChampion.attackRange, 800, "女警650基础手长 + 疾射火炮上限150码应达800码");

    // F) MCP calls `lol_simulate_counterfactual` + `lol_focus_spotlight` -> verify SSE push to browser!
    const sim = await mcp.callTool("lol_simulate_counterfactual", {
      addWard: {
        team: "blue",
        kind: "stealth_ward",
        x: 4180,
        y: 10980,
        label: "河道口避真眼预警眼",
      },
      showAsSpotlight: true,
    });
    assert.equal(sim.newWardWasJammedByEnemyControlWard, false, "新河道口眼位应成功避开三角草真眼 900 码致盲圈");

    await mcp.callTool("lol_focus_spotlight", {
      mode: "jungler_trail",
      centerX: 5200,
      centerY: 11200,
      zoom: 2.5,
      caption: "盲僧 03:15 红Buff (+20 CS) 刷空上半区后绕三角草出招",
    });

    await new Promise((r) => setTimeout(r, 80));
    const latestSse = sseEvents[sseEvents.length - 1];
    assert.ok(latestSse, "SSE 客户端必须收到实时推送");
    assert.equal(latestSse.spotlight?.mode, "jungler_trail");
    assert.equal(latestSse.camera?.zoom, 2.5);
  } finally {
    sseReq.destroy();
    mcp.close();
    await new Promise((r) => srv.close(r));
  }
});

test("3. 海克斯大乱斗(海斗)构筑复盘闭环：邪教正联动识别、吸血习性×狂徒负联动拦截、绑定装备检测与前排穿透换装数学证明", async () => {
  const srv = createAppServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  const mcp = new StdioMcpClient(port, false);

  try {
    await mcp.request("initialize", { protocolVersion: "2024-11-05" });

    // A) Cult Positive Synergy: Morgana with 死亡之环(1015) + 砸开那颗蛋(1418) + 坚韧(1064) + 会心治疗(1118) + 狂徒/振奋/歌之权冠
    const cultAudit = await mcp.callTool("lol_analyze_hex_aram_build", {
      customBuild: {
        champion: "莫甘娜",
        level: 16,
        augments: [1015, 1418, 1064, 1118],
        items: ["海利亚的回响", "歌之权冠", "狂徒铠甲", "振奋盔甲", "无终恨意", "骑士之誓"],
        enemies: [
          { champion: "奥恩", level: 16, items: ["心之钢", "狂徒铠甲", "水银之靴"], augments: [1041] },
        ],
      },
    });
    assert.ok(
      cultAudit.buildAudit.synergyScore >= 85,
      `莫甘娜死亡之环+坚韧+会心治疗邪教闭环协同分必须 >= 85，实际=${cultAudit.buildAudit.synergyScore}`
    );
    assert.ok(
      cultAudit.buildAudit.synergyHits.some((h) => h.rule.includes("回血电疗永动机")),
      "必须识别出死亡之环回血转伤邪教闭环，而非套用OP.GG常规法强教条"
    );

    // B) Fatal Anti-Synergy + Missing Bound Item + 0% ArPen into Armor Tank:
    // Yasuo with 吸血习性(1346) + 升级：收集者(1320, WITHOUT buying 收集者!) + 狂徒铠甲(3083) vs 260-Armor Malphite!
    const badAudit = await mcp.callTool("lol_analyze_hex_aram_build", {
      customBuild: {
        champion: "亚索",
        level: 16,
        augments: [1346, 1320],
        items: ["破败王者之刃", "狂战士胫甲", "狂徒铠甲", "无尽之刃", "巨人腰带"],
        enemies: [
          {
            champion: "墨菲特",
            level: 16,
            items: ["心之钢", "荆棘之甲", "铁板靴", "无终恨意", "狂徒铠甲"],
            augments: [1064],
          },
        ],
      },
    });
    assert.ok(
      badAudit.buildAudit.buildSins.some((s) => s.rule.includes("吸血习性废掉生命回复")),
      "必须拦截【吸血习性 × 狂徒铠甲】自废生命回复的致命负联动"
    );
    assert.ok(
      badAudit.buildAudit.buildSins.some((s) => s.rule.includes("装备绑定海克斯踏空")),
      "拿了【升级：收集者】却未买收集者必须告警踏空"
    );
    assert.ok(
      badAudit.buildAudit.counterGaps.some((g) => g.rule.includes("0% 护甲穿透")),
      "面对高护甲石头人 0% 百分比穿甲必须告警"
    );

    // C) Simulate Item Swap via `lol_simulate_hex_item_swap` on real local Hex ARAM replay (if present) or custom check
    const replays = await mcp.callTool("lol_list_replays_and_scenarios", { roflLimit: 15 });
    const yoneHex = (replays.localRoflReplays || []).find(
      (r) => r.gameMode === "HEX_ARAM" && r.participants?.some((p) => p.champion === "Yone")
    );
    if (yoneHex) {
      const swapRes = await mcp.callTool("lol_simulate_hex_item_swap", {
        roflFile: yoneHex.fileName,
        focusPlayer: "Yone",
        swaps: [{ remove: "巨人腰带", add: "凡性的提醒" }],
      });
      assert.ok(
        swapRes.vsTopTankDelta.effectiveDamageGainPct >= 25,
        `永恩将未合成巨人腰带换为凡性的提醒后对敌方石头人有效穿透伤害提升应 >= +25%，实际=${swapRes.vsTopTankDelta.effectiveDamageGainPct}%`
      );
    }
  } finally {
    mcp.close();
    await new Promise((r) => srv.close(r));
  }
});
