/**
 * Serverless URL Hash Tactical Clip Codec (`#clip=z.<base64url>`)
 * ===============================================================
 * Enables zero-backend 1-click sharing of ANY match moment (including private local
 * `.rofl` / LCU imported matches that do not exist on the public static website!)
 * into WeChat / QQ / Bilibili / Discord:
 *  - Built-in scenarios encode only view + overrides + arrows (~180 chars).
 *  - Custom / local matches slice a self-contained +-30s (60-second playable window)
 *    with keyframe state delta-deduplication, preserving all 10 champions' 3s ROFL
 *    trajectories, items, exact real-time KDA kill ledger, active wards, destroyed
 *    turrets/inhibitors, and camp respawn timers (~2.4-3.6 KB, <4500 chars safe for WeChat!).
 */
import { SCENARIOS, interpolateKeyframes } from "./scenarios.mjs";

const BUILTIN_IDS = new Set(SCENARIOS.map((s) => s.id));

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(b64url) {
  const padLen = (4 - (b64url.length % 4)) % 4;
  const b64 = (b64url + "=".repeat(padLen)).replace(/-/g, "+").replace(/_/g, "/");
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

async function deflateBytes(rawBytes) {
  if (typeof CompressionStream === "function") {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    writer.write(rawBytes);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return { prefix: "z.", data: new Uint8Array(buf) };
  }
  return { prefix: "u.", data: rawBytes };
}

async function inflateBytes(prefix, dataBytes) {
  if (prefix === "z." && typeof DecompressionStream === "function") {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(dataBytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(buf);
  }
  return dataBytes;
}

export function slicePlayableClipScenario(scenario, centerTimeSec, halfWindowSec = 30) {
  const minT = scenario.startTime ?? 0;
  const maxT = scenario.endTime ?? 1800;
  const w0 = Math.max(minT, Math.floor(centerTimeSec - halfWindowSec));
  const w1 = Math.min(maxT, Math.ceil(centerTimeSec + halfWindowSec));

  const slicedEntities = [];
  for (const ent of scenario.entities || []) {
    if (ent.kind === "champion") {
      const kfs = ent.keyframes || [];
      const atStart = interpolateKeyframes(kfs, w0, null, 42, ent.team);
      const anchor0 = {
        t: w0,
        x: Math.round(atStart.x ?? 7500),
        y: Math.round(atStart.y ?? 7500),
        hpPct: Math.round(atStart.hpPct ?? 100),
        level: atStart.level ?? ent.level ?? 1,
        cs: atStart.cs ?? ent.cs ?? 0,
        items: Array.isArray(atStart.items) ? atStart.items : ent.items || [],
      };
      if (typeof atStart.respawnRemainingSec === "number" && atStart.hpPct <= 0) {
        anchor0.respawnDuration = atStart.respawnRemainingSec;
      }

      let prevHp = anchor0.hpPct;
      let prevLv = anchor0.level;
      let prevCs = anchor0.cs;
      let prevItemsKey = (anchor0.items || []).join(",");

      const inside = [];
      for (const k of kfs) {
        if (k.t <= w0 || k.t > w1 + 4) continue;
        const c = { t: Math.round(k.t), x: Math.round(k.x), y: Math.round(k.y) };
        const hp = typeof k.hpPct === "number" ? Math.round(k.hpPct) : prevHp;
        if (hp !== prevHp) {
          c.hpPct = hp;
          prevHp = hp;
        }
        if (typeof k.level === "number" && k.level !== prevLv) {
          c.level = k.level;
          prevLv = k.level;
        }
        if (typeof k.cs === "number" && k.cs !== prevCs) {
          c.cs = k.cs;
          prevCs = k.cs;
        }
        if (typeof k.respawnDuration === "number") c.respawnDuration = k.respawnDuration;
        if (Array.isArray(k.items)) {
          const ik = k.items.join(",");
          if (ik !== prevItemsKey) {
            c.items = k.items;
            prevItemsKey = ik;
          }
        }
        if (Array.isArray(k.respawnItems) && k.respawnItems.length) c.respawnItems = k.respawnItems;
        if (k.instantTeleport) c.instantTeleport = k.instantTeleport;
        if (k.dashOverWall) c.dashOverWall = true;
        inside.push(c);
      }

      slicedEntities.push({
        id: ent.id,
        kind: "champion",
        team: ent.team,
        role: ent.role,
        champion: ent.champion,
        displayName: ent.displayName,
        kills: ent.kills ?? 0,
        deaths: ent.deaths ?? 0,
        assists: ent.assists ?? 0,
        win: ent.win,
        level: ent.level ?? 1,
        items: ent.items || [],
        augments: ent.augments?.length ? ent.augments : undefined,
        isJungler: ent.isJungler || undefined,
        keyframes: [anchor0, ...inside],
      });
    } else if (
      ent.kind === "stealth_ward" ||
      ent.kind === "control_ward" ||
      ent.kind === "farsight_ward"
    ) {
      const sp = ent.spawnTime ?? 0;
      const ex = ent.expireTime ?? 9999;
      if (ex < w0 || sp > w1) continue;
      const pt = ent.keyframes?.[0] || { t: sp, x: ent.x ?? 7500, y: ent.y ?? 7500 };
      slicedEntities.push({
        id: ent.id,
        kind: ent.kind,
        team: ent.team,
        displayName: ent.displayName,
        spawnTime: sp,
        expireTime: ex,
        keyframes: [{ t: sp, x: Math.round(pt.x), y: Math.round(pt.y) }],
      });
    }
  }

  // Keep compact kill & objective skirmishes up to `w1` so real-time KDA & Dragons/Barons stay 100% exact!
  const compactSkirmishes = (scenario.skirmishes || [])
    .filter((sk) => (sk.time ?? 0) <= w1 + 2)
    .map((sk) => {
      const inPlayWindow = sk.time >= w0 - 11;
      if (inPlayWindow) {
        return {
          time: sk.time,
          x: Math.round(sk.x ?? 7500),
          y: Math.round(sk.y ?? 7500),
          label: sk.label,
          victimId: sk.victimId || undefined,
          killerId: sk.killerId || undefined,
          killerTeam: sk.killerTeam || undefined,
          participantIds: sk.participantIds?.length ? sk.participantIds : undefined,
        };
      }
      // Pre-window event: strip spatial banner coords & verbose text, keep only KDA / Dragon / Baron ledger tags
      const rawLbl = String(sk.label || "");
      const objTag = /大龙|纳什男爵|BARON/i.test(rawLbl)
        ? "大龙"
        : /小龙|炼狱亚龙|山脉亚龙|海洋亚龙|云端亚龙|海克斯亚龙|炼金亚龙|DRAGON/i.test(rawLbl)
        ? "小龙"
        : undefined;
      return {
        time: sk.time,
        label: sk.victimId ? undefined : objTag,
        victimId: sk.victimId || undefined,
        killerId: sk.killerId || undefined,
        killerTeam: sk.killerTeam || undefined,
        participantIds: sk.participantIds?.length ? sk.participantIds : undefined,
      };
    });

  // Keep camp respawn windows overlapping `[w0, w1]`
  let observedCampWindows = undefined;
  if (scenario.observedCampWindows && typeof scenario.observedCampWindows === "object") {
    observedCampWindows = {};
    for (const [cid, wins] of Object.entries(scenario.observedCampWindows)) {
      if (!Array.isArray(wins)) continue;
      const rel = wins.filter((w) => w.respawnAtSec >= w0 - 5 && w.clearSec <= w1 + 5);
      if (rel.length > 0) observedCampWindows[cid] = rel;
    }
  }

  const clipMarkers = (scenario.timelineMarkers || []).filter(
    (m) => m.time >= w0 && m.time <= w1
  );

  // Only keep destroyedTurrets up to `w1 + 5` (future turret deaths don't affect `[w0, w1]`)
  let compactDestroyed = undefined;
  if (scenario.destroyedTurrets && typeof scenario.destroyedTurrets === "object") {
    compactDestroyed = {};
    for (const [tid, destroySec] of Object.entries(scenario.destroyedTurrets)) {
      if (destroySec <= w1 + 5) compactDestroyed[tid] = destroySec;
    }
  }

  return rehydrateClipKeyframes({
    id: `shared_${String(scenario.id || "clip").replace(/^shared_/, "")}_${Math.round(centerTimeSec)}`,
    schema: "loltutor.replay_clip.v1",
    isSharedClip: true,
    gameMode: scenario.gameMode,
    seasonRuleset: scenario.seasonRuleset,
    elementalRift: scenario.elementalRift,
    riftVariant: scenario.riftVariant,
    title: `[分享片段] ${String(scenario.title || "战术复盘").replace(/^\[分享片段\]\s*/, "")}`,
    subtitle: "来自好友分享的免安装 60 秒实测复盘切片 · 可自由播放、切红蓝视野、拖棋子推演",
    focusPlayerId: scenario.focusPlayerId,
    enemyJunglerId: scenario.enemyJunglerId,
    focusTeam: scenario.focusTeam || "blue",
    startTime: w0,
    endTime: w1,
    decisionTime: Math.round(centerTimeSec),
    destroyedTurrets: compactDestroyed || {},
    hasRoflVisionSample: scenario.hasRoflVisionSample
      ? {
          startSec: w0,
          endSec: w1,
          wardCount: slicedEntities.filter((e) => e.kind !== "champion").length,
        }
      : undefined,
    observedCampWindows,
    skirmishes: compactSkirmishes,
    timelineMarkers: clipMarkers,
    entities: slicedEntities,
  });
}

function dehydrateScenarioForWire(sc) {
  const clone = JSON.parse(JSON.stringify(sc));
  for (const ent of clone.entities || []) {
    if (ent.kind !== "champion" || !Array.isArray(ent.keyframes) || ent.keyframes.length === 0) {
      continue;
    }
    let prevHp = ent.keyframes[0].hpPct ?? 100;
    let prevLv = ent.keyframes[0].level ?? ent.level ?? 1;
    let prevCs = ent.keyframes[0].cs ?? 0;
    let prevItems = (ent.keyframes[0].items || []).join(",");
    for (let i = 1; i < ent.keyframes.length; i++) {
      const k = ent.keyframes[i];
      if (k.hpPct === prevHp) delete k.hpPct;
      else if (typeof k.hpPct === "number") prevHp = k.hpPct;

      if (k.level === prevLv) delete k.level;
      else if (typeof k.level === "number") prevLv = k.level;

      if (k.cs === prevCs) delete k.cs;
      else if (typeof k.cs === "number") prevCs = k.cs;

      if (Array.isArray(k.items)) {
        const ik = k.items.join(",");
        if (ik === prevItems) delete k.items;
        else prevItems = ik;
      }
    }
  }
  return clone;
}

function rehydrateClipKeyframes(sc) {
  if (!sc || !Array.isArray(sc.entities)) return sc;
  for (const ent of sc.entities) {
    if (ent.kind !== "champion" || !Array.isArray(ent.keyframes) || ent.keyframes.length === 0) {
      continue;
    }
    let curHp = ent.keyframes[0].hpPct ?? 100;
    let curLv = ent.keyframes[0].level ?? ent.level ?? 1;
    let curCs = ent.keyframes[0].cs ?? 0;
    let curItems = Array.isArray(ent.keyframes[0].items) ? ent.keyframes[0].items : ent.items || [];
    for (let i = 0; i < ent.keyframes.length; i++) {
      const k = ent.keyframes[i];
      if (typeof k.hpPct === "number") curHp = k.hpPct;
      else k.hpPct = curHp;

      if (typeof k.level === "number") curLv = k.level;
      else k.level = curLv;

      if (typeof k.cs === "number") curCs = k.cs;
      else k.cs = curCs;

      if (Array.isArray(k.items)) curItems = k.items;
      else k.items = [...curItems];
    }
  }
  return sc;
}

function cleanOverrides(ov) {
  if (!ov) return undefined;
  const hasPos = ov.positions && Object.keys(ov.positions).length > 0;
  const hasHp = ov.hpPcts && Object.keys(ov.hpPcts).length > 0;
  const hasLo = ov.loadouts && Object.keys(ov.loadouts).length > 0;
  const hasCs = ov.campStates && Object.keys(ov.campStates).length > 0;
  const hasAdd = Array.isArray(ov.addedEntities) && ov.addedEntities.length > 0;
  const hasRem = Array.isArray(ov.removedIds) && ov.removedIds.length > 0;
  if (!hasPos && !hasHp && !hasLo && !hasCs && !hasAdd && !hasRem) return undefined;
  return {
    positions: hasPos ? ov.positions : undefined,
    hpPcts: hasHp ? ov.hpPcts : undefined,
    loadouts: hasLo ? ov.loadouts : undefined,
    campStates: hasCs ? ov.campStates : undefined,
    addedEntities: hasAdd ? ov.addedEntities : undefined,
    removedIds: hasRem ? ov.removedIds : undefined,
  };
}

export async function encodeShareClipToHash(scenario, viewState, halfWindowSec = 30) {
  const isBuiltin = BUILTIN_IDS.has(scenario.id);
  const payload = {
    v: 1,
    t: Math.round((viewState.currentTime ?? 0) * 10) / 10,
    vm: viewState.visionMode || "blue",
    tv: viewState.terrainVariant || scenario.riftVariant || "mountain",
    sel: viewState.selectedEntityId || undefined,
    cam: viewState.camera
      ? {
          centerX: Math.round(viewState.camera.centerX),
          centerY: Math.round(viewState.camera.centerY),
          zoom: Math.round((viewState.camera.zoom || 1.8) * 100) / 100,
        }
      : undefined,
    ov: cleanOverrides(viewState.overrides),
    ar:
      Array.isArray(viewState.arrows) && viewState.arrows.length > 0
        ? viewState.arrows.map((a) => ({
            fromX: Math.round(a.fromX),
            fromY: Math.round(a.fromY),
            toX: Math.round(a.toX),
            toY: Math.round(a.toY),
          }))
        : undefined,
  };

  if (isBuiltin) {
    payload.b = scenario.id;
  } else {
    const sliced = slicePlayableClipScenario(scenario, payload.t, halfWindowSec);
    payload.sc = dehydrateScenarioForWire(sliced);
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const { prefix, data } = await deflateBytes(jsonBytes);
  return `#clip=${prefix}${bytesToBase64Url(data)}`;
}

export async function decodeShareClipFromHash(hashStr) {
  const raw = String(hashStr || "").replace(/^#/, "");
  if (!raw.startsWith("clip=")) return null;
  const body = raw.slice(5);
  const prefix = body.startsWith("z.") || body.startsWith("u.") ? body.slice(0, 2) : "u.";
  const b64 = body.startsWith("z.") || body.startsWith("u.") ? body.slice(2) : body;
  const compressed = base64UrlToBytes(b64);
  const jsonBytes = await inflateBytes(prefix, compressed);
  const parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
  if (!parsed || parsed.v !== 1) return null;

  return {
    builtinId: parsed.b || null,
    scenario: parsed.sc ? rehydrateClipKeyframes(parsed.sc) : null,
    viewState: {
      currentTime: parsed.t,
      visionMode: parsed.vm,
      terrainVariant: parsed.tv,
      selectedEntityId: parsed.sel || null,
      camera: parsed.cam || null,
      overrides: {
        positions: parsed.ov?.positions || {},
        hpPcts: parsed.ov?.hpPcts || {},
        loadouts: parsed.ov?.loadouts || {},
        campStates: parsed.ov?.campStates || {},
        addedEntities: parsed.ov?.addedEntities || [],
        removedIds: parsed.ov?.removedIds || [],
      },
      arrows: parsed.ar || [],
    },
  };
}
