#!/usr/bin/env node
/**
 * LoL Tutor Cross-Agent MCP Server (Antigravity / Claude Code / OpenAI Codex)
 *
 * Bridges any MCP-capable coding/chat agent bidirectionally with the local
 * 8192x8192 Real-Gameplay Summoner's Rift Tactical Sandbox (`http://127.0.0.1:4173`).
 *
 * Zero external npm dependencies required (runs on standard Node.js >= 18).
 * Auto-detects both newline-delimited JSON-RPC 2.0 (MCP 2024-11-05 / 2025-03-26 stdio)
 * and Content-Length header framing.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SCENARIOS, formatGameClock } from "../shared/scenarios.mjs";
import {
  setGameDataRegistry,
  setHexAugmentsRegistry,
  resolveItemEntry,
  resolveChampionMeta,
  resolveAugmentEntry,
} from "../shared/combat_stats.mjs";
import {
  analyzeHexBuildMatch,
  simulateHexBuildSwap,
} from "../shared/hex_build_coach.mjs";
import { listLocalRoflSummaries, parseRoflMetadata } from "./rofl_reader.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const SKILLS_DIR = path.join(ROOT_DIR, "skills");
const GAMEDATA_PATH = path.join(ROOT_DIR, "public", "assets", "gamedata.json");
const HEX_AUGMENTS_PATH = path.join(ROOT_DIR, "public", "assets", "hex_augments.json");
const GAME_DATA = fs.existsSync(GAMEDATA_PATH)
  ? JSON.parse(fs.readFileSync(GAMEDATA_PATH, "utf8"))
  : null;
const HEX_AUGMENTS = fs.existsSync(HEX_AUGMENTS_PATH)
  ? JSON.parse(fs.readFileSync(HEX_AUGMENTS_PATH, "utf8"))
  : null;
if (GAME_DATA) setGameDataRegistry(GAME_DATA);
if (HEX_AUGMENTS) setHexAugmentsRegistry(HEX_AUGMENTS);
const SANDBOX_PORT = Number(process.env.LOLTUTOR_PORT || 4173);
const SANDBOX_ORIGIN = `http://127.0.0.1:${SANDBOX_PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Auto-Start Local 8K Sandbox HTTP+SSE Daemon ----------
async function ensureSandboxDaemon() {
  try {
    const res = await fetch(`${SANDBOX_ORIGIN}/api/health`, { signal: AbortSignal.timeout(900) });
    if (res.ok) {
      const h = await res.json();
      if (h.mode === "mcp_live_8k_sandbox") return h;
    }
  } catch {
    // Daemon not running yet -> spawn detached
  }

  const serverScript = path.join(ROOT_DIR, "server", "index.mjs");
  const child = spawn(process.execPath, [serverScript], {
    cwd: ROOT_DIR,
    detached: true,
    stdio: "ignore",
    env: { ...process.env, PORT: String(SANDBOX_PORT) },
  });
  child.unref();

  for (let i = 0; i < 25; i++) {
    await sleep(140);
    try {
      const res = await fetch(`${SANDBOX_ORIGIN}/api/health`, { signal: AbortSignal.timeout(700) });
      if (res.ok) return await res.json();
    } catch {
      // Keep waiting
    }
  }
  throw new Error(`无法在 ${SANDBOX_ORIGIN} 启动 8K 战术沙盘服务，请检查端口 ${SANDBOX_PORT} 是否被占用。`);
}

async function postDaemonJson(route, payload) {
  await ensureSandboxDaemon();
  const res = await fetch(`${SANDBOX_ORIGIN}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Sandbox ${route} HTTP ${res.status}: ${txt}`);
  }
  return res.json();
}

async function getDaemonJson(route) {
  await ensureSandboxDaemon();
  const res = await fetch(`${SANDBOX_ORIGIN}${route}`);
  if (!res.ok) throw new Error(`Sandbox ${route} HTTP ${res.status}`);
  return res.json();
}

// ---------- Scenario Matching & Concise Digest Formatting ----------
function resolveScenarioFromArgs(allScenarios, { scenarioId, query }) {
  if (scenarioId) {
    const exact = allScenarios.find((s) => s.id === scenarioId);
    if (exact) return exact;
  }
  if (query) {
    const q = String(query).toLowerCase();
    let best = null;
    let bestScore = -1;
    for (const sc of allScenarios) {
      let score = 0;
      for (const kw of sc.naturalLanguageTriggers || []) {
        if (q.includes(String(kw).toLowerCase())) score += 2;
      }
      if (q.includes(sc.id.toLowerCase()) || sc.title.toLowerCase().includes(q)) score += 4;
      if (score > bestScore) {
        best = sc;
        bestScore = score;
      }
    }
    if (best && bestScore > 0) return best;
  }
  return allScenarios[0];
}

function parseClockOrSeconds(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const m = val.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
    const m2 = val.match(/(\d{1,2})\s*分\s*(\d{1,2})?/);
    if (m2) return Number(m2[1]) * 60 + Number(m2[2] || 0);
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function buildCompactBoardDigest(inspectResp) {
  const r = inspectResp.report;
  return {
    sandboxUrl: SANDBOX_ORIGIN,
    revision: inspectResp.revision,
    scenarioId: inspectResp.scenarioId,
    scenarioTitle: inspectResp.scenarioTitle,
    clock: formatGameClock(inspectResp.currentTime),
    timeSec: inspectResp.currentTime,
    visionMode: inspectResp.visionMode,
    userOverridesCount: inspectResp.userOverridesCount,
    jungleCamps: inspectResp.jungleCampsSummary || null,
    wardLedger: inspectResp.wardLedgerSummary || null,
    units: inspectResp.entitiesSummary,
    physicsReferee: r.physicsReferee,
    positioningReferee: r.positioningReferee,
    // Strictly fog-isolated enemy POV ledger (zero coordinates of allies hidden in fog!)
    enemyPovLedger: {
      isFocusPlayerVisibleToEnemy: r.enemyPovLedger.isFocusPlayerVisibleToEnemy,
      hasNearbyUnlocatedEnemyWardRisk: Boolean(r.enemyPovLedger.hasNearbyUnlocatedEnemyWardRisk),
      unlocatedEnemyWardCount: r.enemyPovLedger.unlocatedEnemyWardCount ?? 0,
      hiddenFromEnemyCount: r.enemyPovLedger.hiddenFromEnemyCount,
      visibleSignals: r.enemyPovLedger.visibleSignals,
      opponentDecisionSummary: r.enemyPovLedger.opponentDecisionSummary,
    },
    skillAudit: {
      skillId: r.matchedSkill.id,
      skillTitle: r.matchedSkill.title,
      failedChecks: r.matchedSkill.checks.filter((c) => !c.passed),
      passedChecks: r.matchedSkill.checks.filter((c) => c.passed),
    },
    verifiedCounterfactual: r.counterfactual,
  };
}

function resolveHexMatchFromArgs(args = {}) {
  if (args.customBuild && args.customBuild.champion) {
    const cb = args.customBuild;
    const ch = resolveChampionMeta(cb.champion, GAME_DATA);
    const items = (cb.items || [])
      .map((x) => resolveItemEntry(x, GAME_DATA)?.id)
      .filter(Boolean);
    const augments = (cb.augments || [])
      .map((x) => resolveAugmentEntry(x, HEX_AUGMENTS)?.id)
      .filter(Boolean);
    const enemies = (cb.enemies || []).map((e, i) => {
      const ech = resolveChampionMeta(e.champion, GAME_DATA);
      return {
        riotId: e.riotId || `敌方${i + 1}`,
        champion: ech?.id || e.champion,
        team: "red",
        win: false,
        level: e.level || 16,
        items: (e.items || []).map((x) => resolveItemEntry(x, GAME_DATA)?.id).filter(Boolean),
        augments: (e.augments || []).map((x) => resolveAugmentEntry(x, HEX_AUGMENTS)?.id).filter(Boolean),
      };
    });
    return {
      fileName: "custom_hex_build_lab",
      gameMode: "HEX_ARAM",
      gameVersion: GAME_DATA?.version || "16.24",
      gameLengthSec: 1200,
      participants: [
        {
          riotId: cb.riotId || "你",
          champion: ch?.id || cb.champion,
          team: "blue",
          win: true,
          level: cb.level || 16,
          items,
          augments,
        },
        ...enemies,
      ],
    };
  }

  if (args.roflFile && fs.existsSync(args.roflFile)) {
    return parseRoflMetadata(args.roflFile);
  }

  const allRofls = listLocalRoflSummaries(30).filter((r) => !r.error);
  if (args.roflFile) {
    const exact = allRofls.find(
      (r) => r.fileName.toLowerCase() === String(args.roflFile).toLowerCase() ||
        r.fileName.toLowerCase().includes(String(args.roflFile).toLowerCase())
    );
    if (exact) return exact;
  }

  const hexRofls = allRofls.filter((r) => r.gameMode === "HEX_ARAM");
  const pool = hexRofls.length > 0 ? hexRofls : allRofls;

  if (args.matchQuery) {
    const q = String(args.matchQuery).trim().toLowerCase();
    const chQ = resolveChampionMeta(q, GAME_DATA);
    const matched = pool.find((r) =>
      r.participants.some(
        (p) =>
          p.riotId.toLowerCase().includes(q) ||
          p.champion.toLowerCase().includes(q) ||
          (chQ && p.champion.toLowerCase() === chQ.id.toLowerCase())
      )
    );
    if (matched) return matched;
  }

  if (pool.length === 0) {
    throw new Error("本机 Replays 目录未找到可用的 .rofl 录像，亦未传入 customBuild。");
  }
  return pool[0];
}

// ---------- MCP Tool Definitions ----------
const MCP_TOOLS = [
  {
    name: "lol_list_replays_and_scenarios",
    description:
      "列出本地 8K 召唤师峡谷战术沙盘地址、内置/已导入的可交互战术片段，以及本机英雄联盟 Replays 目录下的真实 .rofl 回放元数据（版本、时长、10人英雄与KDA）。开始复盘前优先调用。",
    inputSchema: {
      type: "object",
      properties: {
        roflLimit: {
          type: "number",
          description: "最多扫描返回的本地 .rofl 录像数量（默认 6）",
        },
      },
    },
  },
  {
    name: "lol_open_scenario",
    description:
      "在浏览器 8K 净空沙盘中加载指定复盘片段（支持 scenarioId 或自然语言如“3分40秒上路被盲僧抓”），自动将阵亡时刻回拨到【最后可挽回决策点】，切换视野阵营并平移镜头。",
    inputSchema: {
      type: "object",
      properties: {
        scenarioId: {
          type: "string",
          description: "场景 ID，如 top_lee_gank_0342 或 dragon_pocket_control",
        },
        query: {
          type: "string",
          description: "自然语言定位描述，如 '上路3分40秒被盲僧抓' 或 '小龙团河道口真眼封视野'",
        },
        timeSec: {
          type: ["number", "string"],
          description: "可选时间点（秒数如 198，或时间字符串如 '03:18'）。省略或传入阵亡时刻时默认回拨至最后可挽回决策点。",
        },
        visionMode: {
          type: "string",
          enum: ["blue", "red", "both", "all"],
          description: "沙盘迷雾视角：blue(蓝方视野) | red(红方视野) | both(双边图权) | all(无迷雾)",
        },
        autoRewindToDecisionPoint: {
          type: "boolean",
          description: "当时间点接近阵亡死局时刻时，是否自动回拨到死前最后可挽回决策点（默认 true）",
        },
      },
    },
  },
  {
    name: "lol_get_board_state",
    description:
      "读取浏览器 8K 沙盘的【实时盘面与确定性物理/迷雾裁判账单】（包含用户刚刚用鼠标拖动棋子或新插真假眼后的最新位置！）。返回 A* 绕墙逃生余量、1:1 身位走廊宽度与闪现过墙判定、严格迷雾隔离后的敌方盲视野账单、违背的教学 Skill 检查项及经射线验算的破局建议。",
    inputSchema: {
      type: "object",
      properties: {
        focusPlayerId: {
          type: "string",
          description: "可选：指定以哪个英雄 ID 为主视角做物理逃生与站位诊断（默认使用当前场景主视角英雄）",
        },
      },
    },
  },
  {
    name: "lol_focus_spotlight",
    description:
      "控制浏览器 8K 净空沙盘的镜头与【单焦点视觉聚光灯】。严守净空原则：每次最多只点亮 1 种辅助证据图层（mode），配合你的简短复盘结论引导用户视线。",
    inputSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["none", "jungler_trail", "threat_range", "escape_path", "counterfactual"],
          description:
            "聚光灯图层：none(恢复100%净空) | jungler_trail(打野+4补刀路线) | threat_range(敌方1:1先手威胁圈) | escape_path(A*绕墙退路与425码闪现过墙) | counterfactual(绿色破局站位与避真眼防守眼)",
        },
        centerX: {
          type: "number",
          description: "可选：镜头聚焦的世界坐标 X (0..15000)",
        },
        centerY: {
          type: "number",
          description: "可选：镜头聚焦的世界坐标 Y (0..15000)",
        },
        zoom: {
          type: "number",
          description: "可选：镜头缩放倍率（全图约 1.0，战区特写推荐 2.3 ~ 3.4）",
        },
        entityId: {
          type: "string",
          description: "可选：聚光灯关联的目标棋子 ID（如 red_top 或 red_jg）",
        },
        caption: {
          type: "string",
          description: "可选：画布底部单行聚光灯提示语（限 45 字以内，简明犀利）",
        },
        visionMode: {
          type: "string",
          enum: ["blue", "red", "both", "all"],
          description: "可选：同步切换蓝/红视野图层（如切到 red 展示对手盲视野看到的画面）",
        },
      },
      required: ["mode"],
    },
  },
  {
    name: "lol_simulate_counterfactual",
    description:
      "在向玩家给出改站位或插眼建议前，调用 2D 墙壁/草丛射线与 128x128 A* 寻路裁判进行【反事实推演验算】，验证新眼位是否真的避开了敌方真眼 900 码致盲圈、逃生余量提升了多少秒，并可投射到 8K 画布上。",
    inputSchema: {
      type: "object",
      properties: {
        moveEntityId: {
          type: "string",
          description: "要移动测试的棋子 ID（如 blue_top 或 blue_mid）",
        },
        toX: {
          type: "number",
          description: "移动目标世界坐标 X (0..15000)",
        },
        toY: {
          type: "number",
          description: "移动目标世界坐标 Y (0..15000)",
        },
        addWard: {
          type: "object",
          description: "可选：测试新增一颗防守/进攻眼位",
          properties: {
            team: { type: "string", enum: ["blue", "red"] },
            kind: { type: "string", enum: ["stealth_ward", "control_ward"] },
            x: { type: "number" },
            y: { type: "number" },
            label: { type: "string" },
          },
          required: ["team", "kind", "x", "y"],
        },
        showAsSpotlight: {
          type: "boolean",
          description: "是否在浏览器 8K 沙盘上以绿色虚影聚光灯展示该推演方案（默认 true）",
        },
        applyToLiveBoard: {
          type: "boolean",
          description: "是否直接把该棋子移动/落眼应用到实盘（默认 false，建议先虚影展示让用户拖子或点套用）",
        },
        caption: {
          type: "string",
          description: "可选：投射聚光灯时的底部一句话说明",
        },
      },
    },
  },
  {
    name: "lol_update_champion_loadout",
    description:
      "给沙盘上的英雄穿戴/更换召唤师峡谷装备（支持中文装备名如 '三相之力'、'疾射火炮'、'轻灵之靴'、'中娅沙漏' 或装备ID）、调整等级(1-18)、开关闪现/大招，或从全联盟 173 名英雄中选人落入沙盘。会实时重算边缘普攻手长、移速软上限（直接改变 A* 逃生秒数！）、双抗血量及技能急速缩减后的 QWER 真实冷却时间，并同步到 8K 网页。",
    inputSchema: {
      type: "object",
      properties: {
        entityId: {
          type: "string",
          description: "目标英雄棋子 ID（如 'blue_top'、'red_adc_corki'）。若使用 spawnChampion 新增英雄可省略。",
        },
        level: {
          type: "number",
          description: "可选：设定英雄等级 (1..18)",
        },
        items: {
          type: "array",
          items: { type: "string" },
          description: "可选：最多 6 件装备（传中文名如 ['三相之力','疾射火炮','水银之靴'] 或 4位ID如 ['3078','3094','3111']）",
        },
        flashReady: {
          type: "boolean",
          description: "可选：闪现是否可用",
        },
        ultReady: {
          type: "boolean",
          description: "可选：大招是否可用",
        },
        hpPct: {
          type: "number",
          description: "可选：当前生命值百分比 (1..100)",
        },
        spawnChampion: {
          type: "object",
          description: "可选：向沙盘新增一名英雄（支持全联盟 173 英雄中文名或英文ID，如 '凯特琳' / 'Caitlyn'）",
          properties: {
            champion: { type: "string" },
            team: { type: "string", enum: ["blue", "red"] },
            x: { type: "number" },
            y: { type: "number" },
            level: { type: "number" },
            items: { type: "array", items: { type: "string" } },
          },
          required: ["champion", "team", "x", "y"],
        },
      },
    },
  },
  {
    name: "lol_list_coaching_skills",
    description: "读取本地蒸馏的教学图权 Skill 规则库（skills/*.json），用于按检查项对打野路线、真眼封口、走廊身位进行归因。",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "lol_analyze_hex_aram_build",
    description:
      "【海克斯大乱斗(海斗)构筑复盘】深度诊断本机 .rofl 海斗录像或自定义海斗构筑：解包600项海克斯中文数值词条、识别邪教流派闭环（如死亡之环+坚韧+会心治疗、易损灼烧暴击、升级绑定装）、拦截致命负联动（如吸血习性×狂徒/奶妈、绑定装备踏空、大乱斗专属Debuff逆风、憋钱不死），并基于敌方真实护甲/魔抗/治疗账单给出破局换装数学证明。",
    inputSchema: {
      type: "object",
      properties: {
        roflFile: {
          type: "string",
          description: "可选：指定 .rofl 文件名或完整路径（如 'NJ100-900734616884.rofl'）。省略时自动选最近一场海克斯大乱斗录像。",
        },
        matchQuery: {
          type: "string",
          description: "可选：按英雄名或玩家名检索海斗录像，如 '永恩'、'千珏'、'莫甘娜'。",
        },
        focusPlayer: {
          type: "string",
          description: "可选：聚焦复盘的玩家名或英雄名（如 'DemoSummoner' 或 '永恩' / '莫甘娜'）。省略时自动定位本人。",
        },
        customBuild: {
          type: "object",
          description: "可选：无录像时直接试算一套自定义海斗构筑 { champion, level, augments: [...], items: [...], enemies: [...] }",
        },
      },
    },
  },
  {
    name: "lol_simulate_hex_item_swap",
    description:
      "【海克斯大乱斗换装/换词条实测对比】针对某场海斗录像中的聚焦英雄，测试把1~2件装备（或全部6格装备/海克斯）替换后的协同分、克制分、真实面板属性以及对敌方最肉前排的实际护甲/魔抗穿透有效伤害提升百分比。",
    inputSchema: {
      type: "object",
      properties: {
        roflFile: {
          type: "string",
          description: "可选：目标 .rofl 文件名（如 'NJ100-900734616884.rofl'）",
        },
        matchQuery: {
          type: "string",
          description: "可选：按英雄名匹配海斗对局，如 '永恩'",
        },
        focusPlayer: {
          type: "string",
          description: "可选：目标玩家名或英雄名",
        },
        swaps: {
          type: "array",
          description: "按件替换列表，如 [{ remove: '巨人腰带', add: '凡性的提醒' }]",
          items: {
            type: "object",
            properties: {
              remove: { type: "string" },
              add: { type: "string" },
            },
            required: ["add"],
          },
        },
        newItems: {
          type: "array",
          description: "可选：直接指定替换后的完整 6 格装备（支持中文名或ID）",
          items: { type: "string" },
        },
        newAugments: {
          type: "array",
          description: "可选：试算替换后的海克斯词条（支持中文名或ID）",
          items: { type: "string" },
        },
      },
    },
  },
];

// ---------- Tool Execution Handlers ----------
async function handleToolCall(name, args = {}) {
  if (name === "lol_list_replays_and_scenarios") {
    const health = await ensureSandboxDaemon();
    const { session, customScenarios } = await getDaemonJson("/api/session");
    const allScenarios = [...SCENARIOS, ...(customScenarios || [])];
    const rofls = listLocalRoflSummaries(Number(args.roflLimit || 6));

    return {
      sandboxUrl: SANDBOX_ORIGIN,
      daemonHealth: health,
      activeSession: {
        scenarioId: session.scenarioId,
        clock: formatGameClock(session.currentTime),
        visionMode: session.visionMode,
        revision: session.revision,
      },
      scenarios: allScenarios.map((s) => ({
        id: s.id,
        title: s.title,
        subtitle: s.subtitle,
        riftVariant: s.riftVariant,
        window: `${formatGameClock(s.startTime)} - ${formatGameClock(s.endTime)}`,
        decisionClock: formatGameClock(s.decisionTime),
        deathClock: s.deathTime ? formatGameClock(s.deathTime) : null,
        focusPlayerId: s.focusPlayerId,
        enemyJunglerId: s.enemyJunglerId,
      })),
      localRoflReplays: rofls.map((r) =>
        r.error
          ? r
          : {
              ...r,
              participants: r.participants.map((p) => ({
                ...p,
                augmentNames: (p.augments || []).map(
                  (id) => HEX_AUGMENTS?.augments?.[String(id)]?.name || String(id)
                ),
              })),
            }
      ),
    };
  }

  if (name === "lol_open_scenario") {
    const { customScenarios } = await getDaemonJson("/api/session");
    const allScenarios = [...SCENARIOS, ...(customScenarios || [])];
    const sc = resolveScenarioFromArgs(allScenarios, args);

    let targetTime = parseClockOrSeconds(args.timeSec);
    let rewoundNote = null;
    const autoRewind = args.autoRewindToDecisionPoint !== false;

    if (targetTime === null) {
      targetTime = sc.decisionTime ?? sc.startTime;
    } else if (
      autoRewind &&
      sc.deathTime &&
      sc.decisionTime &&
      Math.abs(targetTime - sc.deathTime) <= 10
    ) {
      rewoundNote = `已自动从阵亡死局时刻 (${formatGameClock(targetTime)}) 回拨至死前 ${
        sc.deathTime - sc.decisionTime
      } 秒的【最后可挽回决策点 ${formatGameClock(sc.decisionTime)}】`;
      targetTime = sc.decisionTime;
    }
    targetTime = Math.max(sc.startTime, Math.min(sc.endTime, targetTime));

    await postDaemonJson("/api/session", {
      updatedBy: "mcp",
      scenarioId: sc.id,
      currentTime: targetTime,
      visionMode: args.visionMode || sc.focusTeam || "blue",
      terrainVariant: sc.riftVariant || "mountain",
      camera: sc.defaultCamera || { centerX: 4300, centerY: 11600, zoom: 2.35 },
      resetOverrides: true,
      spotlight: null,
    });

    const inspectResp = await postDaemonJson("/api/inspect", {
      scenarioId: sc.id,
      currentTime: targetTime,
    });

    return {
      rewoundNote,
      ...buildCompactBoardDigest(inspectResp),
    };
  }

  if (name === "lol_get_board_state") {
    const inspectResp = await postDaemonJson("/api/inspect", {
      focusPlayerId: args.focusPlayerId,
    });
    return buildCompactBoardDigest(inspectResp);
  }

  if (name === "lol_focus_spotlight") {
    const mode = args.mode || "none";
    const patch = {
      updatedBy: "mcp",
      spotlight:
        mode === "none"
          ? null
          : {
              mode,
              entityId: args.entityId || null,
              caption: args.caption || null,
            },
    };
    if (args.visionMode) patch.visionMode = args.visionMode;
    if (
      typeof args.centerX === "number" ||
      typeof args.centerY === "number" ||
      typeof args.zoom === "number"
    ) {
      patch.camera = {};
      if (typeof args.centerX === "number") patch.camera.centerX = args.centerX;
      if (typeof args.centerY === "number") patch.camera.centerY = args.centerY;
      if (typeof args.zoom === "number") patch.camera.zoom = args.zoom;
    }
    const { session } = await postDaemonJson("/api/session", patch);
    return {
      ok: true,
      sandboxUrl: SANDBOX_ORIGIN,
      revision: session.revision,
      activeSpotlight: session.spotlight,
      camera: session.camera,
      visionMode: session.visionMode,
    };
  }

  if (name === "lol_simulate_counterfactual") {
    const { session } = await getDaemonJson("/api/session");
    const beforeInspect = await postDaemonJson("/api/inspect", {});

    const candidateOverrides = structuredClone(session.overrides || {
      positions: {},
      hpPcts: {},
      addedEntities: [],
      removedIds: [],
    });

    let recommendedMove = null;
    if (args.moveEntityId && typeof args.toX === "number" && typeof args.toY === "number") {
      const origUnit = beforeInspect.entitiesSummary.find((u) => u.id === args.moveEntityId);
      candidateOverrides.positions[args.moveEntityId] = {
        x: Math.round(args.toX),
        y: Math.round(args.toY),
      };
      recommendedMove = {
        entityId: args.moveEntityId,
        fromX: origUnit ? origUnit.x : Math.round(args.toX),
        fromY: origUnit ? origUnit.y : Math.round(args.toY),
        toX: Math.round(args.toX),
        toY: Math.round(args.toY),
        label: `推演新站位 (${Math.round(args.toX)}, ${Math.round(args.toY)})`,
      };
    }

    let recommendedWard = null;
    if (args.addWard) {
      const w = args.addWard;
      const wardId = `mcp_sim_ward_${Date.now().toString(36)}`;
      recommendedWard = {
        kind: w.kind,
        team: w.team,
        x: Math.round(w.x),
        y: Math.round(w.y),
        label: w.label || (w.kind === "control_ward" ? "推演真眼" : "推演防绕后眼"),
      };
      candidateOverrides.addedEntities.push({
        id: wardId,
        kind: w.kind,
        team: w.team,
        displayName: recommendedWard.label,
        x: recommendedWard.x,
        y: recommendedWard.y,
        isUserAdded: true,
      });
    }

    const afterInspect = await postDaemonJson("/api/inspect", {
      overrides: candidateOverrides,
    });

    const beforeRef = beforeInspect.report.physicsReferee;
    const afterRef = afterInspect.report.physicsReferee;
    const deltaMargin = Number((afterRef.safetyMarginSec - beforeRef.safetyMarginSec).toFixed(1));

    const customCf = {
      recommendedMove,
      recommendedWard,
      projectedMarginSec: afterRef.safetyMarginSec,
      summary: `逃生净余量 ${beforeRef.safetyMarginSec}s -> ${afterRef.safetyMarginSec}s (${
        deltaMargin >= 0 ? "+" : ""
      }${deltaMargin}s)，预警距离 ${beforeRef.earlyDetectionDist}码 -> ${afterRef.earlyDetectionDist}码`,
    };

    if (args.applyToLiveBoard) {
      await postDaemonJson("/api/session", {
        updatedBy: "mcp",
        overrides: candidateOverrides,
        spotlight: null,
      });
    } else if (args.showAsSpotlight !== false) {
      const focusTarget = recommendedWard || (recommendedMove ? { x: recommendedMove.toX, y: recommendedMove.toY } : null);
      await postDaemonJson("/api/session", {
        updatedBy: "mcp",
        ...(focusTarget
          ? { camera: { centerX: focusTarget.x, centerY: focusTarget.y, zoom: Math.max(2.3, session.camera?.zoom || 2.3) } }
          : {}),
        spotlight: {
          mode: "counterfactual",
          caption: args.caption || customCf.summary,
          counterfactual: customCf,
        },
      });
    }

    return {
      beforePhysics: beforeRef,
      afterPhysics: afterRef,
      deltaSafetyMarginSec: deltaMargin,
      newWardWasJammedByEnemyControlWard:
        afterRef.jammedFriendlyWards > beforeRef.jammedFriendlyWards,
      projectedSummary: customCf.summary,
      appliedToLiveBoard: Boolean(args.applyToLiveBoard),
      shownAsSpotlight: args.showAsSpotlight !== false && !args.applyToLiveBoard,
    };
  }

  if (name === "lol_update_champion_loadout") {
    const { session } = await getDaemonJson("/api/session");
    const beforeInspect = await postDaemonJson("/api/inspect", {});
    const overrides = structuredClone(
      session.overrides || {
        positions: {},
        hpPcts: {},
        loadouts: {},
        addedEntities: [],
        removedIds: [],
      }
    );
    overrides.loadouts = overrides.loadouts || {};

    const resolveItemIds = (arr) => {
      if (!Array.isArray(arr)) return undefined;
      const ids = [];
      const unresolved = [];
      for (const tok of arr.slice(0, 6)) {
        const it = resolveItemEntry(tok, GAME_DATA);
        if (it) ids.push(it.id);
        else unresolved.push(tok);
      }
      return { ids, unresolved };
    };

    let targetId = args.entityId;
    let unresolvedItems = [];

    if (args.spawnChampion) {
      const sp = args.spawnChampion;
      const ch = resolveChampionMeta(sp.champion, GAME_DATA);
      if (!ch) throw new Error(`未找到英雄: ${sp.champion}`);
      const resolved = resolveItemIds(sp.items || args.items || []);
      if (resolved) unresolvedItems = resolved.unresolved;
      targetId = `mcp_champ_${ch.id}_${Date.now().toString(36)}`;
      overrides.addedEntities.push({
        id: targetId,
        kind: "champion",
        team: sp.team,
        champion: ch.id,
        displayName: `${sp.team === "blue" ? "蓝方" : "红方"} (${ch.name})`,
        level: sp.level ?? args.level ?? 9,
        items: resolved ? resolved.ids : [],
        flashReady: args.flashReady ?? true,
        ultReady: args.ultReady ?? true,
        hpPct: args.hpPct ?? 100,
        x: Math.round(sp.x),
        y: Math.round(sp.y),
        isUserAdded: true,
      });
    } else {
      if (!targetId) throw new Error("必须提供 entityId 或 spawnChampion");
      const curLo = overrides.loadouts[targetId] || {};
      if (typeof args.level === "number") curLo.level = Math.max(1, Math.min(18, Math.round(args.level)));
      if (Array.isArray(args.items)) {
        const resolved = resolveItemIds(args.items);
        curLo.items = resolved.ids;
        unresolvedItems = resolved.unresolved;
      }
      if (typeof args.flashReady === "boolean") curLo.flashReady = args.flashReady;
      if (typeof args.ultReady === "boolean") curLo.ultReady = args.ultReady;
      overrides.loadouts[targetId] = curLo;
      if (typeof args.hpPct === "number") {
        overrides.hpPcts[targetId] = Math.max(1, Math.min(100, Math.round(args.hpPct)));
      }
    }

    await postDaemonJson("/api/session", {
      updatedBy: "mcp",
      overrides,
    });

    const afterInspect = await postDaemonJson("/api/inspect", {});
    const updatedUnit = afterInspect.entitiesSummary.find((u) => u.id === targetId);

    return {
      ok: true,
      targetEntityId: targetId,
      unresolvedItems,
      updatedChampion: updatedUnit || null,
      beforeSafetyMarginSec: beforeInspect.report.physicsReferee.safetyMarginSec,
      afterSafetyMarginSec: afterInspect.report.physicsReferee.safetyMarginSec,
    };
  }

  if (name === "lol_list_coaching_skills") {
    const skills = [];
    if (fs.existsSync(SKILLS_DIR)) {
      for (const f of fs.readdirSync(SKILLS_DIR)) {
        if (f.endsWith(".json")) {
          skills.push(JSON.parse(fs.readFileSync(path.join(SKILLS_DIR, f), "utf8")));
        }
      }
    }
    return { count: skills.length, skills };
  }

  if (name === "lol_analyze_hex_aram_build") {
    const match = resolveHexMatchFromArgs(args);
    return analyzeHexBuildMatch(match, args.focusPlayer || args.matchQuery, GAME_DATA, HEX_AUGMENTS);
  }

  if (name === "lol_simulate_hex_item_swap") {
    const match = resolveHexMatchFromArgs(args);
    return simulateHexBuildSwap(
      match,
      {
        focusQuery: args.focusPlayer || args.matchQuery,
        swaps: args.swaps,
        newItems: args.newItems,
        newAugments: args.newAugments,
      },
      GAME_DATA,
      HEX_AUGMENTS
    );
  }

  throw new Error(`Unknown tool: ${name}`);
}

// ---------- Dual-Framing JSON-RPC 2.0 Stdio Transport ----------
let wireMode = "newline"; // 'newline' (MCP 2024-11-05/2025-03-26 stdio standard) | 'content-length'

function sendMessage(msg) {
  const json = JSON.stringify(msg);
  if (wireMode === "content-length") {
    const byteLen = Buffer.byteLength(json, "utf8");
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function dispatchRpc(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;

  // Notifications have no `id` -> no response frame
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === "initialize") {
      const clientVersion = params?.protocolVersion || "2024-11-05";
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: clientVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "loltutor",
            version: "2.0.0",
          },
        },
      });
      return;
    }

    if (method === "ping") {
      sendMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: { tools: MCP_TOOLS },
      });
      return;
    }

    if (method === "resources/list") {
      sendMessage({ jsonrpc: "2.0", id, result: { resources: [] } });
      return;
    }

    if (method === "prompts/list") {
      sendMessage({ jsonrpc: "2.0", id, result: { prompts: [] } });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const resultObj = await handleToolCall(toolName, toolArgs);
        sendMessage({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(resultObj, null, 2),
              },
            ],
            isError: false,
          },
        });
      } catch (toolErr) {
        sendMessage({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: `工具执行失败 (${toolName}): ${toolErr.message}`,
              },
            ],
            isError: true,
          },
        });
      }
      return;
    }

    sendMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err.message },
    });
  }
}

let rxBuf = Buffer.alloc(0);
let detectedFraming = false;

process.stdin.on("data", (chunk) => {
  rxBuf = Buffer.concat([rxBuf, chunk]);

  while (rxBuf.length > 0) {
    if (!detectedFraming) {
      const preview = rxBuf.subarray(0, Math.min(32, rxBuf.length)).toString("utf8").trimStart();
      if (!preview) return;
      wireMode = /^Content-Length:/i.test(preview) ? "content-length" : "newline";
      detectedFraming = true;
    }

    if (wireMode === "content-length") {
      const sepIdx = rxBuf.indexOf("\r\n\r\n");
      if (sepIdx === -1) return;
      const header = rxBuf.subarray(0, sepIdx).toString("utf8");
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        rxBuf = rxBuf.subarray(sepIdx + 4);
        continue;
      }
      const bodyLen = Number(m[1]);
      const totalLen = sepIdx + 4 + bodyLen;
      if (rxBuf.length < totalLen) return;
      const bodyStr = rxBuf.subarray(sepIdx + 4, totalLen).toString("utf8");
      rxBuf = rxBuf.subarray(totalLen);
      try {
        dispatchRpc(JSON.parse(bodyStr));
      } catch {
        // Ignore malformed JSON frame
      }
    } else {
      const nlIdx = rxBuf.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = rxBuf.subarray(0, nlIdx).toString("utf8").trim();
      rxBuf = rxBuf.subarray(nlIdx + 1);
      if (!line) continue;
      try {
        dispatchRpc(JSON.parse(line));
      } catch {
        // Ignore non-JSON line
      }
    }
  }
});
