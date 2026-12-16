/**
 * Isomorphic LCU Timeline & Local `.rofl` Trailer -> VisionDiff Scenario Converter
 * ================================================================================
 * Zero Node.js built-ins (`fs` / `path` / `Buffer`). Runs identically in:
 *  1) Browser (`visiondiff.com` pulling raw LCU JSON from `VisionDiffHelper.exe` on `127.0.0.1:4175`,
 *     OR parsing a local `.rofl` via `File.slice(-524288)` with 0 bytes uploaded to any server);
 *  2) Local Node CLI / MCP Server (`tools/import_lcu_match.mjs`, `server/index.mjs`).
 */
import {
  SUMMONERS_RIFT_TURRETS,
  SUMMONERS_RIFT_INHIBITORS,
  ARAM_BRIDGE_TURRETS,
  ARAM_INHIBITORS,
  SUMMONERS_RIFT_CAMPS,
  computeWardReachableCandidates,
  interpolateKeyframes,
} from "./scenarios.mjs";

const ROLE_DEFAULT_ANCHORS = {
  blue: {
    TOP: { x: 2650, y: 12850 },
    JUNGLE: { x: 6850, y: 5450 },
    MIDDLE: { x: 6550, y: 6550 },
    BOTTOM: { x: 12150, y: 2450 },
    UTILITY: { x: 11850, y: 2650 },
  },
  red: {
    TOP: { x: 3550, y: 13450 },
    JUNGLE: { x: 7450, y: 9650 },
    MIDDLE: { x: 7450, y: 7450 },
    BOTTOM: { x: 12850, y: 3250 },
    UTILITY: { x: 12550, y: 3450 },
  },
};

const ARAM_BRIDGE_SLOTS = {
  blue: [
    { x: 5625, y: 6344 },
    { x: 5680, y: 5450 },
    { x: 5420, y: 5180 },
    { x: 5140, y: 4880 },
    { x: 4950, y: 4680 },
  ],
  red: [
    { x: 6481, y: 7197 },
    { x: 6520, y: 6280 },
    { x: 6780, y: 6540 },
    { x: 7060, y: 6820 },
    { x: 7260, y: 7020 },
  ],
};

function stripRoflExt(fileName = "match.rofl") {
  const base = String(fileName).split(/[\\/]/).pop() || "match";
  return base.replace(/\.rofl$/i, "");
}

export function normalizeItemIdWithData(rawId, gameData) {
  const s = String(rawId || 0).trim();
  if (!s || s === "0") return null;
  const items = gameData?.items || {};
  if (items[s]) return s;
  const stripped = s.replace(/^(12|22|44)(\d{4})$/, "$2");
  if (stripped !== s && items[stripped]) return stripped;
  return null;
}

/**
 * Scan a `Uint8Array` chunk (head 64KB or tail 512KB of `.rofl` / `ROFL2`) for `"gameLength"` JSON block.
 */
export function extractRoflMetadataJsonFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null;
  const needle = new TextEncoder().encode('"gameLength"');
  let idx = -1;
  outer: for (let i = 0; i <= bytes.length - needle.length; i++) {
    if (bytes[i] !== needle[0]) continue;
    for (let j = 1; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue outer;
    }
    idx = i;
    break;
  }
  if (idx === -1) return null;

  let start = idx;
  while (start > 0 && bytes[start] !== 0x7b) start--;
  if (bytes[start] !== 0x7b) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < bytes.length; i++) {
    const ch = bytes[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === 0x5c) esc = true;
      else if (ch === 0x22) inStr = false;
      continue;
    }
    if (ch === 0x22) inStr = true;
    else if (ch === 0x7b) depth++;
    else if (ch === 0x7d) {
      depth--;
      if (depth === 0) {
        try {
          const text = new TextDecoder("utf-8").decode(bytes.subarray(start, i + 1));
          return JSON.parse(text);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parseRoflSummaryFromJsonObj(
  jsonObj,
  { fileName = "match.rofl", fileSize = 0, magic = "ROFL" } = {}
) {
  if (!jsonObj || typeof jsonObj !== "object") {
    throw new Error("Invalid .rofl metadata JSON object.");
  }
  let statsPlayers = [];
  if (typeof jsonObj.statsJson === "string") {
    try {
      statsPlayers = JSON.parse(jsonObj.statsJson);
    } catch {}
  } else if (Array.isArray(jsonObj.statsJson)) {
    statsPlayers = jsonObj.statsJson;
  }

  const participants = statsPlayers.map((p) => {
    const items = [p.ITEM0, p.ITEM1, p.ITEM2, p.ITEM3, p.ITEM4, p.ITEM5]
      .map((v) => String(v || "0"))
      .filter((v) => v !== "0" && v !== "");
    const augments = [
      p.PLAYER_AUGMENT_1,
      p.PLAYER_AUGMENT_2,
      p.PLAYER_AUGMENT_3,
      p.PLAYER_AUGMENT_4,
      p.PLAYER_AUGMENT_5,
      p.PLAYER_AUGMENT_6,
    ]
      .map((v) => Number(v || 0))
      .filter((v) => Number.isFinite(v) && v > 0);
    const goldEarned = Number(p.GOLD_EARNED || 0);
    const goldSpent = Number(p.GOLD_SPENT || 0);
    return {
      riotId: p.RIOT_ID_GAME_NAME || p.NAME || "",
      champion: p.SKIN || "",
      team: String(p.TEAM) === "100" ? "blue" : "red",
      role: p.TEAM_POSITION || p.INDIVIDUAL_POSITION || "",
      win: p.WIN === "Win",
      level: Number(p.LEVEL || 0),
      kills: Number(p.CHAMPIONS_KILLED || 0),
      deaths: Number(p.NUM_DEATHS || 0),
      assists: Number(p.ASSISTS || 0),
      cs: Number(p.MINIONS_KILLED || 0) + Number(p.NEUTRAL_MINIONS_KILLED || 0),
      visionScore: Number(p.VISION_SCORE || 0),
      items,
      augments,
      goldEarned,
      goldSpent,
      unspentGoldAtEnd: Math.max(0, goldEarned - goldSpent),
      longestTimeSpentLivingSec: Number(p.LONGEST_TIME_SPENT_LIVING || 0),
      damageToChampions: Number(p.TOTAL_DAMAGE_DEALT_TO_CHAMPIONS || 0),
      physicalDamageToChampions: Number(p.PHYSICAL_DAMAGE_DEALT_TO_CHAMPIONS || 0),
      magicDamageToChampions: Number(p.MAGIC_DAMAGE_DEALT_TO_CHAMPIONS || 0),
      trueDamageToChampions: Number(p.TRUE_DAMAGE_DEALT_TO_CHAMPIONS || 0),
      totalHeal: Number(p.TOTAL_HEAL || 0),
      totalHealOnTeammates: Number(p.TOTAL_HEAL_ON_TEAMMATES || 0),
      totalShieldedOnTeammates: Number(p.TOTAL_DAMAGE_SHIELDED_ON_TEAMMATES || 0),
      damageTaken: Number(p.TOTAL_DAMAGE_TAKEN || 0),
      damageSelfMitigated: Number(p.TOTAL_DAMAGE_SELF_MITIGATED || 0),
      hexgatesUsed: Number(p.Missions_HexgatesUsed || 0),
    };
  });

  const hasAugments = participants.some((p) => p.augments.length > 0);
  const isAramLike =
    participants.length > 0 &&
    participants.every((p) => p.visionScore === 0 || !p.role || p.role === "Invalid");
  const gameMode = hasAugments ? "HEX_ARAM" : isAramLike ? "ARAM" : "CLASSIC_SR";

  return {
    fileName,
    fileSizeBytes: fileSize,
    magic,
    gameMode,
    gameVersion: jsonObj.gameVersion || "unknown",
    gameLengthSec: jsonObj.gameLength ? Math.round(Number(jsonObj.gameLength) / 1000) : 1200,
    participantCount: participants.length,
    participants,
  };
}

export function parseRoflSummaryFromChunks({ fileName = "match.rofl", fileSize = 0, headBytes, tailBytes }) {
  const magic =
    headBytes && headBytes.length >= 4
      ? new TextDecoder("ascii").decode(headBytes.subarray(0, 4))
      : "ROFL";
  const jsonObj =
    (tailBytes && extractRoflMetadataJsonFromBytes(tailBytes)) ||
    (headBytes && extractRoflMetadataJsonFromBytes(headBytes));
  if (!jsonObj) {
    throw new Error("Could not find unencrypted match metadata inside .rofl file.");
  }
  return parseRoflSummaryFromJsonObj(jsonObj, { fileName, fileSize, magic });
}

/**
 * Browser-only zero-upload `.rofl` reader (`File.slice` reads <= 576 KB in < 5ms, 0 bytes sent to server).
 */
export async function parseRoflFileInBrowser(file) {
  const size = file.size || 0;
  const headSlice = file.slice(0, Math.min(65536, size));
  const tailSlice = file.slice(Math.max(0, size - 524288), size);
  const [headBuf, tailBuf] = await Promise.all([headSlice.arrayBuffer(), tailSlice.arrayBuffer()]);
  return parseRoflSummaryFromChunks({
    fileName: file.name || "match.rofl",
    fileSize: size,
    headBytes: new Uint8Array(headBuf),
    tailBytes: new Uint8Array(tailBuf),
  });
}

export function buildScenarioFromRoflSummaryPayload(roflMeta, gameData, preferredAramVariant = null) {
  const itemsDict = gameData?.items || {};
  const champsDict = gameData?.champions || {};
  const isAram = roflMeta.gameMode === "HEX_ARAM" || roflMeta.gameMode === "ARAM";
  const rolesOrder = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];
  const teamIdx = { blue: 0, red: 0 };
  const matchLen = Math.max(300, roflMeta.gameLengthSec || 1200);
  const decisionSec = Math.round(matchLen * 0.88);

  let focusPlayerId = null;
  let focusTeam = "blue";
  const hoardingMarkers = [];

  const entities = (roflMeta.participants || []).map((p, i) => {
    const team = p.team === "red" ? "red" : "blue";
    const slotIdx = teamIdx[team]++ % 5;
    const fallbackRole = rolesOrder[slotIdx];
    const role = ROLE_DEFAULT_ANCHORS[team][p.role] ? p.role : fallbackRole;
    const validItems = (p.items || [])
      .map((id) => normalizeItemIdWithData(id, gameData))
      .filter((id) => id && itemsDict[id]);
    const chMeta = champsDict[p.champion];
    const entId = `${team}_${i}_${(p.champion || "champ").toLowerCase()}`;

    const isUser =
      (roflMeta.focusRiotId && p.riotId === roflMeta.focusRiotId) ||
      (p.riotId || "").includes("DemoSummoner");
    if (isUser) {
      focusPlayerId = entId;
      focusTeam = team;
    }

    const finalLv = Math.max(3, Math.min(18, p.level || 16));
    let keyframes;
    if (isAram) {
      const anchor = ARAM_BRIDGE_SLOTS[team][slotIdx];
      const dir = team === "blue" ? 1 : -1;
      keyframes = [
        {
          t: 0,
          x: anchor.x - dir * 650,
          y: anchor.y - dir * 650,
          hpPct: 100,
          level: 3,
          items: validItems.slice(0, 1),
        },
        {
          t: Math.min(225, Math.round(matchLen * 0.24)),
          x: anchor.x - dir * 280,
          y: anchor.y - dir * 280,
          hpPct: 86,
          level: Math.min(finalLv, 7),
          items: validItems.slice(0, 2),
        },
        {
          t: Math.min(450, Math.round(matchLen * 0.48)),
          x: anchor.x,
          y: anchor.y,
          hpPct: 78,
          level: Math.min(finalLv, 11),
          items: validItems.slice(0, 3),
        },
        {
          t: Math.min(690, Math.round(matchLen * 0.72)),
          x: anchor.x + dir * 180,
          y: anchor.y + dir * 180,
          hpPct: 84,
          level: Math.min(finalLv, 15),
          items: validItems.slice(0, 5),
        },
        {
          t: matchLen,
          x: anchor.x + dir * 260,
          y: anchor.y + dir * 260,
          hpPct: p.win ? 82 : 28,
          level: finalLv,
          items: validItems,
        },
      ];
      if ((p.longestTimeSpentLivingSec || 0) >= 270 || (p.unspentGoldAtEnd || 0) >= 2200) {
        if (isUser || hoardingMarkers.length === 0) {
          hoardingMarkers.push({
            time: Math.round(matchLen * 0.62),
            label: `💰 ${chMeta?.name || p.champion} 憋钱不死节点`,
            kind: "danger",
          });
        }
      }
    } else {
      const xy = ROLE_DEFAULT_ANCHORS[team][role];
      keyframes = [
        { t: 0, x: xy.x + (i % 2) * 140, y: xy.y - (i % 2) * 140, hpPct: 100, level: finalLv },
      ];
    }

    return {
      id: entId,
      kind: "champion",
      team,
      role,
      champion: chMeta ? chMeta.id : p.champion || "Jax",
      displayName: `${isUser ? "你" : p.riotId || p.champion} (${chMeta?.name || p.champion})`,
      riotId: p.riotId || p.champion,
      win: Boolean(p.win),
      kills: p.kills ?? 0,
      deaths: p.deaths ?? 0,
      assists: p.assists ?? 0,
      level: finalLv,
      hpPct: 100,
      items: validItems,
      augments: p.augments || [],
      combatLedger: {
        goldEarned: p.goldEarned || 0,
        goldSpent: p.goldSpent || 0,
        unspentGoldAtEnd: p.unspentGoldAtEnd || 0,
        longestTimeSpentLivingSec: p.longestTimeSpentLivingSec || 0,
        damageToChampions: p.damageToChampions || 0,
        physicalDamageToChampions: p.physicalDamageToChampions || 0,
        magicDamageToChampions: p.magicDamageToChampions || 0,
        trueDamageToChampions: p.trueDamageToChampions || 0,
        totalHeal: p.totalHeal || 0,
        totalHealOnTeammates: p.totalHealOnTeammates || 0,
        totalShieldedOnTeammates: p.totalShieldedOnTeammates || 0,
        damageTaken: p.damageTaken || 0,
        damageSelfMitigated: p.damageSelfMitigated || 0,
      },
      flashReady: true,
      ultReady: true,
      keyframes,
    };
  });

  if (!focusPlayerId) focusPlayerId = entities[0]?.id || "blue_0";
  const focusEnt = entities.find((e) => e.id === focusPlayerId) || entities[0];

  const usedHexgates = (roflMeta.participants || []).some((p) => (p.hexgatesUsed || 0) > 0);
  const autoAramVariant =
    preferredAramVariant ||
    (usedHexgates ? "howling_abyss" : matchLen % 2 === 0 ? "spirit_blossom" : "butchers_bridge");

  const aramMarkers = isAram
    ? [
        { time: Math.min(225, Math.round(matchLen * 0.24)), label: "✦ 第2海克斯解锁", kind: "camp" },
        { time: Math.min(450, Math.round(matchLen * 0.48)), label: "✦ 第3海克斯解锁", kind: "camp" },
        ...hoardingMarkers.slice(0, 1),
        { time: Math.min(690, Math.round(matchLen * 0.72)), label: "✦ 第4海克斯成型", kind: "camp" },
        { time: decisionSec, label: "★ 终盘团战构筑复盘点", kind: "decision" },
      ].sort((a, b) => a.time - b.time)
    : [];

  const cleanStem = stripRoflExt(roflMeta.fileName);
  return {
    id: `rofl_${cleanStem.toLowerCase()}`,
    schema: "loltutor.replay_clip.v1",
    gameMode: roflMeta.gameMode || "CLASSIC_SR",
    hasRealTimeline: false,
    title: `${roflMeta.gameMode === "HEX_ARAM" ? "[海斗·仅终盘构筑] " : "[仅终盘构筑] "}${
      focusEnt?.displayName || ""
    } ${focusEnt?.kills ?? 0}/${focusEnt?.deaths ?? 0}/${focusEnt?.assists ?? 0} (${
      focusEnt?.win ? "胜" : "败"
    } · ${cleanStem})`,
    subtitle: `离线 .rofl 结算头本地解析（0字节上传原文件；启动 VisionDiff Win 同步助手可自动拉取客户端逐秒走位与插眼时间轴）`,
    riftVariant: isAram ? autoAramVariant : "mountain",
    focusPlayerId,
    enemyJunglerId: entities.find((e) => e.team !== focusTeam)?.id || entities[5]?.id,
    focusTeam,
    startTime: 0,
    endTime: matchLen,
    decisionTime: isAram ? decisionSec : Math.round(matchLen * 0.5),
    defaultCamera: isAram
      ? { centerX: 6250, centerY: 6250, zoom: 1.9 }
      : { centerX: 7500, centerY: 7500, zoom: 1.55 },
    destroyedTurrets: isAram
      ? {
          aram_turret_blue_t1: Math.round(matchLen * 0.36),
          aram_turret_red_t1: Math.round(matchLen * 0.41),
        }
      : {},
    campClears: [],
    timelineMarkers: aramMarkers,
    entities,
  };
}

export function buildScenarioFromLcuTimelinePayload(
  fullGame,
  timeline,
  mySummonerId,
  gameData,
  opts = {}
) {
  const itemsDict = gameData?.items || {};
  const champByKey = new Map();
  for (const ch of Object.values(gameData?.champions || {})) {
    if (ch.key) champByKey.set(Number(ch.key), ch);
  }

  const gameId = fullGame.gameId;
  const durationSec = Number(fullGame.gameDuration || 1200);
  const roflMeta = opts.roflMeta || null;
  const isAramMap =
    Number(fullGame.mapId) === 12 ||
    fullGame.gameMode === "ARAM" ||
    fullGame.gameMode === "KIWI" ||
    roflMeta?.gameMode === "HEX_ARAM" ||
    roflMeta?.gameMode === "ARAM";

  const identities = new Map();
  for (const pi of fullGame.participantIdentities || []) {
    identities.set(pi.participantId, pi.player || {});
  }

  let focusPlayerId = "p1";
  let focusTeam = "blue";
  let enemyJunglerId = "p6";

  const participantsByPid = new Map();
  for (const p of fullGame.participants || []) {
    const pid = p.participantId;
    const team = p.teamId === 100 ? "blue" : "red";
    const ch = champByKey.get(Number(p.championId));
    const champId = ch?.id || "Jax";
    const cnName = ch?.name || champId;
    const player = identities.get(pid) || {};
    const sname = player.gameName || player.summonerName || `P${pid}`;
    const st = p.stats || {};
    const roflP = roflMeta?.participants?.find(
      (rp) => rp.team === team && (rp.champion || "").toLowerCase() === champId.toLowerCase()
    );
    const finalItems = [st.item0, st.item1, st.item2, st.item3, st.item4, st.item5]
      .map((x) => normalizeItemIdWithData(x, gameData))
      .filter(Boolean);
    let augments = [
      st.playerAugment1,
      st.playerAugment2,
      st.playerAugment3,
      st.playerAugment4,
      st.playerAugment5,
      st.playerAugment6,
    ]
      .map((x) => Number(x || 0))
      .filter((x) => Number.isFinite(x) && x > 0);
    if (augments.length === 0 && roflP?.augments?.length) {
      augments = [...roflP.augments];
    }
    const role = p.timeline?.lane || "";
    const entId = `${team}_p${pid}_${champId.toLowerCase()}`;

    const isMe =
      (mySummonerId && Number(player.summonerId) === Number(mySummonerId)) ||
      (!mySummonerId && pid === 1);
    if (isMe) {
      focusPlayerId = entId;
      focusTeam = team;
    }

    participantsByPid.set(pid, {
      pid,
      id: entId,
      kind: "champion",
      team,
      role,
      champion: champId,
      displayName: `${isMe ? "你" : sname} (${cnName})`,
      riotId: sname,
      win: Boolean(st.win ?? roflP?.win),
      kills: Number(st.kills ?? roflP?.kills ?? 0),
      deaths: Number(st.deaths ?? roflP?.deaths ?? 0),
      assists: Number(st.assists ?? roflP?.assists ?? 0),
      level: Number(st.champLevel || roflP?.level || 1),
      hpPct: 100,
      items:
        finalItems.length > 0
          ? finalItems
          : (roflP?.items || []).map((x) => normalizeItemIdWithData(x, gameData)).filter(Boolean),
      augments,
      combatLedger: {
        goldEarned: Number(st.goldEarned || roflP?.goldEarned || 0),
        goldSpent: Number(st.goldSpent || roflP?.goldSpent || 0),
        longestTimeSpentLivingSec: Number(
          st.longestTimeSpentLiving || roflP?.longestTimeSpentLivingSec || 0
        ),
        damageToChampions: Number(
          st.totalDamageDealtToChampions || roflP?.damageToChampions || 0
        ),
        physicalDamageToChampions: Number(
          st.physicalDamageDealtToChampions || roflP?.physicalDamageToChampions || 0
        ),
        magicDamageToChampions: Number(
          st.magicDamageDealtToChampions || roflP?.magicDamageToChampions || 0
        ),
        trueDamageToChampions: Number(
          st.trueDamageDealtToChampions || roflP?.trueDamageToChampions || 0
        ),
        totalHeal: Number(st.totalHeal || roflP?.totalHeal || 0),
        totalHealOnTeammates: Number(
          st.totalHealOnTeammates || roflP?.totalHealOnTeammates || 0
        ),
        totalShieldedOnTeammates: Number(
          st.totalDamageShieldedOnTeammates || roflP?.totalShieldedOnTeammates || 0
        ),
        damageTaken: Number(st.totalDamageTaken || roflP?.damageTaken || 0),
        damageSelfMitigated: Number(
          st.damageSelfMitigated || roflP?.damageSelfMitigated || 0
        ),
      },
      flashReady: true,
      ultReady: true,
      keyframes: [],
      isJungler: p.spell1Id === 11 || p.spell2Id === 11 || role === "JUNGLE",
    });
  }

  for (const p of participantsByPid.values()) {
    if (p.team !== focusTeam && p.isJungler) {
      enemyJunglerId = p.id;
      break;
    }
  }

  const timelineMarkers = [];
  const skirmishes = [];
  const destroyedTurrets = {};
  const dragonKills = [];
  const campClears = [];
  const goldHoardingWindows = [];
  const hoardStreakByPid = new Map();
  const prevJgCs = new Map();
  const rawWardOps = [];
  const isS2026 = /^1[6-9]\./.test(String(fullGame.gameVersion || ""));
  let firstFocusDeathSec = null;

  const invByPid = new Map();
  const skillsByPid = new Map();
  for (const pid of participantsByPid.keys()) {
    invByPid.set(pid, []);
    skillsByPid.set(pid, { Q: 0, W: 0, E: 0, R: 0 });
  }

  const snapshotValidItems = (pid) =>
    (invByPid.get(pid) || [])
      .map((id) => normalizeItemIdWithData(id, gameData))
      .filter(Boolean)
      .slice(0, 6);

  const snapshotSkills = (pid) => ({ ...(skillsByPid.get(pid) || { Q: 0, W: 0, E: 0, R: 0 }) });
  const minStartLevel = isAramMap ? 3 : 1;
  let itemPurchaseEventCount = 0;

  for (const fr of timeline?.frames || []) {
    const tSec = Math.round(Number(fr.timestamp || 0) / 1000);
    const events = [...(fr.events || [])].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    for (const ev of events) {
      const evSec = Math.round(Number(ev.timestamp || 0) / 1000);
      const pid = Number(ev.participantId || 0);

      if (ev.type === "ITEM_PURCHASED" && invByPid.has(pid)) {
        itemPurchaseEventCount += 1;
        const iid = normalizeItemIdWithData(ev.itemId, gameData) || String(ev.itemId || 0);
        invByPid.get(pid).push(iid);
      } else if ((ev.type === "ITEM_DESTROYED" || ev.type === "ITEM_SOLD") && invByPid.has(pid)) {
        const iid = normalizeItemIdWithData(ev.itemId, gameData) || String(ev.itemId || 0);
        const arr = invByPid.get(pid);
        let idx = arr.lastIndexOf(iid);
        if (idx < 0) idx = arr.lastIndexOf(String(ev.itemId || 0));
        if (idx >= 0) arr.splice(idx, 1);
      } else if (ev.type === "ITEM_UNDO" && invByPid.has(pid)) {
        const beforeId = normalizeItemIdWithData(ev.beforeId, gameData) || String(ev.beforeId || 0);
        const afterId = normalizeItemIdWithData(ev.afterId, gameData) || String(ev.afterId || 0);
        const arr = invByPid.get(pid);
        if (beforeId && beforeId !== "0") {
          const idx = arr.lastIndexOf(beforeId);
          if (idx >= 0) arr.splice(idx, 1);
        }
        if (afterId && afterId !== "0") arr.push(afterId);
      } else if (ev.type === "SKILL_LEVEL_UP" && skillsByPid.has(pid)) {
        const slotMap = { 1: "Q", 2: "W", 3: "E", 4: "R" };
        const sk = slotMap[ev.skillSlot];
        if (sk) skillsByPid.get(pid)[sk] = Math.min(5, (skillsByPid.get(pid)[sk] || 0) + 1);
      } else if (ev.type === "BUILDING_KILL" && ev.buildingType === "TOWER_BUILDING" && ev.position) {
        const turretPool = isAramMap ? ARAM_BRIDGE_TURRETS : SUMMONERS_RIFT_TURRETS;
        let bestT = null;
        let bestD = Infinity;
        for (const td of turretPool) {
          const d = Math.hypot(td.x - ev.position.x, td.y - ev.position.y);
          if (d < bestD) {
            bestD = d;
            bestT = td;
          }
        }
        if (bestT && bestD < 1300 && destroyedTurrets[bestT.id] === undefined) {
          destroyedTurrets[bestT.id] = evSec;
        }
      } else if (
        ev.type === "BUILDING_KILL" &&
        ev.buildingType === "INHIBITOR_BUILDING" &&
        ev.position
      ) {
        const inhibPool = isAramMap ? ARAM_INHIBITORS : SUMMONERS_RIFT_INHIBITORS;
        let bestInh = null;
        let bestD = Infinity;
        for (const idf of inhibPool) {
          const d = Math.hypot(idf.x - ev.position.x, idf.y - ev.position.y);
          if (d < bestD) {
            bestD = d;
            bestInh = idf;
          }
        }
        if (bestInh && bestD < 1300) {
          const prev = destroyedTurrets[bestInh.id];
          if (prev === undefined) destroyedTurrets[bestInh.id] = evSec;
          else if (Array.isArray(prev)) prev.push(evSec);
          else destroyedTurrets[bestInh.id] = [prev, evSec];
        }
      } else if (ev.type === "CHAMPION_KILL" && ev.position) {
        const victim = participantsByPid.get(Number(ev.victimId));
        const killer = participantsByPid.get(Number(ev.killerId));
        const assists = (ev.assistingParticipantIds || [])
          .map((id) => participantsByPid.get(Number(id)))
          .filter(Boolean);
        const curLvlOf = (ent) =>
          Math.max(
            minStartLevel,
            ent?.keyframes.length ? ent.keyframes[ent.keyframes.length - 1].level : minStartLevel
          );

        if (victim) {
          const vLv = curLvlOf(victim);
          victim.keyframes.push({
            t: Math.max(0, evSec - 3),
            x: Math.round(ev.position.x),
            y: Math.round(ev.position.y),
            hpPct: 24,
            level: vLv,
            items: snapshotValidItems(victim.pid),
            skills: snapshotSkills(victim.pid),
          });
          victim.keyframes.push({
            t: evSec,
            x: Math.round(ev.position.x),
            y: Math.round(ev.position.y),
            hpPct: 0,
            level: vLv,
            items: snapshotValidItems(victim.pid),
            skills: snapshotSkills(victim.pid),
          });
          if (victim.id === focusPlayerId && firstFocusDeathSec === null && evSec >= 90) {
            firstFocusDeathSec = evSec;
          }
        }
        if (killer) {
          killer.keyframes.push({
            t: evSec,
            x: Math.round(ev.position.x),
            y: Math.round(ev.position.y),
            hpPct: 58,
            level: curLvlOf(killer),
            items: snapshotValidItems(killer.pid),
            skills: snapshotSkills(killer.pid),
          });
        }
        for (const aEnt of assists) {
          aEnt.keyframes.push({
            t: evSec,
            x: Math.round(ev.position.x + ((aEnt.pid % 3) - 1) * 180),
            y: Math.round(ev.position.y + (((aEnt.pid + 1) % 3) - 1) * 180),
            hpPct: 64,
            level: curLvlOf(aEnt),
            items: snapshotValidItems(aEnt.pid),
            skills: snapshotSkills(aEnt.pid),
          });
        }

        const label = `${Math.floor(evSec / 60)}:${String(evSec % 60).padStart(2, "0")} ${
          killer?.displayName || "击杀"
        } 击杀 ${victim?.displayName || ""}`;
        skirmishes.push({
          time: evSec,
          x: Math.round(ev.position.x),
          y: Math.round(ev.position.y),
          label,
          victimId: victim?.id || null,
          killerId: killer?.id || null,
          participantIds: [victim?.id, killer?.id, ...assists.map((a) => a.id)].filter(Boolean),
        });
        timelineMarkers.push({
          time: evSec,
          label,
          kind: victim?.id === focusPlayerId ? "death" : "danger",
        });
      } else if (ev.type === "ELITE_MONSTER_KILL" && ev.position) {
        if (ev.monsterType === "DRAGON" && ev.monsterSubType !== "ELDER_DRAGON") {
          dragonKills.push({ time: evSec, subType: String(ev.monsterSubType || "") });
        }
        const subCnMap = {
          FIRE_DRAGON: "炼狱亚龙",
          EARTH_DRAGON: "山脉亚龙",
          WATER_DRAGON: "海洋亚龙",
          AIR_DRAGON: "云端亚龙",
          HEXTECH_DRAGON: "海克斯亚龙",
          CHEMTECH_DRAGON: "炼金亚龙",
          ELDER_DRAGON: "远古巨龙",
        };
        const typeCnMap = {
          HORDE: "虚空巢虫",
          RIFTHERALD: "峡谷先锋",
          BARON_NASHOR: "纳什男爵",
          ATAKHAN: "厄塔汗",
        };
        const cnMonster =
          subCnMap[ev.monsterSubType] ||
          typeCnMap[ev.monsterType] ||
          ev.monsterType ||
          "史诗野怪";
        const label = `${Math.floor(evSec / 60)}:${String(evSec % 60).padStart(
          2,
          "0"
        )} 资源团 (${cnMonster} · ${ev.monsterType || "EPIC"})`;
        const killerEnt = participantsByPid.get(Number(ev.killerId));
        skirmishes.push({
          time: evSec,
          x: Math.round(ev.position.x),
          y: Math.round(ev.position.y),
          label,
          killerId: killerEnt?.id || null,
          killerTeam:
            killerEnt?.team || (ev.teamId === 100 ? "blue" : ev.teamId === 200 ? "red" : null),
          monsterType: ev.monsterType || "",
          monsterSubType: ev.monsterSubType || "",
          participantIds: [],
        });
        timelineMarkers.push({ time: evSec, label, kind: "camp" });
      } else if (ev.type === "WARD_PLACED") {
        const creatorPid = Number(ev.creatorId || ev.participantId || 0);
        if (creatorPid >= 1 && creatorPid <= 10 && participantsByPid.has(creatorPid)) {
          const curInv = invByPid.get(creatorPid) || [];
          const hasSupportItem = curInv.some((iid) => {
            const n = Number(iid);
            return n >= 3850 && n <= 3877;
          });
          rawWardOps.push({
            op: "placed",
            timeSec: evSec,
            timestampMs: Number(ev.timestamp || evSec * 1000),
            creatorPid,
            wardType: String(ev.wardType || "UNDEFINED"),
            hasSupportItem,
          });
        }
      } else if (ev.type === "WARD_KILL") {
        const killerPid = Number(ev.killerId || ev.participantId || 0);
        rawWardOps.push({
          op: "kill",
          timeSec: evSec,
          timestampMs: Number(ev.timestamp || evSec * 1000),
          killerPid,
          wardType: String(ev.wardType || "UNDEFINED"),
        });
      }
    }

    const pfs = fr.participantFrames || {};
    for (const [pidStr, pf] of Object.entries(pfs)) {
      const pidNum = Number(pidStr);
      const ent = participantsByPid.get(pidNum);
      if (!ent || !pf.position) continue;
      const cs = Number(pf.minionsKilled || 0) + Number(pf.jungleMinionsKilled || 0);
      const lvl = Math.max(minStartLevel, Number(pf.level || minStartLevel));
      const cStats = pf.championStats || {};
      const curGold = Number(pf.currentGold || 0);
      const totGold = Number(pf.totalGold || curGold);
      const spentGold = Math.max(0, totGold - curGold);
      const prevKf = ent.keyframes.length ? ent.keyframes[ent.keyframes.length - 1] : null;
      let realHpPct;
      if (cStats.healthMax > 0) {
        realHpPct = Math.max(1, Math.min(100, Math.round((cStats.health / cStats.healthMax) * 100)));
      } else if (tSec <= 25) {
        realHpPct = 100;
      } else if (prevKf && prevKf.hpPct > 0 && tSec - prevKf.t <= 14) {
        realHpPct = Math.min(94, Math.round(prevKf.hpPct + (tSec - prevKf.t) * 1.4));
      } else {
        realHpPct = 96;
      }

      if (curGold >= 2600) {
        const prevH = hoardStreakByPid.get(pidNum) || { count: 0, maxGold: 0, startSec: tSec };
        hoardStreakByPid.set(pidNum, {
          count: prevH.count + 1,
          maxGold: Math.max(prevH.maxGold, curGold),
          startSec: prevH.count === 0 ? tSec : prevH.startSec,
          endSec: tSec,
        });
      } else {
        const prevH = hoardStreakByPid.get(pidNum);
        if (prevH && prevH.count >= 2) {
          goldHoardingWindows.push({
            entityId: ent.id,
            displayName: ent.displayName,
            startSec: prevH.startSec,
            endSec: prevH.endSec,
            peakUnspentGold: prevH.maxGold,
          });
        }
        hoardStreakByPid.delete(pidNum);
      }

      ent.keyframes.push({
        t: tSec,
        x: Math.round(pf.position.x),
        y: Math.round(pf.position.y),
        hpPct: realHpPct,
        level: lvl,
        cs,
        currentGold: curGold,
        totalGold: totGold,
        spentGold,
        items: snapshotValidItems(pidNum),
        skills: snapshotSkills(pidNum),
      });

      if (ent.id === enemyJunglerId && tSec <= 600) {
        const prev = prevJgCs.get(ent.id) || 0;
        if (cs - prev >= 4) {
          campClears.push({
            time: tSec,
            cs,
            camp: `野区刷野点 (${cs} CS)`,
            x: Math.round(pf.position.x),
            y: Math.round(pf.position.y),
          });
        }
        prevJgCs.set(ent.id, cs);
      }
    }
  }

  for (const [pidNum, prevH] of hoardStreakByPid.entries()) {
    const ent = participantsByPid.get(pidNum);
    if (ent && prevH.count >= 2) {
      goldHoardingWindows.push({
        entityId: ent.id,
        displayName: ent.displayName,
        startSec: prevH.startSec,
        endSec: prevH.endSec,
        peakUnspentGold: prevH.maxGold,
      });
    }
  }

  const usedHexgates =
    roflMeta?.participants?.some((rp) => (rp.hexgatesUsed || 0) > 0) ||
    (fullGame.participants || []).some((p) => Number(p.stats?.hexgatesUsed || 0) > 0);
  const aramVariant =
    opts.preferredAramVariant ||
    (usedHexgates ? "howling_abyss" : durationSec % 2 === 1 ? "butchers_bridge" : "spirit_blossom");

  const inferItemsFromSpentBudget = (ent, spent) => {
    const finals = (ent.items || []).filter((id) => itemsDict[id]);
    if (spent <= 0) return [];
    const firstMeta = finals.length ? itemsDict[finals[0]] : null;
    const firstCost = firstMeta?.gold || 2900;
    if (spent < Math.min(2300, firstCost - 250)) {
      const mods = firstMeta?.mods || {};
      let starter;
      if (isAramMap) {
        starter = (mods.ap || 0) > (mods.ad || 0) ? "3112" : (mods.ad || 0) > 0 ? "3184" : "2051";
      } else if (ent.isJungler) {
        starter = "1101";
      } else if (
        ent.role === "UTILITY" ||
        finals.some((id) => Number(id) >= 3865 && Number(id) <= 3877)
      ) {
        starter = "3865";
      } else {
        starter = (mods.ap || 0) > (mods.ad || 0) ? "1056" : (mods.ad || 0) > 0 ? "1055" : "1054";
      }
      const out = [];
      if (itemsDict[starter]) out.push(starter);
      if (spent >= 1200 && itemsDict["1001"]) out.push("1001");
      return out;
    }
    const boots = finals.filter((id) => itemsDict[id]?.category === "boots");
    const cores = finals.filter((id) => itemsDict[id]?.category !== "boots");
    const ordered =
      cores.length >= 1 ? [cores[0], ...boots, ...cores.slice(1)] : [...boots, ...cores];
    const unlocked = [];
    let acc = 0;
    for (const id of ordered) {
      const g = itemsDict[id]?.gold || 0;
      if (acc + g <= spent + 380 || unlocked.length === 0) {
        unlocked.push(id);
        acc += g;
      }
    }
    return unlocked.slice(0, 6);
  };

  const isHexAramMode =
    Array.from(participantsByPid.values()).some((e) => (e.augments || []).length > 0) ||
    fullGame.gameMode === "KIWI";

  for (const ent of participantsByPid.values()) {
    ent.keyframes.sort((a, b) => a.t - b.t);

    if (isAramMap && ent.keyframes.length >= 2) {
      const kf0 = ent.keyframes[0];
      const kfNext = ent.keyframes.find((k) => k.t > 0);
      if (kf0 && kf0.t === 0) {
        kf0.hpPct = 100;
        kf0.level = Math.max(3, kf0.level || 3);
      }
      const gateOpenSec = isHexAramMode ? 24 : 13;
      const landSec = gateOpenSec + 3;
      const vanguardSec = landSec + 6;
      if (kf0 && kf0.t === 0 && kfNext && kfNext.t >= landSec + 6) {
        const slotSpread = ((ent.pid % 5) - 2) * 85;
        const isBlue = ent.team === "blue";
        const ftnX = isBlue ? 1020 + Math.round(slotSpread * 0.4) : 11780 + Math.round(slotSpread * 0.4);
        const ftnY = isBlue ? 1050 - Math.round(slotSpread * 0.4) : 11750 - Math.round(slotSpread * 0.4);
        const padX = isBlue ? 1480 + Math.round(slotSpread * 0.35) : 11320 + Math.round(slotSpread * 0.35);
        const padY = isBlue ? 1380 - Math.round(slotSpread * 0.35) : 11420 - Math.round(slotSpread * 0.35);
        const landX = isBlue ? 4760 + slotSpread : 8040 + slotSpread;
        const landY = isBlue ? 4760 - slotSpread : 7900 - slotSpread;
        const bushX = isBlue ? 5660 + slotSpread : 7140 + slotSpread;
        const bushY = isBlue ? 5820 - slotSpread : 6980 - slotSpread;

        ent.keyframes.push({ ...kf0, t: gateOpenSec - 2, x: ftnX, y: ftnY, hpPct: 100, level: 3 });
        ent.keyframes.push({ ...kf0, t: gateOpenSec, x: padX, y: padY, hpPct: 100, level: 3 });
        ent.keyframes.push({
          ...kf0,
          t: landSec,
          x: landX,
          y: landY,
          hpPct: 100,
          level: 3,
          dashOverWall: aramVariant !== "spirit_blossom",
        });
        if (kfNext.t >= vanguardSec + 6) {
          ent.keyframes.push({
            ...kf0,
            t: vanguardSec,
            x: Math.round(landX * 0.35 + bushX * 0.65),
            y: Math.round(landY * 0.35 + bushY * 0.65),
            hpPct: 100,
            level: 3,
          });
        }
        ent.keyframes.sort((a, b) => a.t - b.t);
      }
    }

    if (itemPurchaseEventCount === 0 && ent.items?.length > 0) {
      const spentSamples = ent.keyframes
        .filter((k) => typeof k.spentGold === "number" && k.spentGold > 0)
        .map((k) => ({ t: k.t, spent: k.spentGold }));
      const lookupSpentAfter = (sec) => {
        const hit = spentSamples.find((s) => s.t >= sec);
        return hit ? hit.spent : spentSamples[spentSamples.length - 1]?.spent || 1400;
      };
      const buyUnlockSec = isAramMap && isHexAramMode ? 22 : 1;
      let activeSpent = lookupSpentAfter(1);
      let activeItems = inferItemsFromSpentBudget(ent, activeSpent);

      for (const kf of ent.keyframes) {
        if (kf.t < buyUnlockSec) {
          kf.items = [];
          continue;
        }
        if (isAramMap) {
          if (kf.hpPct <= 0) {
            kf.items = [...activeItems];
            activeSpent = Math.max(activeSpent, lookupSpentAfter(kf.t + 1));
            activeItems = inferItemsFromSpentBudget(ent, activeSpent);
            kf.respawnItems = [...activeItems];
          } else {
            kf.items = [...activeItems];
          }
        } else {
          if (typeof kf.spentGold === "number" && kf.spentGold > activeSpent) {
            activeSpent = kf.spentGold;
            activeItems = inferItemsFromSpentBudget(ent, activeSpent);
          }
          kf.items = [...activeItems];
        }
      }
    }

    if (!isS2026 && ent.isJungler && ent.keyframes.length >= 2) {
      const kf60 = ent.keyframes.find((k) => k.t === 60);
      const kf120 = ent.keyframes.find((k) => k.t === 120);
      const hasMidEvent = ent.keyframes.some((k) => k.t > 60 && k.t < 118);
      if (kf60 && kf120 && !hasMidEvent && (kf60.cs || 0) === 0 && (kf120.cs || 0) >= 4) {
        const startCamp = SUMMONERS_RIFT_CAMPS.find(
          (c) => c.firstSpawnSec === 90 && Math.hypot(c.x - kf60.x, c.y - kf60.y) <= 820
        );
        if (startCamp) {
          ent.keyframes.push({
            ...kf60,
            t: 95,
            x: Math.round(kf60.x * 0.35 + startCamp.x * 0.65),
            y: Math.round(kf60.y * 0.35 + startCamp.y * 0.65),
          });
          ent.keyframes.sort((a, b) => a.t - b.t);
        }
      }
    }
    if (ent.keyframes.length === 0) {
      ent.keyframes.push({ t: 0, x: 7500, y: 7500, hpPct: 100, level: ent.level });
    }
  }

  const deathTime = firstFocusDeathSec ?? Math.min(durationSec, 600);
  const decisionTime = Math.max(0, deathTime - 20);
  timelineMarkers.unshift({
    time: decisionTime,
    label: `★ 死前 20 秒可挽回决策点`,
    kind: "decision",
  });

  const focusEnt = Array.from(participantsByPid.values()).find((e) => e.id === focusPlayerId);
  const focusKf =
    focusEnt?.keyframes.find((k) => k.t >= decisionTime) ||
    focusEnt?.keyframes[0] || { x: 7500, y: 7500 };

  const allEnts = Array.from(participantsByPid.values());
  let blueWardsPlaced = 0;
  let redWardsPlaced = 0;
  for (const p of fullGame.participants || []) {
    const wp = Number(p.stats?.wardsPlaced || 0);
    if (p.teamId === 100) blueWardsPlaced += wp;
    else redWardsPlaced += wp;
  }
  const wardStatsSummary = {
    bluePlaced: blueWardsPlaced,
    redPlaced: redWardsPlaced,
    totalPlaced: blueWardsPlaced + redWardsPlaced,
  };
  const hasAugs = allEnts.some((e) => (e.augments || []).length > 0);
  const gameMode = hasAugs
    ? "HEX_ARAM"
    : Number(fullGame.mapId) === 12 || fullGame.gameMode === "ARAM" || fullGame.gameMode === "KIWI"
    ? "ARAM"
    : "CLASSIC_SR";

  const wardEvents = [];
  if (gameMode === "CLASSIC_SR" && rawWardOps.length > 0) {
    const NON_WARD_TRAPS = new Set([
      "TEEMO_MUSHROOM",
      "SHACO_BOX",
      "JHIN_TRAP",
      "NIDALEE_TRAP",
      "CAITLYN_TRAP",
    ]);
    rawWardOps.sort((a, b) => a.timestampMs - b.timestampMs);

    const avgLevelAt = (sec) => {
      let sum = 0;
      let cnt = 0;
      for (const ent of allEnts) {
        const kf = interpolateKeyframes(ent.keyframes, sec);
        sum += Number(kf.level || 1);
        cnt += 1;
      }
      return cnt > 0 ? Math.max(1, Math.min(18, sum / cnt)) : 1;
    };

    const classifyPlacedWard = (op, creator) => {
      const wt = op.wardType;
      if (NON_WARD_TRAPS.has(wt)) return null;
      if (wt === "CONTROL_WARD" || wt === "VISION_WARD") {
        return {
          kind: "control_ward",
          wardLabel: "控制守卫(真眼)",
          capGroup: "control",
          maxDur: durationSec + 5,
        };
      }
      if (wt === "BLUE_TRINKET") {
        return {
          kind: "farsight_ward",
          wardLabel: "远见改造(蓝眼)",
          capGroup: "none",
          maxDur: durationSec + 5,
        };
      }
      if (wt === "SIGHT_WARD") {
        return { kind: "stealth_ward", wardLabel: "辅助假眼", capGroup: "stealth", maxDur: 150 };
      }
      if (wt === "YELLOW_TRINKET" || wt === "YELLOW_TRINKET_UPGRADE") {
        const avgLv = avgLevelAt(op.timeSec);
        const dur = Math.round(90 + (30 * (avgLv - 1)) / 17);
        return { kind: "stealth_ward", wardLabel: "黄饰品眼", capGroup: "stealth", maxDur: dur };
      }
      if (wt === "UNDEFINED") {
        if (op.hasSupportItem || creator.role === "UTILITY") {
          return {
            kind: "stealth_ward",
            wardLabel: "辅助装假眼",
            capGroup: "stealth",
            maxDur: 150,
          };
        }
        if (creator.champion === "FiddleSticks") {
          return {
            kind: "stealth_ward",
            wardLabel: "草间人视野",
            capGroup: "stealth",
            maxDur: 130,
          };
        }
      }
      return null;
    };

    let wardSeq = 1;
    for (const op of rawWardOps) {
      if (op.op === "placed") {
        const creator = participantsByPid.get(op.creatorPid);
        if (!creator) continue;
        const meta = classifyPlacedWard(op, creator);
        if (!meta) continue;

        if (meta.capGroup === "control" || meta.capGroup === "stealth") {
          const capLimit = meta.capGroup === "control" ? 1 : 3;
          const activeSameGroup = wardEvents.filter(
            (w) =>
              w.creatorPid === op.creatorPid &&
              w.capGroup === meta.capGroup &&
              w.spawnTime <= op.timeSec &&
              w.expireTime > op.timeSec
          );
          while (activeSameGroup.length >= capLimit) {
            const oldest = activeSameGroup.shift();
            oldest.expireTime = op.timeSec;
            oldest.endReason = "replaced";
          }
        }

        const reach = computeWardReachableCandidates(creator, op.timeSec, meta.kind);
        wardEvents.push({
          id: `lcu_ward_${wardSeq++}`,
          team: creator.team,
          creatorPid: op.creatorPid,
          creatorEntityId: creator.id,
          creatorName: creator.displayName,
          champion: creator.champion,
          kind: meta.kind,
          capGroup: meta.capGroup,
          wardType: op.wardType,
          wardLabel: meta.wardLabel,
          spawnTime: op.timeSec,
          expireTime: Math.min(durationSec, op.timeSec + meta.maxDur),
          endReason: op.timeSec + meta.maxDur >= durationSec ? "match_end" : "expired",
          killedByEntityId: null,
          confidence: reach.confidence,
          minKeyframeGapSec: reach.minKeyframeGapSec,
          interpPoint: reach.interpPoint,
          candidates: reach.candidates,
        });
      } else if (op.op === "kill") {
        const killer = participantsByPid.get(op.killerPid);
        const targetTeam = killer ? (killer.team === "blue" ? "red" : "blue") : null;
        const wantedKind =
          op.wardType === "CONTROL_WARD" || op.wardType === "VISION_WARD"
            ? "control_ward"
            : op.wardType === "BLUE_TRINKET"
            ? "farsight_ward"
            : op.wardType === "UNDEFINED"
            ? null
            : "stealth_ward";

        let pool = wardEvents.filter(
          (w) =>
            (!targetTeam || w.team === targetTeam) &&
            w.spawnTime <= op.timeSec &&
            w.expireTime > op.timeSec &&
            (!wantedKind || w.kind === wantedKind)
        );
        if (pool.length === 0 && wantedKind) {
          pool = wardEvents.filter(
            (w) =>
              (!targetTeam || w.team === targetTeam) &&
              w.spawnTime <= op.timeSec &&
              w.expireTime > op.timeSec
          );
        }
        if (pool.length > 0) {
          let chosen = pool[0];
          if (killer && pool.length > 1) {
            const kPt = interpolateKeyframes(killer.keyframes, op.timeSec);
            let bestDist = Infinity;
            for (const candWard of pool) {
              const refPt = candWard.candidates?.[0] || candWard.interpPoint || { x: 7500, y: 7500 };
              const d = Math.hypot(refPt.x - kPt.x, refPt.y - kPt.y);
              if (d < bestDist) {
                bestDist = d;
                chosen = candWard;
              }
            }
          }
          chosen.expireTime = op.timeSec;
          chosen.endReason = "killed";
          chosen.killedByEntityId = killer?.id || null;
        }
      }
    }

    const keyEnemyWards = wardEvents
      .filter(
        (w) =>
          w.team !== focusTeam &&
          (w.spawnTime <= 165 ||
            (w.spawnTime >= Math.max(0, decisionTime - 80) && w.spawnTime <= decisionTime + 5))
      )
      .slice(0, 4);
    for (const kw of keyEnemyWards) {
      const mm = Math.floor(kw.spawnTime / 60);
      const ss = String(kw.spawnTime % 60).padStart(2, "0");
      timelineMarkers.push({
        time: kw.spawnTime,
        label: `${mm}:${ss} 👁 ${kw.creatorName} 插下${kw.wardLabel} (无坐标·可点选落位)`,
        kind: "ward",
        wardEventId: kw.id,
      });
    }
  }

  for (const hw of goldHoardingWindows) {
    if (hw.entityId === focusPlayerId) {
      const mm = Math.floor(hw.endSec / 60);
      const ss = String(hw.endSec % 60).padStart(2, "0");
      timelineMarkers.push({
        time: hw.endSec,
        label: `${mm}:${ss} 💰 憋钱 ${hw.peakUnspentGold} 金未死换装高危点`,
        kind: "danger",
      });
    }
  }

  const mustKeep = timelineMarkers.filter(
    (m) => m.kind === "decision" || m.kind === "death" || m.kind === "camp" || m.kind === "ward"
  );
  const others = timelineMarkers.filter(
    (m) => m.kind !== "decision" && m.kind !== "death" && m.kind !== "camp" && m.kind !== "ward"
  );
  const remainSlots = Math.max(0, 24 - mustKeep.length);
  const sampledOthers = [];
  if (remainSlots > 0 && others.length > 0) {
    const stride = Math.max(1, others.length / remainSlots);
    for (let i = 0; i < remainSlots && Math.floor(i * stride) < others.length; i++) {
      sampledOthers.push(others[Math.floor(i * stride)]);
    }
  }
  const curatedMarkers = [...mustKeep.slice(0, 24), ...sampledOthers].sort((a, b) => a.time - b.time);

  const camMin = isAramMap ? 1400 : 1800;
  const camMax = isAramMap ? 11400 : 13200;

  let elementalRift = undefined;
  let srRiftVariant = isS2026 ? "base" : "mountain";
  if (gameMode === "CLASSIC_SR" && dragonKills.length >= 2) {
    const transformSec = dragonKills[1].time + 8;
    const thirdSub = dragonKills[2]?.subType || "";
    const riftMap = {
      FIRE_DRAGON: { type: "infernal", label: "炼狱峡谷" },
      EARTH_DRAGON: { type: "mountain", label: "山脉峡谷" },
      WATER_DRAGON: { type: "ocean", label: "海洋峡谷" },
      AIR_DRAGON: { type: "cloud", label: "云端峡谷" },
      HEXTECH_DRAGON: { type: "hextech", label: "海克斯峡谷" },
      CHEMTECH_DRAGON: { type: "chemtech", label: "炼金峡谷" },
    };
    const rMeta = riftMap[thirdSub] || { type: "base", label: "元素峡谷" };
    elementalRift = { ...rMeta, transformSec };
    srRiftVariant = rMeta.type === "mountain" ? "mountain" : "base";
  }

  return {
    id: `lcu_live_${gameId}`,
    schema: "loltutor.replay_clip.v1",
    gameMode,
    seasonRuleset: isS2026 ? "s2026" : undefined,
    elementalRift,
    hasRealTimeline: true,
    title: `${gameMode === "HEX_ARAM" ? "[海斗·真实时间线] " : "[真实时间线] "}#${gameId} · ${
      focusEnt?.displayName || "实战复盘"
    } ${focusEnt?.kills ?? 0}/${focusEnt?.deaths ?? 0}/${focusEnt?.assists ?? 0}`,
    subtitle: `由客户端官方 LCU 时间线导入 · 含逐分钟真实走位、每次击杀坐标、逐秒买装与推塔时间 · 全长 ${Math.floor(
      durationSec / 60
    )}分${durationSec % 60}秒${elementalRift ? ` · ${elementalRift.label}` : ""}${
      wardEvents.length > 0 ? ` · 含 ${wardEvents.length} 颗插眼存活账单` : ""
    }`,
    riftVariant: gameMode === "CLASSIC_SR" ? srRiftVariant : aramVariant,
    focusPlayerId,
    enemyJunglerId,
    focusTeam,
    startTime: 0,
    endTime: durationSec,
    decisionTime,
    deathTime,
    defaultCamera: {
      centerX: Math.max(camMin, Math.min(camMax, focusKf.x)),
      centerY: Math.max(camMin, Math.min(camMax, focusKf.y)),
      zoom: isAramMap ? 2.0 : 2.35,
    },
    campClears,
    skirmishes,
    destroyedTurrets,
    goldHoardingWindows,
    wardEvents,
    wardStatsSummary,
    timelineMarkers: curatedMarkers,
    entities: allEnts,
  };
}
