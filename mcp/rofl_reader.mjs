/**
 * Non-intrusive local .rofl / ROFL2 metadata reader.
 * Extracts match summary (patch version, duration, 10 players' champions, roles, KDA, keystone/items)
 * from the unencrypted JSON metadata block inside ~/Documents/League of Legends/Replays/*.rofl.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function findDefaultReplaysDirs() {
  const uname = os.userInfo().username;
  const candidates = [
    process.env.LOL_REPLAYS_DIR,
    path.join(os.homedir(), "Documents", "League of Legends", "Replays"),
    path.join("D:\\Documents", "League of Legends", "Replays"),
    path.join("E:\\Documents", "League of Legends", "Replays"),
    path.join("E:\\360MoveData\\Users", uname, "Documents", "League of Legends", "Replays"),
  ].filter(Boolean);

  return candidates.filter((d) => {
    try {
      return fs.existsSync(d) && fs.statSync(d).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * Scan binary .rofl / ROFL2 header & trailer for the `"gameLength"` JSON metadata block.
 */
export function parseRoflMetadata(filePath) {
  const stat = fs.statSync(filePath);
  const size = stat.size;
  const fd = fs.openSync(filePath, "r");
  try {
    const headBuf = Buffer.alloc(Math.min(65536, size));
    fs.readSync(fd, headBuf, 0, headBuf.length, 0);
    const magic = headBuf.subarray(0, 4).toString("ascii");

    // In legacy ROFL, JSON metadata sits near the start; in ROFL2 (Patch 14.11+), it sits near EOF!
    const tailLen = Math.min(524288, size);
    const tailBuf = Buffer.alloc(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, size - tailLen);

    let jsonObj = extractGameLengthJson(tailBuf) || extractGameLengthJson(headBuf);
    let statsPlayers = [];
    if (jsonObj && typeof jsonObj.statsJson === "string") {
      try {
        statsPlayers = JSON.parse(jsonObj.statsJson);
      } catch {}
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

    // Extract patch version string if present near header/tail
    const versionMatch =
      tailBuf.toString("latin1").match(/\b(\d{2}\.\d{1,2}\.\d{3}\.\d{3,5})\b/) ||
      headBuf.toString("latin1").match(/\b(\d{2}\.\d{1,2}\.\d{3}\.\d{3,5})\b/);

    return {
      fileName: path.basename(filePath),
      filePath,
      fileSizeBytes: size,
      modifiedAt: stat.mtime.toISOString(),
      magic,
      gameMode,
      gameVersion: jsonObj?.gameVersion || (versionMatch ? versionMatch[1] : "unknown"),
      gameLengthSec: jsonObj?.gameLength ? Math.round(Number(jsonObj.gameLength) / 1000) : null,
      participantCount: participants.length,
      participants,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function extractGameLengthJson(buf) {
  const needle = Buffer.from('"gameLength"');
  const idx = buf.indexOf(needle);
  if (idx === -1) return null;

  // Walk backward to opening '{'
  let start = idx;
  while (start > 0 && buf[start] !== 0x7b) start--;
  if (buf[start] !== 0x7b) return null;

  // Walk forward with brace depth + string quote awareness
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < buf.length; i++) {
    const ch = buf[i];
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
          return JSON.parse(buf.subarray(start, i + 1).toString("utf8"));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function listLocalRoflSummaries(limit = 8) {
  const dirs = findDefaultReplaysDirs();
  const files = [];
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir)) {
      if (name.toLowerCase().endsWith(".rofl")) {
        const fp = path.join(dir, name);
        files.push({ fp, mtimeMs: fs.statSync(fp).mtimeMs });
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files.slice(0, limit).map(({ fp }) => {
    try {
      return parseRoflMetadata(fp);
    } catch (err) {
      return { fileName: path.basename(fp), filePath: fp, error: err.message };
    }
  });
}
