#!/usr/bin/env node
/**
 * Instant Real-Match Importer for LoL Tutor 8K Sandbox (< 300ms!)
 * ===============================================================
 * Delegates pure scenario conversion to `shared/lcu_converter.mjs` so Browser (`visiondiff.com` +
 * `VisionDiffHelper.exe`) and Node CLI / MCP Server share one authoritative converter!
 */
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseRoflMetadata, findDefaultReplaysDirs } from "../mcp/rofl_reader.mjs";
import {
  normalizeItemIdWithData,
  buildScenarioFromLcuTimelinePayload,
  buildScenarioFromRoflSummaryPayload,
} from "../shared/lcu_converter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const CACHE_MATCHES_DIR = path.join(ROOT_DIR, ".cache", "matches");
const SANDBOX_ORIGIN = `http://127.0.0.1:${process.env.LOLTUTOR_PORT || 4173}`;

const GAMEDATA = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "public", "assets", "gamedata.json"), "utf8")
);

function discoverLcuCredentials() {
  const lockCandidates = [
    "E:\\lol\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile",
    "D:\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile",
  ];
  for (const lf of lockCandidates) {
    try {
      if (fs.existsSync(lf)) {
        const txt = fs.readFileSync(lf, "utf8").trim();
        const parts = txt.split(":");
        if (parts.length >= 4 && parts[2] && parts[3]) {
          return { port: parts[2], token: parts[3], source: "lockfile" };
        }
      }
    } catch {}
  }

  try {
    const cmd = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "(Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\" | Select-Object -First 1).CommandLine",
      ],
      { encoding: "utf8", timeout: 5000 }
    ).trim();
    const pm = cmd.match(/--app-port=(\d+)/);
    const tm = cmd.match(/--remoting-auth-token=([\w-]+)/);
    if (pm && tm) {
      return { port: pm[1], token: tm[1], source: "LeagueClientUx" };
    }
  } catch {}
  return null;
}

function lcuGet(creds, route) {
  const auth = "Basic " + Buffer.from(`riot:${creds.token}`).toString("base64");
  const agent = new https.Agent({ rejectUnauthorized: false });
  return new Promise((resolve, reject) => {
    https
      .get(
        `https://127.0.0.1:${creds.port}${route}`,
        { headers: { Authorization: auth }, agent },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            if (res.statusCode >= 400) {
              reject(new Error(`LCU HTTP ${res.statusCode} ${route}: ${raw.slice(0, 160)}`));
            } else {
              resolve(JSON.parse(raw));
            }
          });
        }
      )
      .on("error", reject);
  });
}

export function normalizeItemId(rawId) {
  return normalizeItemIdWithData(rawId, GAMEDATA);
}

function findMatchingLocalRoflMeta(gameId) {
  if (!gameId) return null;
  const suffix = `${gameId}.rofl`.toLowerCase();
  for (const dir of findDefaultReplaysDirs()) {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.toLowerCase().endsWith(suffix)) {
          return parseRoflMetadata(path.join(dir, f));
        }
      }
    } catch {}
  }
  return null;
}

export function buildScenarioFromLcuTimeline(fullGame, timeline, mySummonerId, opts = {}) {
  const roflMeta =
    opts.roflMeta !== undefined ? opts.roflMeta : findMatchingLocalRoflMeta(fullGame?.gameId);
  return buildScenarioFromLcuTimelinePayload(fullGame, timeline, mySummonerId, GAMEDATA, {
    ...opts,
    roflMeta,
  });
}

export function buildScenarioFromRoflSummary(roflMeta, preferredAramVariant = null) {
  return buildScenarioFromRoflSummaryPayload(roflMeta, GAMEDATA, preferredAramVariant);
}

async function pushScenarioToSandbox(scenario, preserveView = false) {
  const payload = {
    updatedBy: "importer",
    registerScenario: scenario,
    scenarioId: scenario.id,
    terrainVariant: scenario.riftVariant,
  };
  if (!preserveView) {
    payload.currentTime = scenario.decisionTime;
    payload.visionMode = scenario.focusTeam || "blue";
    payload.camera = scenario.defaultCamera;
    payload.resetOverrides = true;
    payload.spotlight = null;
  }
  const res = await fetch(`${SANDBOX_ORIGIN}/api/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`推送至 8K 沙盘失败: HTTP ${res.status}`);
  return res.json();
}

function maybeWriteExportFile(scenario, exportDir) {
  if (!exportDir) return null;
  fs.mkdirSync(exportDir, { recursive: true });
  const safeId = String(scenario.id || "match").replace(/[^a-zA-Z0-9_-]/g, "_");
  const modeTag = scenario.gameMode === "HEX_ARAM" ? "aram_mayhem" : "rift";
  const outPath = path.join(exportDir, `${safeId}_${modeTag}_visiondiff.json`);
  fs.writeFileSync(outPath, JSON.stringify(scenario), "utf8");
  console.log(`[EXPORT] 已生成可直接上传至 https://visiondiff.com 的标准对局文件: ${outPath}`);
  return outPath;
}

async function safePushToSandbox(scenario, preserveView = false, ignoreOffline = false) {
  try {
    return await pushScenarioToSandbox(scenario, preserveView);
  } catch (err) {
    if (!ignoreOffline) throw err;
    return null;
  }
}

async function main() {
  const t0 = performance.now();
  const args = process.argv.slice(2);
  const roflIdx = args.indexOf("--rofl");
  const expIdx = args.indexOf("--export-dir");
  const noPush = args.includes("--no-push");
  const exportDir = expIdx >= 0 && args[expIdx + 1] ? path.resolve(args[expIdx + 1]) : null;

  const exportLatestRoflFallback = async () => {
    const dirs = findDefaultReplaysDirs();
    const all = [];
    for (const d of dirs) {
      for (const f of fs.readdirSync(d)) {
        if (f.toLowerCase().endsWith(".rofl")) {
          const full = path.join(d, f);
          all.push({ full, mtime: fs.statSync(full).mtimeMs });
        }
      }
    }
    all.sort((a, b) => b.mtime - a.mtime);
    if (!all.length) throw new Error("未在 Replays 目录找到任何 .rofl 文件");
    const meta = parseRoflMetadata(all[0].full);
    const sc = buildScenarioFromRoflSummary(meta);
    maybeWriteExportFile(sc, exportDir);
    if (!noPush) await safePushToSandbox(sc, false, Boolean(exportDir));
    return { meta, sc };
  };

  if (roflIdx >= 0) {
    const fp = args[roflIdx + 1];
    if (!fp || fp === "latest" || fp.startsWith("--")) {
      const { meta } = await exportLatestRoflFallback();
      const dt = (performance.now() - t0).toFixed(1);
      console.log(`[OK · ${dt}ms] 已将 .rofl (${meta.fileName}, 10名玩家真实出装) 转换完毕！`);
      return;
    }
    const meta = parseRoflMetadata(fp);
    const sc = buildScenarioFromRoflSummary(meta);
    maybeWriteExportFile(sc, exportDir);
    if (!noPush) await safePushToSandbox(sc, false, Boolean(exportDir));
    const dt = (performance.now() - t0).toFixed(1);
    console.log(`[OK · ${dt}ms] 已将 .rofl (${meta.fileName}, 10名玩家真实出装) 推入 ${SANDBOX_ORIGIN} 沙盘！`);
    return;
  }

  const gameIdx = args.indexOf("--game");
  const explicitGameId = gameIdx >= 0 ? Number(args[gameIdx + 1]) : null;
  const mapIdx = args.indexOf("--map");
  const explicitMap = mapIdx >= 0 ? args[mapIdx + 1] : null;

  if (explicitGameId && fs.existsSync(path.join(CACHE_MATCHES_DIR, `${explicitGameId}.json`))) {
    const rawCached = JSON.parse(
      fs.readFileSync(path.join(CACHE_MATCHES_DIR, `${explicitGameId}.json`), "utf8")
    );
    const scenario = buildScenarioFromLcuTimeline(
      rawCached.fullGame,
      rawCached.timeline,
      rawCached.mySummonerId,
      { preferredAramVariant: explicitMap }
    );
    maybeWriteExportFile(scenario, exportDir);
    if (!noPush) await safePushToSandbox(scenario, true, Boolean(exportDir));
    const dt = (performance.now() - t0).toFixed(1);
    console.log(
      `[OK · ${dt}ms] 已从本地缓存重算并补齐 #${explicitGameId} 眼位账单 (${
        scenario.wardEvents?.length || 0
      } 颗眼)！`
    );
    return;
  }

  const creds = discoverLcuCredentials();
  if (!creds) {
    if (exportDir) {
      console.log("[提示] 当前未连上 LCU 客户端进程，自动回退转换 Replays 目录最新 .rofl 录像为标准 JSON...");
      await exportLatestRoflFallback();
      return;
    }
    console.error("[提示] 未检测到运行中的 LeagueClientUx（或需管理员权限读取国服进程）。可直接使用 VisionDiffHelper.exe 一键同步！");
    process.exit(2);
  }

  const me = await lcuGet(creds, "/lol-summoner/v1/current-summoner");
  const mh = await lcuGet(
    creds,
    "/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=15"
  );
  const games = mh?.games?.games || [];
  if (!games.length && !explicitGameId) throw new Error("未在当前登录账号查到近期对局记录");

  const targetGameId = explicitGameId || games[0].gameId;
  const [fullGame, timeline] = await Promise.all([
    lcuGet(creds, `/lol-match-history/v1/games/${targetGameId}`),
    lcuGet(creds, `/lol-match-history/v1/game-timelines/${targetGameId}`),
  ]);

  try {
    fs.mkdirSync(CACHE_MATCHES_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(CACHE_MATCHES_DIR, `${targetGameId}.json`),
      JSON.stringify({ fullGame, timeline, mySummonerId: me.summonerId })
    );
  } catch {}

  const scenario = buildScenarioFromLcuTimeline(fullGame, timeline, me.summonerId, {
    preferredAramVariant: explicitMap,
  });
  maybeWriteExportFile(scenario, exportDir);
  if (!noPush) await safePushToSandbox(scenario, false, Boolean(exportDir));
  const dt = (performance.now() - t0).toFixed(1);
  console.log(
    `[OK · ${dt}ms] 已从客户端秒级导入真实时间线对局 #${targetGameId} (${scenario.title})！`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
