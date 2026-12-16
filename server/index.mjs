import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TerrainMap } from "../shared/vision_core.mjs";
import { setGameDataRegistry, setHexAugmentsRegistry } from "../shared/combat_stats.mjs";
import {
  SCENARIOS,
  isAramVariant,
  resolveActiveTerrainVariant,
  evaluateScenarioAtTime,
  evaluateLiveScoreboardAtTime,
  evaluateJungleCampsAtTime,
  evaluateAramMapGadgets,
  evaluateActiveWardLedgerAtTime,
} from "../shared/scenarios.mjs";
import {
  analyzeHexBuildMatch,
  simulateHexBuildSwap,
  buildSyntheticHexMatchFromScenario,
} from "../shared/hex_build_coach.mjs";
import { listLocalRoflSummaries } from "../mcp/rofl_reader.mjs";
import { buildScenarioFromRoflSummary } from "../tools/import_lcu_match.mjs";
import { analyzeBoardState } from "./coach_engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const SHARED_DIR = path.join(ROOT_DIR, "shared");
const SKILLS_DIR = path.join(ROOT_DIR, "skills");
const CUSTOM_CACHE_FILE = path.join(ROOT_DIR, ".cache", "custom_scenarios.json");


const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

function loadTerrainPayload() {
  const gridPath = path.join(PUBLIC_DIR, "assets", "terrain_grid.json");
  return JSON.parse(fs.readFileSync(gridPath, "utf8"));
}

function loadGameDataPayload() {
  const gdPath = path.join(PUBLIC_DIR, "assets", "gamedata.json");
  if (!fs.existsSync(gdPath)) return null;
  const payload = JSON.parse(fs.readFileSync(gdPath, "utf8"));
  setGameDataRegistry(payload);
  return payload;
}

function loadHexAugmentsPayload() {
  const hxPath = path.join(PUBLIC_DIR, "assets", "hex_augments.json");
  if (!fs.existsSync(hxPath)) return null;
  const payload = JSON.parse(fs.readFileSync(hxPath, "utf8"));
  setHexAugmentsRegistry(payload);
  return payload;
}

export function loadSkillsMap() {
  const map = new Map();
  if (!fs.existsSync(SKILLS_DIR)) return map;
  for (const name of fs.readdirSync(SKILLS_DIR)) {
    if (!name.endsWith(".json")) continue;
    const content = JSON.parse(fs.readFileSync(path.join(SKILLS_DIR, name), "utf8"));
    if (content.id) map.set(content.id, content);
  }
  return map;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export function createAppServer(opts = {}) {
  const persistCustom = Boolean(opts.persistCustomScenarios);
  const terrainPayload = loadTerrainPayload();
  const gameDataPayload = loadGameDataPayload();
  const hexAugmentsPayload = loadHexAugmentsPayload();
  const terrainCache = new Map();
  const getTerrain = (variant = "mountain") => {
    const key = terrainPayload.variants[variant] ? variant : terrainPayload.defaultVariant;
    if (!terrainCache.has(key)) {
      terrainCache.set(key, TerrainMap.fromPayload(terrainPayload, key));
    }
    return terrainCache.get(key);
  };
  const skillsMap = loadSkillsMap();
  

  const scenariosMap = new Map(SCENARIOS.map((s) => [s.id, s]));
  let initialScenario = SCENARIOS[0];
  if (persistCustom && fs.existsSync(CUSTOM_CACHE_FILE)) {
    try {
      const cached = JSON.parse(fs.readFileSync(CUSTOM_CACHE_FILE, "utf8"));
      for (const cs of cached.scenarios || []) {
        if (cs?.id && !cs.id.startsWith("rofl_")) scenariosMap.set(cs.id, cs);
      }
      if (cached.lastScenarioId && scenariosMap.has(cached.lastScenarioId)) {
        initialScenario = scenariosMap.get(cached.lastScenarioId);
      }
    } catch {}
  }
  if (persistCustom) {
    try {
      const rofls = listLocalRoflSummaries(14).filter(
        (r) => !r.error && r.gameMode === "HEX_ARAM"
      );
      for (const rm of rofls.slice(0, 7)) {
        const sc = buildScenarioFromRoflSummary(rm);
        const numMatch = sc.id.match(/(\d{8,})$/);
        const hasRealLcu = numMatch && scenariosMap.has(`lcu_live_${numMatch[1]}`);
        if (!hasRealLcu && !scenariosMap.has(sc.id)) {
          scenariosMap.set(sc.id, sc);
        }
      }
    } catch {}
  }
  const defaultSc = initialScenario;

  // Authoritative bidirectional live board session shared between Browser 8K Canvas & MCP Host Agent
  const liveSession = {
    revision: 1,
    updatedBy: "init",
    scenarioId: defaultSc.id,
    terrainVariant: defaultSc.riftVariant || "mountain",
    currentTime: defaultSc.decisionTime,
    visionMode: defaultSc.focusTeam || "blue", // 'blue' | 'red' | 'both' | 'all'
    camera: { ...(defaultSc.defaultCamera || { centerX: 4300, centerY: 11600, zoom: 2.2 }) },
    overrides: {
      positions: {},
      hpPcts: {},
      loadouts: {},
      campStates: {},
      addedEntities: [],
      removedIds: [],
    },
    // Single-focus spotlight controlled by MCP Agent (null = pure net-empty board!)
    spotlight: null, // { mode: 'none'|'jungler_trail'|'threat_range'|'escape_path'|'counterfactual', entityId?, caption?, counterfactual? }
  };

  const sseClients = new Set();
  const broadcastSession = () => {
    const payload = `event: session\ndata: ${JSON.stringify(liveSession)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const pathname = decodeURIComponent(url.pathname);

      if (req.method === "GET" && pathname === "/favicon.ico") {
        res.writeHead(200, { "Content-Type": "image/svg+xml" });
        res.end(
          `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#0f172a" stroke="#eab308" stroke-width="3"/><circle cx="16" cy="16" r="5" fill="#2dd4bf"/></svg>`
        );
        return;
      }

      if (req.method === "GET" && pathname === "/api/health") {
        res.writeHead(200, { "Content-Type": MIME_TYPES[".json"] });
        res.end(
          JSON.stringify({
            ok: true,
            mode: "mcp_live_8k_sandbox",
            revision: liveSession.revision,
            scenarioId: liveSession.scenarioId,
            variants: Object.keys(terrainPayload.variants),
            skillsLoaded: Array.from(skillsMap.keys()),
          })
        );
        return;
      }

      // SSE stream for instant MCP -> Browser spotlight & camera push
      if (req.method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: session\ndata: ${JSON.stringify(liveSession)}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (req.method === "GET" && pathname === "/api/session") {
        res.writeHead(200, { "Content-Type": MIME_TYPES[".json"] });
        res.end(
          JSON.stringify({
            session: liveSession,
            customScenarios: Array.from(scenariosMap.values()).filter(
              (s) => !SCENARIOS.some((b) => b.id === s.id)
            ),
          })
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/session") {
        const patch = await readJsonBody(req);
        if (patch.registerScenario && patch.registerScenario.id) {
          // When a real LCU timeline (`lcu_live_<gameId>`) is imported, replace any `.rofl` summary-only stub for the same match!
          const lcuIdMatch = patch.registerScenario.id.match(/^lcu_live_(\d+)$/);
          if (lcuIdMatch) {
            const gid = lcuIdMatch[1];
            for (const existingKey of Array.from(scenariosMap.keys())) {
              if (existingKey.startsWith("rofl_") && existingKey.endsWith(gid)) {
                scenariosMap.delete(existingKey);
              }
            }
          }
          scenariosMap.set(patch.registerScenario.id, patch.registerScenario);
          if (persistCustom) {
            try {
              fs.mkdirSync(path.dirname(CUSTOM_CACHE_FILE), { recursive: true });
              const customList = Array.from(scenariosMap.values()).filter(
                (s) => !SCENARIOS.some((b) => b.id === s.id) && !s.id.startsWith("rofl_")
              );
              fs.writeFileSync(
                CUSTOM_CACHE_FILE,
                JSON.stringify({ lastScenarioId: patch.scenarioId || patch.registerScenario.id, scenarios: customList })
              );
            } catch {}
          }
        }
        if (patch.scenarioId && scenariosMap.has(patch.scenarioId)) {
          const changedScenario = patch.scenarioId !== liveSession.scenarioId;
          liveSession.scenarioId = patch.scenarioId;
          const sc = scenariosMap.get(patch.scenarioId);
          if (changedScenario && patch.resetOnScenarioChange !== false) {
            liveSession.currentTime = patch.currentTime ?? sc.decisionTime ?? sc.startTime;
            liveSession.visionMode = patch.visionMode ?? sc.focusTeam ?? "blue";
            liveSession.terrainVariant = patch.terrainVariant ?? sc.riftVariant ?? "mountain";
            liveSession.camera = { ...(patch.camera || sc.defaultCamera || liveSession.camera) };
            liveSession.overrides = { positions: {}, hpPcts: {}, loadouts: {}, campStates: {}, addedEntities: [], removedIds: [] };
            liveSession.spotlight = patch.spotlight ?? null;
          }
        }
        if (typeof patch.currentTime === "number") liveSession.currentTime = patch.currentTime;
        if (patch.visionMode) liveSession.visionMode = patch.visionMode;
        if (patch.terrainVariant) liveSession.terrainVariant = patch.terrainVariant;
        if (patch.camera) liveSession.camera = { ...liveSession.camera, ...patch.camera };
        if (patch.resetOverrides) {
          liveSession.overrides = { positions: {}, hpPcts: {}, loadouts: {}, campStates: {}, addedEntities: [], removedIds: [] };
        }
        if (patch.overrides) {
          liveSession.overrides = {
            positions: patch.overrides.positions ?? liveSession.overrides.positions,
            hpPcts: patch.overrides.hpPcts ?? liveSession.overrides.hpPcts,
            loadouts: patch.overrides.loadouts ?? liveSession.overrides.loadouts,
            campStates: patch.overrides.campStates ?? liveSession.overrides.campStates ?? {},
            addedEntities: patch.overrides.addedEntities ?? liveSession.overrides.addedEntities,
            removedIds: patch.overrides.removedIds ?? liveSession.overrides.removedIds,
          };
        }
        if ("spotlight" in patch) {
          liveSession.spotlight = patch.spotlight;
        }
        liveSession.updatedBy = patch.updatedBy || "client";
        liveSession.revision += 1;
        broadcastSession();

        res.writeHead(200, { "Content-Type": MIME_TYPES[".json"] });
        res.end(JSON.stringify({ ok: true, session: liveSession }));
        return;
      }

      // Live session inspection endpoint for MCP Server (evaluates current live board including user mouse drags!)
      if (req.method === "POST" && pathname === "/api/inspect") {
        const body = await readJsonBody(req);
        const sc = scenariosMap.get(body.scenarioId || liveSession.scenarioId) || defaultSc;
        const timeSec = typeof body.currentTime === "number" ? body.currentTime : liveSession.currentTime;
        const mergedOverrides = body.overrides || liveSession.overrides;
        const terrainVariant = resolveActiveTerrainVariant(
          sc,
          timeSec,
          body.terrainVariant || liveSession.terrainVariant
        );
        const terrain = getTerrain(terrainVariant);
        const entities = evaluateScenarioAtTime(sc, timeSec, mergedOverrides, terrain, gameDataPayload);
        const liveScoreboard = evaluateLiveScoreboardAtTime(sc, entities, timeSec);
        const aramGadgets = evaluateAramMapGadgets(sc, timeSec, terrainVariant);
        const wardLedger = evaluateActiveWardLedgerAtTime(sc, timeSec, mergedOverrides);
        const wardLedgerSummary = {
          hasWardLedger: wardLedger.hasWardLedger,
          totalWardEvents: wardLedger.totalWardEvents,
          unlocatedBlueCount: wardLedger.unlocatedBlueCount,
          unlocatedRedCount: wardLedger.unlocatedRedCount,
          activeUnlocated: wardLedger.activeUnlocated.map((w) => ({
            id: w.id,
            team: w.team,
            creatorName: w.creatorName,
            kind: w.kind,
            wardLabel: w.wardLabel,
            spawnTime: w.spawnTime,
            expireTime: w.expireTime,
            remainingSec: w.remainingSec,
            confidence: w.confidence,
            candidates: (w.candidates || []).slice(0, 4).map((c) => ({
              label: c.label,
              x: c.x,
              y: c.y,
            })),
          })),
          activeLockedCount: wardLedger.activeLocked.length,
        };
        const jungleCamps = evaluateJungleCampsAtTime(sc, timeSec, mergedOverrides, terrain);
        const jungleCampsSummary = {
          aliveBlueQuadrant: jungleCamps
            .filter((c) => c.quarter === "blue" && c.status === "alive")
            .map((c) => c.shortName),
          aliveRedQuadrant: jungleCamps
            .filter((c) => c.quarter === "red" && c.status === "alive")
            .map((c) => c.shortName),
          neutralObjectives: jungleCamps
            .filter((c) => c.quarter === "neutral")
            .map((c) => ({
              id: c.id,
              name: c.shortName,
              status: c.status,
              respawnRemainingSec: c.respawnRemainingSec,
            })),
          respawningCamps: jungleCamps
            .filter((c) => c.status === "respawning")
            .map((c) => ({
              id: c.id,
              quarter: c.quarter,
              name: c.shortName,
              respawnRemainingSec: c.respawnRemainingSec,
              clearedByTeam: c.clearedByTeam,
            })),
          camps: jungleCamps.map((c) => ({
            id: c.id,
            quarter: c.quarter,
            tier: c.tier,
            name: c.shortName,
            x: c.x,
            y: c.y,
            status: c.status,
            respawnRemainingSec: c.respawnRemainingSec,
            clearedByTeam: c.clearedByTeam,
            overridden: Boolean(c.isOverridden),
          })),
        };

        const report = await analyzeBoardState(
          terrain,
          {
            scenarioId: sc.id,
            scenarioMeta: {
              title: sc.title,
              focusPlayerId: body.focusPlayerId || sc.focusPlayerId,
              enemyJunglerId: body.enemyJunglerId || sc.enemyJunglerId,
              focusTeam: body.focusTeam || sc.focusTeam,
              decisionTime: sc.decisionTime,
              deathTime: sc.deathTime,
              campClears: sc.campClears,
              activeUnlocatedWards: wardLedger.activeUnlocated,
            },
            currentTime: timeSec,
            entities,
          },
          skillsMap
        );

        res.writeHead(200, { "Content-Type": MIME_TYPES[".json"] });
        res.end(
          JSON.stringify({
            revision: liveSession.revision,
            scenarioId: sc.id,
            scenarioTitle: sc.title,
            currentTime: timeSec,
            visionMode: liveSession.visionMode,
            terrainVariant,
            isAram: isAramVariant(terrainVariant),
            aramGadgets,
            liveScoreboard,
            wardLedgerSummary,
            userOverridesCount:
              Object.keys(mergedOverrides.positions || {}).length +
              Object.keys(mergedOverrides.loadouts || {}).length +
              Object.keys(mergedOverrides.campStates || {}).length +
              (mergedOverrides.addedEntities || []).length,
            jungleCampsSummary,
            entitiesSummary: entities
              .filter((e) => !e.isDead && e.kind !== "turret" && e.kind !== "inhibitor")
              .map((e) => ({
                id: e.id,
                kind: e.kind,
                team: e.team,
                champion: e.champion || null,
                name: e.displayName || e.champion,
                x: Math.round(e.x),
                y: Math.round(e.y),
                hpPct: e.hpPct,
                liveKda: e.kind === "champion" ? e.liveKda : undefined,
                cs: e.kind === "champion" ? e.cs : undefined,
                overridden: Boolean(e.isOverridden || e.isUserAdded),
                ...(e.combatStats
                  ? {
                      level: e.combatStats.level,
                      attackRange: e.combatStats.attackRange,
                      moveSpeed: e.combatStats.moveSpeed,
                      ad: e.combatStats.ad,
                      ap: e.combatStats.ap,
                      maxHp: e.combatStats.maxHp,
                      curHp: e.combatStats.curHp,
                      armor: e.combatStats.armor,
                      mr: e.combatStats.mr,
                      attackSpeed: e.combatStats.attackSpeed,
                      abilityHaste: e.combatStats.abilityHaste,
                      flashReady: Boolean(e.flashReady),
                      ultReady: Boolean(e.ultReady),
                      items: e.combatStats.equippedItems.map((it) => `${it.name}(${it.id})`),
                      augments: (e.combatStats.equippedAugments || []).map(
                        (a) => `[${a.rarityCn}]${a.name}(${a.id})`
                      ),
                      spells: e.combatStats.spells.map(
                        (sp) => `${sp.key}:${sp.name}[Lv${sp.rank} CD=${sp.effectiveCd}s R=${sp.range}]`
                      ),
                    }
                  : {}),
              })),
            report,
          })
        );
        return;
      }

      // Live Hex ARAM Build Synergy & Item-Swap What-If endpoint for Browser 10-player Build Drawer
      if (req.method === "POST" && pathname === "/api/hex-audit") {
        const body = await readJsonBody(req);
        const sc = scenariosMap.get(body.scenarioId || liveSession.scenarioId) || defaultSc;
        const timeSec = typeof body.currentTime === "number" ? body.currentTime : liveSession.currentTime;
        const mergedOverrides = body.overrides || liveSession.overrides;
        const terrain = getTerrain(body.terrainVariant || liveSession.terrainVariant);
        const entities = evaluateScenarioAtTime(sc, timeSec, mergedOverrides, terrain, gameDataPayload);

        const champs = entities.filter((e) => e.kind === "champion");
        const syntheticMatch = buildSyntheticHexMatchFromScenario(
          sc,
          entities,
          timeSec,
          mergedOverrides
        );

        const focusEnt =
          champs.find((c) => c.id === (body.focusEntityId || sc.focusPlayerId)) || champs[0];
        const focusQuery = focusEnt?.displayName || focusEnt?.champion;
        const audit = analyzeHexBuildMatch(
          syntheticMatch,
          focusQuery,
          gameDataPayload,
          hexAugmentsPayload
        );
        let swapSimulation = null;
        if (body.swaps || body.newItems || body.newAugments) {
          swapSimulation = simulateHexBuildSwap(
            syntheticMatch,
            {
              focusQuery,
              swaps: body.swaps,
              newItems: body.newItems,
              newAugments: body.newAugments,
            },
            gameDataPayload,
            hexAugmentsPayload
          );
        }

        res.writeHead(200, { "Content-Type": MIME_TYPES[".json"] });
        res.end(
          JSON.stringify({
            focusEntityId: focusEnt?.id || null,
            audit,
            swapSimulation,
          })
        );
        return;
      }

      // Direct stateless /api/analyze kept for automated unit/HTTP tests & standalone snapshot HTML
      if (req.method === "POST" && pathname === "/api/analyze") {
        const body = await readJsonBody(req);
        const terrain = getTerrain(body.terrainVariant || "mountain");
        const report = await analyzeBoardState(terrain, body, skillsMap);
        res.writeHead(200, { "Content-Type": MIME_TYPES[".json"] });
        res.end(JSON.stringify(report));
        return;
      }

      // Static routing for /shared/* and /public/*
      let filePath = null;
      if (pathname.startsWith("/shared/")) {
        const rel = pathname.slice("/shared/".length);
        const candidate = path.resolve(SHARED_DIR, rel);
        if (candidate.startsWith(SHARED_DIR)) filePath = candidate;
      } else {
        const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const candidate = path.resolve(PUBLIC_DIR, rel);
        if (candidate.startsWith(PUBLIC_DIR)) filePath = candidate;
      }

      if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("404 Not Found");
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Cache-Control": ext === ".webp" ? "public, max-age=3600" : "no-cache",
      });
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.writeHead(500, { "Content-Type": MIME_TYPES[".json"] });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4173);
  const srv = createAppServer({ persistCustomScenarios: true });
  srv.listen(port, "127.0.0.1", () => {
    console.log(`LoL Tutor 8K Sandbox Daemon listening on http://127.0.0.1:${port}`);
  });
}
