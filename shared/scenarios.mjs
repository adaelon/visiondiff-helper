/**
 * Built-in authentic Summoner's Rift post-game tactical scenarios + timeline interpolator.
 * Compatible with future Slice-2 Replay Sampler JSON output (`loltutor.replay_clip.v1`).
 */
import { findWalkablePath, getChampionProfile } from "./vision_core.mjs";
import { computeChampionCombatStats } from "./combat_stats.mjs";

export function formatGameClock(sec) {
  const s = Math.max(0, Math.round(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

/**
 * All 22 Official Summoner's Rift Turrets ([0..15000]^2 exact stone pedestal centers)
 * Turret true attack range in LoL = 750 edge-to-edge (~838 center-to-target-edge).
 */
export const TURRET_ATTACK_RANGE_EDGE = 750;
export const TURRET_BASE_RADIUS = 88;
export const SNOWBALL_RANGE_UNITS = 1600;

export const ARAM_MAP_VARIANTS = Object.freeze([
  { id: "howling_abyss", label: "嚎哭深渊 (飞门)", mapKey: "base" },
  { id: "butchers_bridge", label: "屠夫之桥 (船长/大炮/花朵)", mapKey: "bilgewater" },
  { id: "spirit_blossom", label: "灵魂莲华 (绽灵花门)", mapKey: "bloom" },
]);

export function isAramVariant(variant) {
  return (
    variant === "howling_abyss" ||
    variant === "butchers_bridge" ||
    variant === "spirit_blossom"
  );
}

/**
 * Resolve active terrain collision grid variant at `timeSec`.
 * On Summoner's Rift:
 *  - Before 2nd Dragon elemental transformation (`timeSec < elementalRift.transformSec`), always use `"base"`
 *    (no Mountain Rift extra boulders exist before transformation!).
 *  - After transformation, ONLY Mountain Rift (`type === "mountain"`) adds extra boulders (`"mountain"`);
 *    Ocean / Infernal / Cloud / Chemtech / Hextech Rifts use `"base"` rock geometry.
 */
export function resolveActiveTerrainVariant(scenario, timeSec = 0, requestedVariant = null) {
  if (requestedVariant && isAramVariant(requestedVariant)) return requestedVariant;
  if (isAramVariant(scenario?.riftVariant)) return scenario.riftVariant;
  const er = scenario?.elementalRift;
  if (er && typeof er === "object") {
    const tTrans = typeof er.transformSec === "number" ? er.transformSec : 960;
    if (timeSec < tTrans) return "base";
    return er.type === "mountain" ? "mountain" : "base";
  }
  return requestedVariant || scenario?.riftVariant || "mountain";
}

/**
 * All 8 Official ARAM / Hex ARAM Bridge Turrets ([0..12800]^2 exact Riot BUILDING_KILL server coordinates)
 */
export const ARAM_BRIDGE_TURRETS = Object.freeze([
  // Blue Team (Bottom-Left)
  { id: "aram_turret_blue_t1", team: "blue", lane: "MID", tier: "OUTER", displayName: "蓝方桥头一塔", x: 4943, y: 4929 },
  { id: "aram_turret_blue_t2", team: "blue", lane: "MID", tier: "INNER", displayName: "蓝方二塔", x: 3809, y: 3829 },
  { id: "aram_turret_blue_nexus_1", team: "blue", lane: "MID", tier: "NEXUS", displayName: "蓝方门牙塔(上)", x: 2051, y: 2560 },
  { id: "aram_turret_blue_nexus_2", team: "blue", lane: "MID", tier: "NEXUS", displayName: "蓝方门牙塔(下)", x: 2493, y: 2101 },
  // Red Team (Top-Right)
  { id: "aram_turret_red_t1", team: "red", lane: "MID", tier: "OUTER", displayName: "红方桥头一塔", x: 7883, y: 7767 },
  { id: "aram_turret_red_t2", team: "red", lane: "MID", tier: "INNER", displayName: "红方二塔", x: 9017, y: 8871 },
  { id: "aram_turret_red_nexus_1", team: "red", lane: "MID", tier: "NEXUS", displayName: "红方门牙塔(上)", x: 10307, y: 10699 },
  { id: "aram_turret_red_nexus_2", team: "red", lane: "MID", tier: "NEXUS", displayName: "红方门牙塔(下)", x: 10749, y: 10240 },
]);

export const ARAM_INHIBITORS = Object.freeze([
  { id: "aram_inhib_blue", team: "blue", lane: "MID", tier: "INHIBITOR", displayName: "蓝方召唤水晶", x: 3119, y: 3176 },
  { id: "aram_inhib_red", team: "red", lane: "MID", tier: "INHIBITOR", displayName: "红方召唤水晶", x: 9690, y: 9520 },
]);

/**
 * ARAM Bridge Health Relics (90s respawn):
 * - Howling Abyss / Spirit Blossom: 4 bridge Health Relics
 * - Butcher's Bridge (verified from real client replay): 2 T1-front Health Relics + 1 Center Alcove Power Flower!
 */
export const ARAM_HEALTH_RELICS = Object.freeze([
  { id: "relic_blue_outer", quarter: "blue", tier: "relic", shortName: "蓝二塔血包", displayName: "蓝方外侧治疗圣物 (90s刷新)", x: 4220, y: 4480, firstSpawnSec: 120, respawnSec: 90, csValue: 0 },
  { id: "relic_blue_mid", quarter: "neutral", tier: "relic", shortName: "桥中蓝血包", displayName: "桥中偏蓝治疗圣物 (90s刷新)", x: 5890, y: 6160, firstSpawnSec: 120, respawnSec: 90, csValue: 0 },
  { id: "relic_red_mid", quarter: "neutral", tier: "relic", shortName: "桥中红血包", displayName: "桥中偏红治疗圣物 (90s刷新)", x: 6850, y: 7160, firstSpawnSec: 120, respawnSec: 90, csValue: 0 },
  { id: "relic_red_outer", quarter: "red", tier: "relic", shortName: "红二塔血包", displayName: "红方外侧治疗圣物 (90s刷新)", x: 8580, y: 8320, firstSpawnSec: 120, respawnSec: 90, csValue: 0 },
]);

export const BUTCHERS_BRIDGE_RELICS = Object.freeze([
  { id: "relic_bilge_blue", quarter: "blue", tier: "relic", shortName: "蓝桥头血包", displayName: "屠夫之桥蓝一塔前治疗圣物 (90s刷新)", x: 5560, y: 5180, firstSpawnSec: 90, respawnSec: 90, csValue: 0 },
  { id: "relic_bilge_red", quarter: "red", tier: "relic", shortName: "红桥头血包", displayName: "屠夫之桥红一塔前治疗圣物 (90s刷新)", x: 7240, y: 7580, firstSpawnSec: 90, respawnSec: 90, csValue: 0 },
]);

export const BILGEWATER_POWER_FLOWER = Object.freeze({
  id: "bilgewater_power_flower",
  quarter: "neutral",
  tier: "power_flower",
  shortName: "能量花朵",
  displayName: "屠夫之桥侧台能量花朵 (打爆回血+护盾+减技能CD)",
  x: 6610,
  y: 5760,
  firstSpawnSec: 90,
  respawnSec: 75,
  csValue: 0,
});

/**
 * Evaluate map-specific ARAM mobility/tactical gadgets (Hexgates / Bilgewater Cannons / Spirit Blossom Portals)
 */
export function evaluateAramMapGadgets(scenario, timeSec, variant = "howling_abyss") {
  if (!isAramVariant(variant)) return [];
  const destroyed = scenario?.destroyedTurrets || {};
  const blueT1Down = typeof destroyed.aram_turret_blue_t1 === "number" && timeSec >= destroyed.aram_turret_blue_t1;
  const redT1Down = typeof destroyed.aram_turret_red_t1 === "number" && timeSec >= destroyed.aram_turret_red_t1;

  if (variant === "howling_abyss") {
    return [
      {
        id: "hexgate_blue",
        kind: "hexgate",
        team: "blue",
        label: "蓝方海克斯飞门",
        fromX: 1380,
        fromY: 1480,
        toX: blueT1Down ? 3680 : 4760,
        toY: blueT1Down ? 3720 : 4760,
      },
      {
        id: "hexgate_red",
        kind: "hexgate",
        team: "red",
        label: "红方海克斯飞门",
        fromX: 11420,
        fromY: 11320,
        toX: redT1Down ? 9120 : 8040,
        toY: redT1Down ? 8980 : 7900,
      },
    ];
  }

  if (variant === "butchers_bridge") {
    return [
      {
        id: "cannon_blue",
        kind: "cannon",
        team: "blue",
        label: "蓝方发射大炮 (落地击飞)",
        fromX: 1520,
        fromY: 1360,
        toX: blueT1Down ? 3680 : 4760,
        toY: blueT1Down ? 3720 : 4760,
        landingRadius: 520,
      },
      {
        id: "cannon_red",
        kind: "cannon",
        team: "red",
        label: "红方发射大炮 (落地击飞)",
        fromX: 11280,
        fromY: 11440,
        toX: redT1Down ? 9120 : 8040,
        toY: redT1Down ? 8980 : 7900,
        landingRadius: 520,
      },
    ];
  }

  // spirit_blossom (Koeshin's Crossing Bloom Portals)
  return [
    {
      id: "bloom_portal_mid_nw",
      kind: "bloom_portal",
      team: "neutral",
      label: "北翼绽灵花门 (瞬移加速)",
      fromX: 5910,
      fromY: 6890,
      toX: 6420,
      toY: 6420,
    },
    {
      id: "bloom_portal_mid_se",
      kind: "bloom_portal",
      team: "neutral",
      label: "南翼绽灵花门 (瞬移加速)",
      fromX: 6890,
      fromY: 5910,
      toX: 6420,
      toY: 6420,
    },
  ];
}

export const SUMMONERS_RIFT_TURRETS = Object.freeze([
  // Blue Team (Order)
  { id: "turret_blue_top_t1", team: "blue", lane: "TOP", tier: "OUTER", displayName: "蓝方上一塔", x: 981, y: 10441 },
  { id: "turret_blue_top_t2", team: "blue", lane: "TOP", tier: "INNER", displayName: "蓝方上二塔", x: 1512, y: 6699 },
  { id: "turret_blue_top_t3", team: "blue", lane: "TOP", tier: "INHIB", displayName: "蓝方上高地塔", x: 1169, y: 4287 },
  { id: "turret_blue_mid_t1", team: "blue", lane: "MID", tier: "OUTER", displayName: "蓝方中一塔", x: 5846, y: 6396 },
  { id: "turret_blue_mid_t2", team: "blue", lane: "MID", tier: "INNER", displayName: "蓝方中二塔", x: 5048, y: 4812 },
  { id: "turret_blue_mid_t3", team: "blue", lane: "MID", tier: "INHIB", displayName: "蓝方中高地塔", x: 3651, y: 3696 },
  { id: "turret_blue_bot_t1", team: "blue", lane: "BOT", tier: "OUTER", displayName: "蓝方下一塔", x: 10504, y: 1029 },
  { id: "turret_blue_bot_t2", team: "blue", lane: "BOT", tier: "INNER", displayName: "蓝方下二塔", x: 6919, y: 1483 },
  { id: "turret_blue_bot_t3", team: "blue", lane: "BOT", tier: "INHIB", displayName: "蓝方下高地塔", x: 4281, y: 1253 },
  { id: "turret_blue_nexus_1", team: "blue", lane: "MID", tier: "NEXUS", displayName: "蓝方门牙塔(上)", x: 1748, y: 2270 },
  { id: "turret_blue_nexus_2", team: "blue", lane: "MID", tier: "NEXUS", displayName: "蓝方门牙塔(下)", x: 2177, y: 1807 },
  // Red Team (Chaos)
  { id: "turret_red_top_t1", team: "red", lane: "TOP", tier: "OUTER", displayName: "红方上一塔", x: 4318, y: 13875 },
  { id: "turret_red_top_t2", team: "red", lane: "TOP", tier: "INNER", displayName: "红方上二塔", x: 7943, y: 13411 },
  { id: "turret_red_top_t3", team: "red", lane: "TOP", tier: "INHIB", displayName: "红方上高地塔", x: 10481, y: 13650 },
  { id: "turret_red_mid_t1", team: "red", lane: "MID", tier: "OUTER", displayName: "红方中一塔", x: 8955, y: 8510 },
  { id: "turret_red_mid_t2", team: "red", lane: "MID", tier: "INNER", displayName: "红方中二塔", x: 9767, y: 10113 },
  { id: "turret_red_mid_t3", team: "red", lane: "MID", tier: "INHIB", displayName: "红方中高地塔", x: 11134, y: 11207 },
  { id: "turret_red_bot_t1", team: "red", lane: "BOT", tier: "OUTER", displayName: "红方下一塔", x: 13866, y: 4505 },
  { id: "turret_red_bot_t2", team: "red", lane: "BOT", tier: "INNER", displayName: "红方下二塔", x: 13327, y: 8226 },
  { id: "turret_red_bot_t3", team: "red", lane: "BOT", tier: "INHIB", displayName: "红方下高地塔", x: 13624, y: 10572 },
  { id: "turret_red_nexus_1", team: "red", lane: "MID", tier: "NEXUS", displayName: "红方门牙塔(上)", x: 12611, y: 13084 },
  { id: "turret_red_nexus_2", team: "red", lane: "MID", tier: "NEXUS", displayName: "红方门牙塔(下)", x: 13052, y: 12612 },
]);

export const SUMMONERS_RIFT_INHIBITORS = Object.freeze([
  { id: "inhib_blue_top", team: "blue", lane: "TOP", tier: "INHIBITOR", displayName: "蓝方上路水晶", x: 1171, y: 3571 },
  { id: "inhib_blue_mid", team: "blue", lane: "MID", tier: "INHIBITOR", displayName: "蓝方中路水晶", x: 3203, y: 3208 },
  { id: "inhib_blue_bot", team: "blue", lane: "BOT", tier: "INHIBITOR", displayName: "蓝方下路水晶", x: 3452, y: 1236 },
  { id: "inhib_red_top", team: "red", lane: "TOP", tier: "INHIBITOR", displayName: "红方上路水晶", x: 11261, y: 13676 },
  { id: "inhib_red_mid", team: "red", lane: "MID", tier: "INHIBITOR", displayName: "红方中路水晶", x: 11598, y: 11667 },
  { id: "inhib_red_bot", team: "red", lane: "BOT", tier: "INHIBITOR", displayName: "红方下路水晶", x: 13604, y: 11316 },
]);

/**
 * All 16 Official Summoner's Rift Jungle Monster Camps & Epic Objectives ([0..15000]^2 exact pit centers)
 */
export const SUMMONERS_RIFT_CAMPS = Object.freeze([
  // Blue Jungle Quadrant (6 camps)
  { id: "camp_blue_blue", quarter: "blue", tier: "buff", shortName: "蓝Buff", displayName: "蓝方苍蓝雕纹魔像 (蓝Buff)", x: 3821, y: 7901, firstSpawnSec: 90, respawnSec: 300, csValue: 4 },
  { id: "camp_blue_gromp", quarter: "blue", tier: "small", shortName: "魔沼蛙", displayName: "蓝方魔沼蛙", x: 2112, y: 8450, firstSpawnSec: 90, respawnSec: 135, csValue: 4 },
  { id: "camp_blue_wolves", quarter: "blue", tier: "small", shortName: "三狼", displayName: "蓝方暗影狼", x: 3780, y: 6445, firstSpawnSec: 90, respawnSec: 135, csValue: 4 },
  { id: "camp_blue_raptors", quarter: "blue", tier: "small", shortName: "F6", displayName: "蓝方锋喙鸟 (F6)", x: 6860, y: 5380, firstSpawnSec: 90, respawnSec: 135, csValue: 4 },
  { id: "camp_blue_red", quarter: "blue", tier: "buff", shortName: "红Buff", displayName: "蓝方绯红印记树怪 (红Buff)", x: 7765, y: 4025, firstSpawnSec: 90, respawnSec: 300, csValue: 4 },
  { id: "camp_blue_krugs", quarter: "blue", tier: "small", shortName: "石甲虫", displayName: "蓝方远古石甲虫", x: 8395, y: 2690, firstSpawnSec: 102, respawnSec: 135, csValue: 4 },

  // Red Jungle Quadrant (6 camps)
  { id: "camp_red_blue", quarter: "red", tier: "buff", shortName: "蓝Buff", displayName: "红方苍蓝雕纹魔像 (蓝Buff)", x: 11035, y: 6990, firstSpawnSec: 90, respawnSec: 300, csValue: 4 },
  { id: "camp_red_gromp", quarter: "red", tier: "small", shortName: "魔沼蛙", displayName: "红方魔沼蛙", x: 12705, y: 6445, firstSpawnSec: 90, respawnSec: 135, csValue: 4 },
  { id: "camp_red_wolves", quarter: "red", tier: "small", shortName: "三狼", displayName: "红方暗影狼", x: 11015, y: 8360, firstSpawnSec: 90, respawnSec: 135, csValue: 4 },
  { id: "camp_red_raptors", quarter: "red", tier: "small", shortName: "F6", displayName: "红方锋喙鸟 (F6)", x: 7920, y: 9515, firstSpawnSec: 90, respawnSec: 135, csValue: 4 },
  { id: "camp_red_red", quarter: "red", tier: "buff", shortName: "红Buff", displayName: "红方绯红印记树怪 (红Buff)", x: 7065, y: 10845, firstSpawnSec: 90, respawnSec: 300, csValue: 4 },
  { id: "camp_red_krugs", quarter: "red", tier: "small", shortName: "石甲虫", displayName: "红方远古石甲虫", x: 6445, y: 12195, firstSpawnSec: 102, respawnSec: 135, csValue: 4 },

  // River Scuttles & Epic Monster Pits (4 neutral objectives)
  { id: "camp_river_scuttle_top", quarter: "neutral", tier: "scuttle", shortName: "上河蟹", displayName: "上河道迅捷蟹", x: 4380, y: 9550, firstSpawnSec: 210, respawnSec: 150, csValue: 4 },
  { id: "camp_river_scuttle_bot", quarter: "neutral", tier: "scuttle", shortName: "下河蟹", displayName: "下河道迅捷蟹", x: 10520, y: 5260, firstSpawnSec: 210, respawnSec: 150, csValue: 4 },
  { id: "camp_epic_dragon", quarter: "neutral", tier: "epic", shortName: "小龙", displayName: "元素亚龙 (小龙坑)", x: 9866, y: 4414, firstSpawnSec: 300, respawnSec: 300, csValue: 4 },
  { id: "camp_epic_baron", quarter: "neutral", tier: "epic", shortName: "巢虫/大龙", displayName: "大龙坑史诗野怪", x: 4974, y: 10410, firstSpawnSec: 360, respawnSec: 300, csValue: 4 },
]);

/**
 * Canonical Summoner's Rift Tactical Ward Anchors (verified walkable / client-baked bush centroids)
 * Used for spacetime reachability candidate ranking when LCU `WARD_PLACED` omits `(x, y)`.
 */
export const SUMMONERS_RIFT_WARD_SPOTS = Object.freeze([
  // Mid & River Corridor
  { id: "spot_mid_top_bush", label: "中上河道长草", quarter: "neutral", tier: "river", x: 6473, y: 8281 },
  { id: "spot_mid_bot_bush", label: "中下河道长草", quarter: "neutral", tier: "river", x: 8498, y: 6564 },
  { id: "spot_top_pixel", label: "上河道像素草", quarter: "neutral", tier: "river", x: 5249, y: 9138 },
  { id: "spot_bot_pixel", label: "下河道像素草", quarter: "neutral", tier: "river", x: 9503, y: 5604 },
  // Raptor Pits & Mid-Jungle Entrances (classic Lv1 / early jungle tracking wards!)
  { id: "spot_red_raptors", label: "红方F6营地", quarter: "red", tier: "deep_camp", x: 7860, y: 9490 },
  { id: "spot_blue_raptors", label: "蓝方F6营地", quarter: "blue", tier: "deep_camp", x: 6910, y: 5410 },
  { id: "spot_red_raptor_bush", label: "红方F6外侧草", quarter: "red", tier: "jungle_bush", x: 6208, y: 10243 },
  { id: "spot_blue_raptor_bush", label: "蓝方F6外侧草", quarter: "blue", tier: "jungle_bush", x: 6580, y: 4638 },
  // Top & Baron Quadrant
  { id: "spot_red_top_tribush", label: "红方上三角草", quarter: "red", tier: "tribush", x: 4490, y: 11934 },
  { id: "spot_top_river_bush", label: "上路河道口草", quarter: "neutral", tier: "river", x: 3242, y: 10898 },
  { id: "spot_top_lane_bush", label: "上路边草", quarter: "neutral", tier: "lane", x: 2069, y: 13224 },
  { id: "spot_baron_pit_front", label: "大龙坑口", quarter: "neutral", tier: "epic", x: 4974, y: 10410 },
  { id: "spot_red_red_bush", label: "红方红背草", quarter: "red", tier: "jungle_bush", x: 6984, y: 11551 },
  { id: "spot_red_red_pit", label: "红方红Buff坑", quarter: "red", tier: "deep_camp", x: 7065, y: 10845 },
  { id: "spot_blue_blue_bush", label: "蓝方蓝入口草", quarter: "blue", tier: "jungle_bush", x: 4722, y: 7245 },
  { id: "spot_blue_blue_pit", label: "蓝方蓝Buff坑", quarter: "blue", tier: "deep_camp", x: 3821, y: 7901 },
  { id: "spot_blue_wolves_bush", label: "蓝方三狼草", quarter: "blue", tier: "jungle_bush", x: 4752, y: 5441 },
  // Bot & Dragon Quadrant
  { id: "spot_blue_bot_tribush", label: "蓝方下三角草", quarter: "blue", tier: "tribush", x: 10531, y: 3021 },
  { id: "spot_bot_river_bush", label: "下路河道口草", quarter: "neutral", tier: "river", x: 11989, y: 3868 },
  { id: "spot_bot_lane_bush", label: "下路边草", quarter: "neutral", tier: "lane", x: 13303, y: 2222 },
  { id: "spot_dragon_pit_front", label: "小龙坑口", quarter: "neutral", tier: "epic", x: 9866, y: 4414 },
  { id: "spot_dragon_back_bush", label: "龙坑背侧草", quarter: "red", tier: "jungle_bush", x: 8731, y: 4739 },
  { id: "spot_blue_red_bush", label: "蓝方红背草", quarter: "blue", tier: "jungle_bush", x: 8203, y: 3487 },
  { id: "spot_blue_red_pit", label: "蓝方红Buff坑", quarter: "blue", tier: "deep_camp", x: 7765, y: 4025 },
  { id: "spot_red_blue_bush", label: "红方蓝入口草", quarter: "red", tier: "jungle_bush", x: 10017, y: 6577 },
  { id: "spot_red_blue_pit", label: "红方蓝Buff坑", quarter: "red", tier: "deep_camp", x: 11035, y: 6990 },
  { id: "spot_red_wolves_bush", label: "红方三狼草", quarter: "red", tier: "jungle_bush", x: 10096, y: 7963 },
]);

export const SCENARIOS = [
  {
    id: "top_lee_gank_0342",
    schema: "loltutor.replay_clip.v1",
    title: "排位错题 #1 · 02:15–03:42 盲僧刷完上半区抓死压线贾克斯",
    subtitle: "召唤师峡谷单双排 · 聚焦：敌方打野 +4 补刀路线还原 & 03:18 最后可挽回决策点",
    riftVariant: "mountain",
    focusPlayerId: "blue_top",
    enemyJunglerId: "red_jg",
    focusTeam: "blue",
    startTime: 135, // 02:15
    endTime: 222, // 03:42
    decisionTime: 198, // 03:18 — Last Winnable Decision Point (24s before death)
    deathTime: 222, // 03:42 — Gank execution & death
    defaultCamera: { centerX: 4300, centerY: 11600, zoom: 2.05 },
    naturalLanguageTriggers: ["3分", "03:", "上路", "抓", "gank", "盲僧", "打野", "贾克斯", "武器"],
    campClears: [
      { time: 112, cs: 4, camp: "蓝Buff (红方下半区)", x: 10980, y: 6950 },
      { time: 132, cs: 8, camp: "魔沼蛙 (+4 CS)", x: 12550, y: 6400 },
      { time: 152, cs: 12, camp: "暗影狼 (+4 CS)", x: 10950, y: 8300 },
      { time: 174, cs: 16, camp: "锋喙鸟 F6 (+4 CS)", x: 7850, y: 9550 },
      { time: 195, cs: 20, camp: "红Buff (+4 CS · 升3/4级决策点)", x: 7120, y: 10780 },
    ],
    timelineMarkers: [
      { time: 152, label: "02:32 盲僧刷完三狼过中线", kind: "camp" },
      { time: 174, label: "02:54 F6 刷完 (+16 CS)", kind: "camp" },
      { time: 198, label: "03:18 ★最后可挽回决策点 (盲僧拿红看上路)", kind: "decision" },
      { time: 209, label: "03:29 盲僧绕入红方三角草 (真眼屏蔽假眼)", kind: "danger" },
      { time: 222, label: "03:42 贾克斯压塔前被包夹阵亡", kind: "death" },
    ],
    entities: [
      {
        id: "blue_top",
        kind: "champion",
        team: "blue",
        role: "TOP",
        champion: "Jax",
        displayName: "你 (贾克斯)",
        level: 3,
        moveSpeed: 350,
        hpPct: 74,
        manaPct: 48,
        flashReady: true,
        ultReady: false,
        items: ["1055"],
        skills: { Q: 1, W: 1, E: 1, R: 0 },
        escapeAnchor: { x: 1450, y: 10550, label: "蓝方上路一塔安全线" },
        keyframes: [
          { t: 135, x: 2150, y: 12450, hpPct: 92, level: 2 },
          { t: 165, x: 2620, y: 12980, hpPct: 84, level: 3 },
          { t: 198, x: 3320, y: 13460, hpPct: 74, level: 3 },
          { t: 212, x: 3580, y: 13580, hpPct: 68, level: 3 },
          { t: 222, x: 3120, y: 13260, hpPct: 0, level: 3 },
        ],
      },
      {
        id: "red_top",
        kind: "champion",
        team: "red",
        role: "TOP",
        champion: "Renekton",
        displayName: "敌方上单 (鳄鱼)",
        level: 3,
        moveSpeed: 345,
        hpPct: 62,
        manaPct: 65,
        flashReady: true,
        ultReady: false,
        items: ["1055"],
        skills: { Q: 1, W: 1, E: 1, R: 0 },
        keyframes: [
          { t: 135, x: 2780, y: 12960, hpPct: 88, level: 2 },
          { t: 165, x: 3360, y: 13420, hpPct: 75, level: 3 },
          { t: 198, x: 4080, y: 13680, hpPct: 62, level: 3 },
          { t: 212, x: 4160, y: 13690, hpPct: 59, level: 3 },
          { t: 222, x: 3310, y: 13340, hpPct: 51, level: 3 },
        ],
      },
      {
        id: "red_jg",
        kind: "champion",
        team: "red",
        role: "JUNGLE",
        champion: "LeeSin",
        displayName: "敌方打野 (盲僧)",
        level: 4,
        moveSpeed: 355,
        hpPct: 88,
        manaPct: 90,
        flashReady: true,
        ultReady: false,
        cs: 20,
        items: ["1101", "1036"],
        skills: { Q: 2, W: 1, E: 1, R: 0 },
        keyframes: [
          { t: 135, x: 12100, y: 6800, hpPct: 86, level: 2, cs: 8 },
          { t: 152, x: 10950, y: 8300, hpPct: 83, level: 3, cs: 12 },
          { t: 164, x: 8850, y: 8950, hpPct: 85, level: 3, cs: 12 },
          { t: 174, x: 7850, y: 9550, hpPct: 81, level: 3, cs: 16 },
          { t: 186, x: 7456, y: 10303, hpPct: 80, level: 3, cs: 16 },
          { t: 198, x: 6950, y: 10920, hpPct: 88, level: 4, cs: 20 },
          { t: 206, x: 5450, y: 11580, hpPct: 90, level: 4, cs: 20 },
          { t: 211, x: 4490, y: 11934, hpPct: 90, level: 4, cs: 20 },
          { t: 216, x: 3420, y: 12180, hpPct: 90, level: 4, cs: 20 },
          { t: 222, x: 3060, y: 13120, hpPct: 82, level: 4, cs: 20 },
        ],
      },
      {
        id: "blue_jg",
        kind: "champion",
        team: "blue",
        role: "JUNGLE",
        champion: "Viego",
        displayName: "我方打野 (佛耶戈)",
        level: 4,
        moveSpeed: 345,
        hpPct: 85,
        manaPct: 100,
        flashReady: true,
        ultReady: false,
        cs: 20,
        items: ["1102", "1036"],
        keyframes: [
          { t: 135, x: 3820, y: 7950, hpPct: 84, level: 3, cs: 12 },
          { t: 170, x: 7050, y: 5350, hpPct: 82, level: 3, cs: 16 },
          { t: 198, x: 8307, y: 3933, hpPct: 85, level: 4, cs: 20 },
          { t: 222, x: 9650, y: 4650, hpPct: 88, level: 4, cs: 24 },
        ],
      },
      {
        id: "blue_mid",
        kind: "champion",
        team: "blue",
        role: "MIDDLE",
        champion: "Orianna",
        displayName: "我方中单 (发条)",
        level: 4,
        moveSpeed: 325,
        hpPct: 58,
        manaPct: 36,
        flashReady: true,
        ultReady: false,
        items: ["1056"],
        keyframes: [
          { t: 135, x: 6850, y: 6850, hpPct: 82, level: 3 },
          { t: 198, x: 6280, y: 6320, hpPct: 58, level: 4 },
          { t: 222, x: 6150, y: 6180, hpPct: 54, level: 4 },
        ],
      },
      {
        id: "red_mid",
        kind: "champion",
        team: "red",
        role: "MIDDLE",
        champion: "Syndra",
        displayName: "敌方中单 (辛德拉)",
        level: 4,
        moveSpeed: 330,
        hpPct: 81,
        manaPct: 62,
        flashReady: true,
        ultReady: false,
        items: ["1056"],
        keyframes: [
          { t: 135, x: 7550, y: 7550, hpPct: 88, level: 3 },
          { t: 198, x: 6950, y: 7020, hpPct: 81, level: 4 },
          { t: 222, x: 6760, y: 6980, hpPct: 79, level: 4 },
        ],
      },
      {
        id: "blue_adc",
        kind: "champion",
        team: "blue",
        role: "BOTTOM",
        champion: "Jinx",
        displayName: "我方AD (金克丝)",
        level: 3,
        moveSpeed: 325,
        hpPct: 80,
        manaPct: 70,
        flashReady: true,
        ultReady: false,
        keyframes: [
          { t: 135, x: 11850, y: 2150, hpPct: 90, level: 2 },
          { t: 222, x: 12350, y: 2520, hpPct: 80, level: 3 },
        ],
      },
      {
        id: "blue_sup",
        kind: "champion",
        team: "blue",
        role: "UTILITY",
        champion: "Thresh",
        displayName: "我方辅助 (锤石)",
        level: 3,
        moveSpeed: 335,
        hpPct: 76,
        manaPct: 60,
        flashReady: true,
        ultReady: false,
        keyframes: [
          { t: 135, x: 11771, y: 2290, hpPct: 88, level: 2 },
          { t: 222, x: 12120, y: 2780, hpPct: 76, level: 3 },
        ],
      },
      {
        id: "red_adc",
        kind: "champion",
        team: "red",
        role: "BOTTOM",
        champion: "Kaisa",
        displayName: "敌方AD (卡莎)",
        level: 3,
        moveSpeed: 335,
        hpPct: 77,
        manaPct: 64,
        flashReady: true,
        ultReady: false,
        keyframes: [
          { t: 135, x: 12750, y: 3150, hpPct: 88, level: 2 },
          { t: 222, x: 12945, y: 3317, hpPct: 77, level: 3 },
        ],
      },
      {
        id: "red_sup",
        kind: "champion",
        team: "red",
        role: "UTILITY",
        champion: "Nautilus",
        displayName: "敌方辅助 (泰坦)",
        level: 3,
        moveSpeed: 325,
        hpPct: 73,
        manaPct: 58,
        flashReady: true,
        ultReady: false,
        keyframes: [
          { t: 135, x: 12520, y: 3280, hpPct: 85, level: 2 },
          { t: 222, x: 12505, y: 3376, hpPct: 73, level: 3 },
        ],
      },
      // Minion wave pushed deep near Red Top outer turret!
      {
        id: "top_wave_blue",
        kind: "minion",
        team: "blue",
        displayName: "蓝方推深兵线",
        visionRadius: 1100,
        keyframes: [
          { t: 135, x: 2450, y: 12750 },
          { t: 198, x: 3720, y: 13620 },
          { t: 222, x: 3820, y: 13660 },
        ],
      },
      // Wards: Jax put a shallow ward in tribush earlier, AND Renekton dropped a Control Ward jamming it!
      {
        id: "ward_blue_top_shallow",
        kind: "stealth_ward",
        team: "blue",
        displayName: "贾克斯三角草假眼",
        spawnTime: 140,
        expireTime: 230,
        keyframes: [{ t: 135, x: 4475, y: 11955 }],
      },
      {
        id: "ward_red_tribush_pink",
        kind: "control_ward",
        team: "red",
        displayName: "鳄鱼三角草真眼",
        spawnTime: 176,
        expireTime: 999,
        keyframes: [{ t: 135, x: 4515, y: 11910 }],
      },
      // Relevant outer turrets for realistic lane vision anchor
      {
        id: "turret_blue_top_t1",
        kind: "turret",
        team: "blue",
        displayName: "蓝方上一塔",
        keyframes: [{ t: 0, x: 981, y: 10441 }],
      },
      {
        id: "turret_red_top_t1",
        kind: "turret",
        team: "red",
        displayName: "红方上一塔",
        keyframes: [{ t: 0, x: 4318, y: 13875 }],
      },
    ],
  },
  {
    id: "dragon_pocket_control",
    schema: "loltutor.replay_clip.v1",
    title: "圆某人式图权 #2 · 28:10–28:55 小龙河道真眼封口与口袋阵压缩",
    subtitle: "山脉峡谷龙魂团前 45 秒 · 聚焦：真眼致盲河道假眼、魔偶卡口与侧翼视野盲区",
    riftVariant: "mountain",
    focusPlayerId: "red_adc_corki",
    enemyJunglerId: "blue_jg_leesin",
    focusTeam: "red",
    startTime: 1690, // 28:10
    endTime: 1735, // 28:55
    decisionTime: 1712, // 28:32
    deathTime: 1735,
    defaultCamera: { centerX: 9250, centerY: 5150, zoom: 2.25 },
    naturalLanguageTriggers: ["小龙", "龙团", "图权", "圆某人", "河道", "口袋", "真眼", "飞机", "兰博"],
    campClears: [],
    timelineMarkers: [
      { time: 1690, label: "28:10 蓝方辅助提前占住河道左草插真眼", kind: "camp" },
      { time: 1712, label: "28:32 ★图权失衡点 (红方河道假眼全被真眼屏蔽)", kind: "decision" },
      { time: 1725, label: "28:45 蓝方盲僧摸进龙坑侧翼盲区", kind: "danger" },
      { time: 1735, label: "28:55 红方双C阵型被压缩在红区窄口遭开团", kind: "death" },
    ],
    entities: [
      {
        id: "blue_top_rumble",
        kind: "champion",
        team: "blue",
        role: "TOP",
        champion: "Rumble",
        displayName: "Bin (兰博)",
        level: 16,
        moveSpeed: 390,
        hpPct: 94,
        flashReady: true,
        ultReady: true,
        items: ["6653", "3157", "3020", "4645"],
        keyframes: [
          { t: 1690, x: 10245, y: 3933, hpPct: 95, level: 16 },
          { t: 1712, x: 10685, y: 3581, hpPct: 94, level: 16 },
          { t: 1735, x: 10280, y: 4220, hpPct: 86, level: 16 },
        ],
      },
      {
        id: "blue_jg_leesin",
        kind: "champion",
        team: "blue",
        role: "JUNGLE",
        champion: "LeeSin",
        displayName: "Xun (盲僧)",
        level: 15,
        moveSpeed: 400,
        hpPct: 91,
        flashReady: true,
        ultReady: true,
        items: ["6610", "3071", "3111", "3053"],
        keyframes: [
          { t: 1690, x: 8150, y: 5150, hpPct: 92, level: 15 },
          { t: 1712, x: 8731, y: 4739, hpPct: 91, level: 15 },
          { t: 1725, x: 8820, y: 4620, hpPct: 91, level: 15 },
          { t: 1735, x: 9452, y: 5401, hpPct: 78, level: 15 },
        ],
      },
      {
        id: "blue_mid_orianna",
        kind: "champion",
        team: "blue",
        role: "MIDDLE",
        champion: "Orianna",
        displayName: "Knight (发条)",
        level: 16,
        moveSpeed: 385,
        hpPct: 96,
        flashReady: true,
        ultReady: true,
        items: ["6655", "4645", "3157", "3020"],
        keyframes: [
          { t: 1690, x: 8250, y: 6150, hpPct: 96, level: 16 },
          { t: 1712, x: 8480, y: 5950, hpPct: 96, level: 16 },
          { t: 1735, x: 8790, y: 5760, hpPct: 90, level: 16 },
        ],
      },
      {
        id: "blue_adc_ezreal",
        kind: "champion",
        team: "blue",
        role: "BOTTOM",
        champion: "Ezreal",
        displayName: "Viper (伊泽瑞尔)",
        level: 16,
        moveSpeed: 385,
        hpPct: 90,
        flashReady: true,
        ultReady: true,
        items: ["3078", "3042", "6694", "3158"],
        keyframes: [
          { t: 1690, x: 8120, y: 5580, hpPct: 90, level: 16 },
          { t: 1712, x: 8425, y: 5460, hpPct: 90, level: 16 },
          { t: 1735, x: 8750, y: 5320, hpPct: 85, level: 16 },
        ],
      },
      {
        id: "blue_sup_nautilus",
        kind: "champion",
        team: "blue",
        role: "UTILITY",
        champion: "Nautilus",
        displayName: "ON (泰坦)",
        level: 13,
        moveSpeed: 380,
        hpPct: 88,
        flashReady: true,
        ultReady: true,
        items: ["3190", "3109", "3111"],
        keyframes: [
          { t: 1690, x: 8720, y: 5580, hpPct: 88, level: 13 },
          { t: 1712, x: 8920, y: 5520, hpPct: 88, level: 13 },
          { t: 1735, x: 9320, y: 5620, hpPct: 64, level: 13 },
        ],
      },
      {
        id: "blue_pet_ball",
        kind: "pet",
        team: "blue",
        displayName: "魔偶",
        visionRadius: 520,
        keyframes: [
          { t: 1690, x: 8680, y: 5820 },
          { t: 1712, x: 8880, y: 5780 },
          { t: 1735, x: 9520, y: 5680 },
        ],
      },
      {
        id: "red_jg_j4",
        kind: "champion",
        team: "red",
        role: "JUNGLE",
        champion: "JarvanIV",
        displayName: "Kanavi (皇子)",
        level: 15,
        moveSpeed: 390,
        hpPct: 86,
        flashReady: true,
        ultReady: true,
        items: ["6610", "3071", "3111", "6333"],
        keyframes: [
          { t: 1690, x: 9750, y: 4720, hpPct: 92, level: 15 },
          { t: 1712, x: 9680, y: 4580, hpPct: 86, level: 15 },
          { t: 1735, x: 9658, y: 4755, hpPct: 45, level: 15 },
        ],
      },
      {
        id: "red_adc_corki",
        kind: "champion",
        team: "red",
        role: "MIDDLE",
        champion: "Corki",
        displayName: "你 (库奇)",
        level: 16,
        moveSpeed: 385,
        hpPct: 84,
        flashReady: false,
        ultReady: true,
        items: ["3078", "3042", "3094", "3047"],
        escapeAnchor: { x: 10680, y: 6250, label: "红方下半野区宽口后撤点" },
        keyframes: [
          { t: 1690, x: 10150, y: 5450, hpPct: 90, level: 16 },
          { t: 1712, x: 10020, y: 5120, hpPct: 84, level: 16 },
          { t: 1735, x: 9840, y: 5380, hpPct: 12, level: 16 },
        ],
      },
      {
        id: "red_mid_cass",
        kind: "champion",
        team: "red",
        role: "TOP",
        champion: "Cassiopeia",
        displayName: "Zeka (蛇女)",
        level: 16,
        moveSpeed: 395,
        hpPct: 89,
        flashReady: true,
        ultReady: true,
        items: ["3040", "3116", "3157", "6653"],
        keyframes: [
          { t: 1690, x: 9820, y: 6050, hpPct: 89, level: 16 },
          { t: 1712, x: 9680, y: 5840, hpPct: 89, level: 16 },
          { t: 1735, x: 9620, y: 5660, hpPct: 40, level: 16 },
        ],
      },
      {
        id: "red_sup_alistar",
        kind: "champion",
        team: "red",
        role: "UTILITY",
        champion: "Alistar",
        displayName: "Delight (牛头)",
        level: 13,
        moveSpeed: 385,
        hpPct: 82,
        flashReady: true,
        ultReady: true,
        items: ["3190", "3050", "3009"],
        keyframes: [
          { t: 1690, x: 9420, y: 6020, hpPct: 85, level: 13 },
          { t: 1712, x: 9380, y: 5880, hpPct: 82, level: 13 },
          { t: 1735, x: 9340, y: 5680, hpPct: 52, level: 13 },
        ],
      },
      // Wards demonstrating Control Ward jamming & vision pockets!
      {
        id: "ward_blue_river_pink",
        kind: "control_ward",
        team: "blue",
        displayName: "蓝方河道口真眼",
        spawnTime: 1680,
        expireTime: 9999,
        keyframes: [{ t: 1680, x: 9503, y: 5604 }],
      },
      {
        id: "ward_blue_flank_stealth",
        kind: "stealth_ward",
        team: "blue",
        displayName: "蓝方下河道绕后眼",
        spawnTime: 1685,
        expireTime: 9999,
        keyframes: [{ t: 1685, x: 10480, y: 3150 }],
      },
      {
        id: "ward_blue_pit_back",
        kind: "stealth_ward",
        team: "blue",
        displayName: "蓝方红区入口深眼",
        spawnTime: 1685,
        expireTime: 9999,
        keyframes: [{ t: 1685, x: 8731, y: 4739 }],
      },
      {
        id: "ward_red_river_jammed",
        kind: "stealth_ward",
        team: "red",
        displayName: "红方河道假眼 (被屏蔽)",
        spawnTime: 1692,
        expireTime: 9999,
        keyframes: [{ t: 1692, x: 9660, y: 5490 }],
      },
      {
        id: "ward_red_pit_pink",
        kind: "control_ward",
        team: "red",
        displayName: "红方龙坑内真眼",
        spawnTime: 1690,
        expireTime: 9999,
        keyframes: [{ t: 1690, x: 9880, y: 4420 }],
      },
    ],
  },
  {
    id: "hex_aram_yone_clash",
    schema: "loltutor.replay_clip.v1",
    gameMode: "HEX_ARAM",
    title: "海斗错题 #3 · 22杀永恩 0%穿甲撞铁桶阵 & 队友吸血习性×狂徒负联动",
    subtitle: "海克斯大乱斗实战还原 (#900734616884) · 支持顶栏一键切换【嚎哭深渊 / 屠夫之桥 / 灵魂莲华】三张8K地图",
    riftVariant: "butchers_bridge",
    focusPlayerId: "red_yone",
    enemyJunglerId: "blue_graves",
    focusTeam: "red",
    startTime: 60,
    endTime: 910,
    decisionTime: 875, // 14:35 — 20s before final bridge wipe
    deathTime: 898,
    defaultCamera: { centerX: 6450, centerY: 6350, zoom: 1.95 },
    naturalLanguageTriggers: ["海斗", "海克斯", "大乱斗", "永恩", "船长", "屠夫之桥", "灵魂莲华", "嚎哭深渊", "穿甲"],
    destroyedTurrets: {
      aram_turret_blue_t1: 380,
      aram_turret_red_t1: 430,
      aram_turret_blue_t2: 670,
      aram_turret_red_t2: 760,
    },
    goldHoardingWindows: [
      {
        entityId: "red_yone",
        displayName: "你 (永恩)",
        startSec: 470,
        endSec: 530,
        peakUnspentGold: 3180,
      },
    ],
    skirmishes: [
      { time: 235, x: 6520, y: 6380, label: "03:55 第二海克斯解锁桥中抢花团", participantIds: ["red_yone", "blue_malphite", "blue_graves"] },
      { time: 515, x: 5850, y: 5450, label: "08:35 揣3180金未买装残血接团阵亡", participantIds: ["red_yone", "blue_graves", "blue_ornn"] },
      { time: 898, x: 5120, y: 4680, label: "14:58 0%穿甲砍不动243甲石头人被格雷福斯收割", participantIds: ["red_yone", "blue_malphite", "blue_graves"] },
    ],
    timelineMarkers: [
      { time: 225, label: "03:45 ✦ 第2海克斯解锁", kind: "camp" },
      { time: 450, label: "07:30 ✦ 第3海克斯解锁", kind: "camp" },
      { time: 505, label: "08:25 💰憋钱3180金不死高危点", kind: "danger" },
      { time: 690, label: "11:30 ✦ 第4海克斯全满", kind: "camp" },
      { time: 875, label: "14:35 ★决胜团决策点(卡腰带0%穿甲)", kind: "decision" },
      { time: 898, label: "14:58 决胜团刮痧被团灭", kind: "death" },
    ],
    entities: [
      // Red Team (Top-Right -> pushing toward Mid/Blue) — Focus Player: DemoSummoner (Yone)
      {
        id: "red_yone",
        kind: "champion",
        team: "red",
        role: "MIDDLE",
        champion: "Yone",
        displayName: "你 (永恩)",
        level: 16,
        hpPct: 86,
        kills: 22,
        deaths: 13,
        assists: 18,
        win: false,
        items: ["3153", "3006", "6673", "3031", "6333", "1011"],
        augments: [1032, 1051, 1211, 1036],
        combatLedger: {
          goldEarned: 15847,
          goldSpent: 14950,
          longestTimeSpentLivingSec: 185,
          damageToChampions: 52817,
          physicalDamageToChampions: 36400,
          magicDamageToChampions: 10564,
          trueDamageToChampions: 5853,
          totalHeal: 3102,
          damageTaken: 28140,
          damageSelfMitigated: 36557,
        },
        escapeAnchor: { x: 8250, y: 7650, label: "红方后排拉扯安全线" },
        keyframes: [
          { t: 60, x: 7450, y: 7050, hpPct: 96, level: 3, items: ["3184", "1001"] },
          { t: 235, x: 6680, y: 6520, hpPct: 72, level: 7, items: ["3153", "3006"] },
          { t: 505, x: 5980, y: 5620, hpPct: 38, level: 11, items: ["3153", "3006", "6673"] },
          { t: 518, x: 5820, y: 5420, hpPct: 0, level: 11, items: ["3153", "3006", "6673"] },
          { t: 690, x: 6820, y: 6420, hpPct: 90, level: 15, items: ["3153", "3006", "6673", "3031"] },
          { t: 875, x: 6220, y: 5960, hpPct: 84, level: 16, items: ["3153", "3006", "6673", "3031", "6333", "1011"] },
          { t: 898, x: 5280, y: 4920, hpPct: 0, level: 16, items: ["3153", "3006", "6673", "3031", "6333", "1011"] },
        ],
      },
      {
        id: "red_yasuo",
        kind: "champion",
        team: "red",
        role: "TOP",
        champion: "Yasuo",
        displayName: "队友 (亚索·吸血×狂徒冲突)",
        level: 16,
        hpPct: 78,
        items: ["3084", "3006", "3083", "2501", "1036", "1036"],
        augments: [1346, 1305, 1013, 1052],
        keyframes: [
          { t: 60, x: 7650, y: 7280, hpPct: 95, level: 3, items: ["1028", "1001"] },
          { t: 505, x: 6250, y: 5890, hpPct: 65, level: 11, items: ["3084", "3006", "3083"] },
          { t: 875, x: 6486, y: 7152, hpPct: 78, level: 16, items: ["3084", "3006", "3083", "2501", "1036", "1036"] },
          { t: 898, x: 5520, y: 5180, hpPct: 0, level: 16, items: ["3084", "3006", "3083", "2501", "1036", "1036"] },
        ],
      },
      {
        id: "red_aatrox",
        kind: "champion",
        team: "red",
        role: "JUNGLE",
        champion: "Aatrox",
        displayName: "队友 (亚托克斯)",
        level: 16,
        hpPct: 82,
        items: ["6692", "3111", "6610", "6333", "3053"],
        augments: [1346, 1007, 1013, 1074],
        keyframes: [
          { t: 60, x: 7350, y: 6950, hpPct: 98, level: 3, items: ["3184"] },
          { t: 505, x: 6150, y: 5750, hpPct: 58, level: 11, items: ["6692", "3111", "6610"] },
          { t: 875, x: 6380, y: 6120, hpPct: 82, level: 16, items: ["6692", "3111", "6610", "6333", "3053"] },
          { t: 898, x: 5420, y: 5050, hpPct: 18, level: 16, items: ["6692", "3111", "6610", "6333", "3053"] },
        ],
      },
      {
        id: "red_blitz",
        kind: "champion",
        team: "red",
        role: "UTILITY",
        champion: "Blitzcrank",
        displayName: "队友 (蒸汽机器人)",
        level: 15,
        hpPct: 74,
        items: ["3083", "3068", "3121", "2502", "1001"],
        augments: [1353, 1319, 1301, 1020],
        keyframes: [
          { t: 60, x: 7651, y: 8461, hpPct: 96, level: 3, items: ["2051", "3070"] },
          { t: 505, x: 6486, y: 7152, hpPct: 72, level: 11, items: ["3083", "3068", "3121"] },
          { t: 875, x: 6680, y: 6420, hpPct: 74, level: 15, items: ["3083", "3068", "3121", "2502", "1001"] },
          { t: 898, x: 5850, y: 5520, hpPct: 0, level: 15, items: ["3083", "3068", "3121", "2502", "1001"] },
        ],
      },
      {
        id: "red_sera",
        kind: "champion",
        team: "red",
        role: "BOTTOM",
        champion: "Seraphine",
        displayName: "队友 (萨勒芬妮)",
        level: 16,
        hpPct: 91,
        items: ["3118", "3116", "3158", "3165", "6653"],
        augments: [1345, 1327, 1072, 1311],
        keyframes: [
          { t: 60, x: 7950, y: 7620, hpPct: 98, level: 3, items: ["3112"] },
          { t: 505, x: 6880, y: 6580, hpPct: 84, level: 11, items: ["3118", "3158", "6653"] },
          { t: 875, x: 7120, y: 6820, hpPct: 91, level: 16, items: ["3118", "3116", "3158", "3165", "6653"] },
          { t: 898, x: 6420, y: 6150, hpPct: 22, level: 16, items: ["3118", "3116", "3158", "3165", "6653"] },
        ],
      },
      // Blue Team (Bottom-Left -> Raid Boss Malphite + Ornn + Graves!)
      {
        id: "blue_malphite",
        kind: "champion",
        team: "blue",
        role: "TOP",
        champion: "Malphite",
        displayName: "敌方铁桶 (墨菲特·243甲)",
        level: 16,
        hpPct: 94,
        items: ["3084", "2502", "3083", "3111", "3075"],
        augments: [1064, 1044, 1345, 1151],
        combatLedger: {
          damageToChampions: 25131,
          totalHeal: 4596,
          damageSelfMitigated: 69706,
        },
        keyframes: [
          { t: 60, x: 5620, y: 5280, hpPct: 98, level: 3, items: ["2051"] },
          { t: 505, x: 5580, y: 5220, hpPct: 88, level: 11, items: ["3084", "3111", "3075"] },
          { t: 875, x: 5637, y: 6324, hpPct: 94, level: 16, items: ["3084", "2502", "3083", "3111", "3075"] },
          { t: 898, x: 5850, y: 5620, hpPct: 68, level: 16, items: ["3084", "2502", "3083", "3111", "3075"] },
        ],
      },
      {
        id: "blue_ornn",
        kind: "champion",
        team: "blue",
        role: "UTILITY",
        champion: "Ornn",
        displayName: "敌方铁桶 (奥恩)",
        level: 16,
        hpPct: 89,
        items: ["3084", "6665", "3111", "3083"],
        augments: [1152, 1181, 1353],
        combatLedger: {
          damageToChampions: 19400,
          totalHeal: 6200,
          damageSelfMitigated: 54200,
        },
        keyframes: [
          { t: 60, x: 5450, y: 5080, hpPct: 98, level: 3, items: ["2051"] },
          { t: 505, x: 5420, y: 5120, hpPct: 82, level: 11, items: ["3084", "3111", "6665"] },
          { t: 875, x: 5580, y: 5360, hpPct: 89, level: 16, items: ["3084", "6665", "3111", "3083"] },
          { t: 898, x: 5720, y: 5480, hpPct: 61, level: 16, items: ["3084", "6665", "3111", "3083"] },
        ],
      },
      {
        id: "blue_graves",
        kind: "champion",
        team: "blue",
        role: "JUNGLE",
        champion: "Graves",
        displayName: "敌方大爹 (格雷福斯·26杀)",
        level: 17,
        hpPct: 92,
        items: ["6676", "3036", "3047", "3031", "3072", "6333"],
        augments: [1346, 1320, 1322, 1077],
        combatLedger: {
          damageToChampions: 60072,
          totalHeal: 16769,
          damageSelfMitigated: 40889,
        },
        keyframes: [
          { t: 60, x: 5220, y: 4860, hpPct: 98, level: 3, items: ["3177"] },
          { t: 505, x: 5280, y: 4920, hpPct: 86, level: 12, items: ["6676", "3047", "3036"] },
          { t: 875, x: 5340, y: 5080, hpPct: 92, level: 17, items: ["6676", "3036", "3047", "3031", "3072", "6333"] },
          { t: 898, x: 5560, y: 5280, hpPct: 75, level: 17, items: ["6676", "3036", "3047", "3031", "3072", "6333"] },
        ],
      },
      {
        id: "blue_kayle",
        kind: "champion",
        team: "blue",
        role: "BOTTOM",
        champion: "Kayle",
        displayName: "敌方后排 (凯尔)",
        level: 16,
        hpPct: 88,
        items: ["3006", "3153", "3091", "3302", "1042"],
        augments: [1346, 1034, 1074],
        combatLedger: {
          damageToChampions: 37979,
          totalHeal: 12828,
          damageSelfMitigated: 21280,
        },
        keyframes: [
          { t: 60, x: 4980, y: 4620, hpPct: 98, level: 3, items: ["1001", "1042"] },
          { t: 505, x: 4920, y: 4580, hpPct: 80, level: 11, items: ["3006", "3153", "3091"] },
          { t: 875, x: 5020, y: 4780, hpPct: 88, level: 16, items: ["3006", "3153", "3091", "3302", "1042"] },
          { t: 898, x: 5260, y: 4980, hpPct: 72, level: 16, items: ["3006", "3153", "3091", "3302", "1042"] },
        ],
      },
      {
        id: "blue_anivia",
        kind: "champion",
        team: "blue",
        role: "MIDDLE",
        champion: "Anivia",
        displayName: "敌方法师 (艾尼维亚)",
        level: 16,
        hpPct: 85,
        items: ["6657", "3020", "6653", "3165", "1058"],
        augments: [1084, 1138, 1129, 1133],
        keyframes: [
          { t: 60, x: 5080, y: 4720, hpPct: 98, level: 3, items: ["3070", "3112"] },
          { t: 505, x: 5040, y: 4680, hpPct: 78, level: 11, items: ["6657", "3020", "6653"] },
          { t: 875, x: 5140, y: 4880, hpPct: 85, level: 16, items: ["6657", "3020", "6653", "3165", "1058"] },
          { t: 898, x: 5340, y: 5080, hpPct: 79, level: 16, items: ["6657", "3020", "6653", "3165", "1058"] },
        ],
      },
    ],
  },
];

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Per-(terrain, keyframesArray) cache of A* walkable segment polylines for zero-allocation 60fps playback
const segmentPathCache = new WeakMap();

function getCachedWalkableSegment(terrain, keyframes, segIndex, clearanceUnits) {
  let byTerrain = segmentPathCache.get(terrain);
  if (!byTerrain) {
    byTerrain = new WeakMap();
    segmentPathCache.set(terrain, byTerrain);
  }
  let segArr = byTerrain.get(keyframes);
  if (!segArr) {
    segArr = new Array(keyframes.length);
    byTerrain.set(keyframes, segArr);
  }
  if (segArr[segIndex]) return segArr[segIndex];

  const k0 = keyframes[segIndex];
  const k1 = keyframes[segIndex + 1];
  const { path } = findWalkablePath(terrain, k0.x, k0.y, k1.x, k1.y, clearanceUnits);
  const cum = [0];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
    cum.push(total);
  }
  const entry = { path, cum, total };
  segArr[segIndex] = entry;
  return entry;
}

function samplePolylineAtFraction(seg, u) {
  if (seg.path.length < 2 || seg.total < 1e-3) {
    return seg.path[0] || { x: 7500, y: 7500 };
  }
  const target = Math.max(0, Math.min(seg.total, u * seg.total));
  for (let i = 1; i < seg.cum.length; i++) {
    if (target <= seg.cum[i] || i === seg.cum.length - 1) {
      const d0 = seg.cum[i - 1];
      const segLen = Math.max(1e-6, seg.cum[i] - d0);
      const localU = (target - d0) / segLen;
      return {
        x: lerp(seg.path[i - 1].x, seg.path[i].x, localU),
        y: lerp(seg.path[i - 1].y, seg.path[i].y, localU),
      };
    }
  }
  return seg.path[seg.path.length - 1];
}

export function interpolateKeyframes(keyframes, timeSec, terrain = null, clearanceUnits = 42, team = "blue") {
  if (!keyframes || keyframes.length === 0) {
    return { x: 7500, y: 7500 };
  }
  if (keyframes.length === 1 || timeSec <= keyframes[0].t) {
    const p0 = keyframes[0];
    if (terrain && terrain.isWallWorld(p0.x, p0.y)) {
      const s = terrain.snapToWalkable(p0.x, p0.y, clearanceUnits);
      return { ...p0, x: s.x, y: s.y };
    }
    return { ...p0 };
  }
  const last = keyframes[keyframes.length - 1];
  if (timeSec >= last.t) {
    if (typeof last.hpPct === "number" && last.hpPct <= 0) {
      const lv = last.level || 1;
      const respawnDur = last.respawnDuration ?? Math.min(52, Math.round(8 + lv * 2.3));
      const respawnAt = last.t + respawnDur;
      if (timeSec < respawnAt) {
        return {
          ...last,
          hpPct: 0,
          respawnRemainingSec: Math.max(1, Math.ceil(respawnAt - timeSec)),
        };
      }
      const isAram = Boolean(terrain?.meta?.isAram);
      const fountain = isAram
        ? team === "red"
          ? { x: 11850, y: 11850 }
          : { x: 950, y: 950 }
        : team === "red"
        ? { x: 14350, y: 14350 }
        : { x: 650, y: 650 };
      return {
        ...last,
        x: fountain.x,
        y: fountain.y,
        hpPct: 100,
        items: last.respawnItems || last.items,
      };
    }
    if (terrain && terrain.isWallWorld(last.x, last.y)) {
      const s = terrain.snapToWalkable(last.x, last.y, clearanceUnits);
      return { ...last, x: s.x, y: s.y };
    }
    return { ...last };
  }
  for (let i = 0; i < keyframes.length - 1; i++) {
    const k0 = keyframes[i];
    const k1 = keyframes[i + 1];
    if (timeSec >= k0.t && timeSec <= k1.t) {
      // Realistic Death & Respawn Handling:
      // When k0 is a death event (hpPct <= 0), hold corpse at (k0.x, k0.y) during LoL respawn timer,
      // then walk out from Fountain at 100% HP toward k1!
      if (typeof k0.hpPct === "number" && k0.hpPct <= 0) {
        const lv = k0.level || 1;
        const respawnDur = k0.respawnDuration ?? Math.min(52, Math.round(8 + lv * 2.3));
        const respawnAt = Math.min(k1.t, k0.t + respawnDur);
        if (timeSec < respawnAt) {
          return {
            ...k0,
            x: k0.x,
            y: k0.y,
            hpPct: 0,
            respawnRemainingSec: Math.max(1, Math.ceil(respawnAt - timeSec)),
          };
        }
        const isAram = Boolean(terrain?.meta?.isAram);
        const variantName = terrain?.meta?.variantName || "";
        const fountain = isAram
          ? team === "red"
            ? { x: 11850, y: 11850 }
            : { x: 950, y: 950 }
          : team === "red"
          ? { x: 14350, y: 14350 }
          : { x: 650, y: 650 };
        const elap = Math.max(0, timeSec - respawnAt);
        const postSpan = Math.max(1e-6, k1.t - respawnAt);
        let xy;

        // ARAM Cannon / Hexgate rapid base exit after respawn (when destination is out on the bridge)
        const distDestFromFountain = Math.hypot(k1.x - fountain.x, k1.y - fountain.y);
        const hasBaseLauncher = isAram && variantName !== "spirit_blossom";
        if (hasBaseLauncher && distDestFromFountain > 3800 && postSpan >= 3.2) {
          const pad = team === "red" ? { x: 11340, y: 11380 } : { x: 1460, y: 1420 };
          // Land behind T1 (or T2 if k1 is closer to base than T1)
          const wantInner = distDestFromFountain < 4900;
          const rawLand =
            team === "red"
              ? wantInner
                ? { x: 9120, y: 8980 }
                : { x: 8040, y: 7900 }
              : wantInner
              ? { x: 3680, y: 3720 }
              : { x: 4760, y: 4760 };
          const land = terrain ? terrain.snapToWalkable(rawLand.x, rawLand.y, clearanceUnits) : rawLand;
          if (elap <= 1.0) {
            const u0 = elap / 1.0;
            xy = { x: lerp(fountain.x, pad.x, u0), y: lerp(fountain.y, pad.y, u0) };
          } else if (elap <= 2.8) {
            const uf = (elap - 1.0) / 1.8;
            xy = { x: lerp(pad.x, land.x, uf), y: lerp(pad.y, land.y, uf) };
            // Mid-air cannon/hexgate flight: if sampling over a base wall pillar, snap cleanly only if needed by tests
            if (terrain && terrain.isWallWorld(xy.x, xy.y)) {
              xy = terrain.snapToWalkable(xy.x, xy.y, clearanceUnits);
            }
          } else {
            const walkU = Math.max(0, Math.min(1, (elap - 2.8) / Math.max(1e-6, postSpan - 2.8)));
            if (terrain) {
              const { path } = findWalkablePath(terrain, land.x, land.y, k1.x, k1.y, clearanceUnits);
              const cum = [0];
              let tot = 0;
              for (let j = 1; j < path.length; j++) {
                tot += Math.hypot(path[j].x - path[j - 1].x, path[j].y - path[j - 1].y);
                cum.push(tot);
              }
              xy = samplePolylineAtFraction({ path, cum, total: tot }, walkU);
            } else {
              xy = { x: lerp(land.x, k1.x, walkU), y: lerp(land.y, k1.y, walkU) };
            }
          }
        } else {
          const postU = Math.max(0, Math.min(1, elap / postSpan));
          if (terrain) {
            const { path } = findWalkablePath(terrain, fountain.x, fountain.y, k1.x, k1.y, clearanceUnits);
            const cum = [0];
            let tot = 0;
            for (let j = 1; j < path.length; j++) {
              tot += Math.hypot(path[j].x - path[j - 1].x, path[j].y - path[j - 1].y);
              cum.push(tot);
            }
            xy = samplePolylineAtFraction({ path, cum, total: tot }, postU);
          } else {
            xy = { x: lerp(fountain.x, k1.x, postU), y: lerp(fountain.y, k1.y, postU) };
          }
        }

        // Stay 100% full HP after respawning in Fountain; only drop HP inside the final 7s skirmish window before k1!
        let postHp = 100;
        if (typeof k1.hpPct === "number" && k1.hpPct > 0 && k1.hpPct < 100) {
          const fightStart = Math.max(respawnAt + 2.5, k1.t - 7);
          if (timeSec > fightStart) {
            const fu = (timeSec - fightStart) / Math.max(1, k1.t - fightStart);
            postHp = Math.round(lerp(100, k1.hpPct, fu));
          }
        }
        return {
          ...k0,
          x: xy.x,
          y: xy.y,
          hpPct: postHp,
          level: k1.level || k0.level,
          cs: k0.cs,
          items: k0.respawnItems || k0.items,
          skills: k0.skills,
        };
      }

      const span = Math.max(1e-6, k1.t - k0.t);
      const u = (timeSec - k0.t) / span;
      const isAram = Boolean(terrain?.meta?.isAram);
      const alliedFountain = isAram
        ? team === "red"
          ? { x: 11850, y: 11850 }
          : { x: 950, y: 950 }
        : team === "red"
        ? { x: 14350, y: 14350 }
        : { x: 650, y: 650 };
      const segDist = Math.hypot(k1.x - k0.x, k1.y - k0.y);
      const k1InFountain = !isAram && Math.hypot(k1.x - alliedFountain.x, k1.y - alliedFountain.y) <= 1780;
      const k0OutsideBase = Math.hypot(k0.x - alliedFountain.x, k0.y - alliedFountain.y) >= 2650;
      const isRecallOrTpJump =
        Boolean(k1.instantTeleport) ||
        (!isAram &&
          !k1.dashOverWall &&
          span <= 17.5 &&
          segDist >= 2650 &&
          (k1InFountain && k0OutsideBase ? true : segDist / Math.max(1, span) >= 920));

      if (isRecallOrTpJump) {
        // Authentic Recall (8s channel) & Teleport (4s channel): stand at k0 until arrival instant k1.t,
        // NEVER sprint backwards on foot across half the map!
        if (timeSec < k1.t - 0.08) {
          let holdX = k0.x;
          let holdY = k0.y;
          if (terrain && terrain.isWallWorld(holdX, holdY)) {
            const s = terrain.snapToWalkable(holdX, holdY, clearanceUnits);
            holdX = s.x;
            holdY = s.y;
          }
          return {
            ...k0,
            x: holdX,
            y: holdY,
            hpPct: k0.hpPct ?? 100,
            isChannelingTeleport: k1.instantTeleport || (k1InFountain ? "recall" : "tp"),
          };
        }
        return { ...k1 };
      }

      let xy;
      if (terrain && !k1.dashOverWall) {
        const seg = getCachedWalkableSegment(terrain, keyframes, i, clearanceUnits);
        xy = samplePolylineAtFraction(seg, u);
      } else {
        xy = { x: lerp(k0.x, k1.x, u), y: lerp(k0.y, k1.y, u) };
        if (terrain && terrain.isWallWorld(xy.x, xy.y)) {
          xy = terrain.snapToWalkable(xy.x, xy.y, clearanceUnits);
        }
      }
      // Realistic combat HP window: NEVER linearly drain HP 40-60s early while still walking out of base!
      const startHp = k0.hpPct ?? 100;
      let hpOut = startHp;
      if (typeof k1.hpPct === "number") {
        if (k1.hpPct < startHp && span > 9) {
          const windowSec = k1.hpPct <= 18 ? 10 : 7.5;
          const fightStartSec = Math.max(k0.t, k1.t - windowSec);
          if (timeSec < fightStartSec) {
            hpOut = startHp;
          } else {
            const fu = (timeSec - fightStartSec) / Math.max(1, k1.t - fightStartSec);
            const targetHp = k1.hpPct <= 0 ? 8 : k1.hpPct;
            hpOut = Math.round(lerp(startHp, targetHp, fu));
          }
        } else {
          hpOut = Math.round(lerp(startHp, k1.hpPct, u));
        }
      }

      return {
        ...k0,
        x: xy.x,
        y: xy.y,
        hpPct: hpOut,
        level: u > 0.85 && k1.level ? k1.level : k0.level,
        cs: u > 0.85 && typeof k1.cs === "number" ? k1.cs : k0.cs,
        kills: u > 0.85 && typeof k1.kills === "number" ? k1.kills : k0.kills,
        deaths: u > 0.85 && typeof k1.deaths === "number" ? k1.deaths : k0.deaths,
        assists: u > 0.85 && typeof k1.assists === "number" ? k1.assists : k0.assists,
        items: u >= 0.99 && k1.items ? k1.items : k0.items,
        skills: u >= 0.99 && k1.skills ? k1.skills : k0.skills,
      };
    }
  }
  return { ...last };
}

/**
 * Progressive gold-budget item filter for legacy imported full-match scenarios
 * that stored only end-of-game `base.items` without per-keyframe `kf.items`.
 */
function filterItemsByMatchClockBudget(finalItems, timeSec, cs = 0, level = 1, gameData = null) {
  if (!Array.isArray(finalItems) || finalItems.length === 0 || !gameData?.items) return finalItems || [];
  // Estimated cumulative gold earned up to `timeSec`: 500 start + passive gold + CS gold + level/kill allowance
  const passiveGold = Math.max(0, timeSec - 90) * 2.05;
  const csGold = (cs || 0) * 21;
  const levelBonus = Math.max(0, level - 1) * 180;
  const budget = 550 + passiveGold + csGold + levelBonus;

  // Sort cheaper items (starter/boots/components) earlier so early game equips boots/starter first
  const resolved = finalItems
    .map((id) => gameData.items[String(id)])
    .filter(Boolean)
    .sort((a, b) => (a.gold || 0) - (b.gold || 0));

  const out = [];
  let spent = 0;
  for (const it of resolved) {
    if (spent + (it.gold || 0) <= budget) {
      out.push(it.id);
      spent += it.gold || 0;
    }
  }
  // At minute 0..3, if player bought no cheap final item (sold Doran's later), show realistic starter item
  if (out.length === 0 && timeSec < 420) {
    return ["1055"]; // Starter placeholder until first full item is affordable
  }
  return out;
}

/**
 * Materialize all active entities at `timeSec`, routing movement around rock walls when `terrain` is supplied,
 * and applying user drag overrides and user-added wards with hitbox wall-collision enforcement.
 */
export function evaluateScenarioAtTime(scenario, timeSec, overrides = {}, terrain = null, gameData = null) {
  const posOverrides = overrides.positions || {};
  const hpOverrides = overrides.hpPcts || {};
  const loadoutOverrides = overrides.loadouts || {};
  const addedEntities = overrides.addedEntities || [];
  const removedIds = new Set(overrides.removedIds || []);

  const enrichChampionStats = (ent) => {
    if (ent.kind !== "champion") return ent;
    const cs = computeChampionCombatStats(ent, gameData);
    return {
      ...ent,
      moveSpeed: cs.moveSpeed,
      combatStats: cs,
    };
  };

  // Reconstruct second-accurate live K/D/A up to `timeSec` from official kill events (`scenario.skirmishes`)
  const killSkirmishes = (scenario.skirmishes || []).filter((sk) => Boolean(sk.victimId));
  const hasChronologicalKills = killSkirmishes.length > 0;
  const liveKillsById = new Map();
  const liveDeathsById = new Map();
  const liveAssistsById = new Map();
  if (hasChronologicalKills) {
    for (const sk of killSkirmishes) {
      if ((sk.time ?? 0) > timeSec) continue;
      liveDeathsById.set(sk.victimId, (liveDeathsById.get(sk.victimId) || 0) + 1);
      if (sk.killerId) {
        liveKillsById.set(sk.killerId, (liveKillsById.get(sk.killerId) || 0) + 1);
      }
      for (const pid of sk.participantIds || []) {
        if (pid !== sk.victimId && pid !== sk.killerId) {
          liveAssistsById.set(pid, (liveAssistsById.get(pid) || 0) + 1);
        }
      }
    }
  }

  const result = [];
  for (const base of scenario.entities) {
    if (removedIds.has(base.id)) continue;
    if (typeof base.spawnTime === "number" && timeSec < base.spawnTime) continue;
    if (typeof base.expireTime === "number" && timeSec > base.expireTime) continue;

    const lo = loadoutOverrides[base.id] || {};
    const activeChamp = lo.champion || base.champion;
    const isStaticStructure = base.kind === "turret";
    const clearance =
      base.kind === "champion"
        ? Math.min(55, getChampionProfile(activeChamp).hitbox - 10)
        : base.kind === "minion"
        ? 30
        : 22;

    const kf = interpolateKeyframes(
      base.keyframes,
      timeSec,
      isStaticStructure ? null : terrain,
      clearance,
      base.team
    );
    const ov = posOverrides[base.id];
    let x = ov ? ov.x : kf.x;
    let y = ov ? ov.y : kf.y;
    if (terrain && !isStaticStructure && terrain.isWallWorld(x, y)) {
      const snapped = terrain.snapToWalkable(x, y, clearance);
      x = snapped.x;
      y = snapped.y;
    }

    const hpPct = hpOverrides[base.id] ?? kf.hpPct ?? base.hpPct ?? 100;
    const level = lo.level ?? kf.level ?? base.level ?? 1;
    const csVal = kf.cs ?? base.cs ?? 0;
    const finalKills = base.kills ?? 0;
    const finalDeaths = base.deaths ?? 0;
    const finalAssists = base.assists ?? 0;
    const hasKfKda = typeof kf.kills === "number";
    const liveKills =
      base.kind !== "champion"
        ? 0
        : hasChronologicalKills
        ? liveKillsById.get(base.id) || 0
        : hasKfKda
        ? kf.kills
        : finalKills;
    const liveDeaths =
      base.kind !== "champion"
        ? 0
        : hasChronologicalKills
        ? liveDeathsById.get(base.id) || 0
        : hasKfKda
        ? (kf.deaths ?? 0)
        : finalDeaths;
    const liveAssists =
      base.kind !== "champion"
        ? 0
        : hasChronologicalKills
        ? liveAssistsById.get(base.id) || 0
        : hasKfKda
        ? (kf.assists ?? 0)
        : finalAssists;
    const isLiveKda = hasChronologicalKills || hasKfKda;
    const isFullMatchWithoutKfItems =
      !Array.isArray(lo.items) &&
      !Array.isArray(kf.items) &&
      scenario.startTime === 0 &&
      (scenario.endTime || 0) >= 900;
    const items = Array.isArray(lo.items)
      ? lo.items
      : Array.isArray(kf.items)
      ? kf.items
      : isFullMatchWithoutKfItems
      ? filterItemsByMatchClockBudget(base.items, timeSec, csVal, level, gameData)
      : (base.items ?? []);
    const flashReady = typeof lo.flashReady === "boolean" ? lo.flashReady : (base.flashReady ?? true);
    const ultReady = typeof lo.ultReady === "boolean" ? lo.ultReady : (base.ultReady ?? level >= 6);
    const skills = lo.skills ?? kf.skills ?? base.skills;

    // Progressive Hex ARAM augment unlock along match timeline (Lv3->1, Lv7/3:45->2, Lv11/7:30->3, Lv15/11:30->4)
    let augments = base.augments || [];
    if (Array.isArray(lo.augments)) {
      augments = lo.augments;
    } else if (Array.isArray(kf.augments)) {
      augments = kf.augments;
    } else if (augments.length > 1 && (scenario.gameMode === "HEX_ARAM" || isAramVariant(scenario.riftVariant))) {
      const unlockedCount =
        level >= 15 || timeSec >= 680
          ? 4
          : level >= 11 || timeSec >= 440
          ? 3
          : level >= 7 || timeSec >= 215
          ? 2
          : 1;
      augments = augments.slice(0, unlockedCount);
    }

    result.push(
      enrichChampionStats({
        ...base,
        champion: activeChamp,
        displayName: lo.displayName || base.displayName,
        x,
        y,
        hpPct,
        isDead: hpPct <= 0,
        respawnRemainingSec: hpPct <= 0 ? (kf.respawnRemainingSec || 0) : 0,
        level,
        items,
        augments,
        flashReady,
        ultReady,
        skills,
        cs: csVal,
        liveKills,
        liveDeaths,
        liveAssists,
        liveKda: `${liveKills}/${liveDeaths}/${liveAssists}`,
        finalKills,
        finalDeaths,
        finalAssists,
        isLiveKda,
        isOverridden: Boolean(ov || Object.keys(lo).length > 0),
      })
    );
  }

  // Inject any missing official turrets (8 Bridge Turrets on ARAM vs 22 Turrets on Summoner's Rift), respecting destroyedTurrets!
  if (scenario.includeAllTurrets !== false) {
    const existingTurretCoords = result.filter((e) => e.kind === "turret");
    const destroyedMap = scenario.destroyedTurrets || {};
    const activeAram = Boolean(terrain?.meta?.isAram) || isAramVariant(scenario.riftVariant);
    const turretDefs = activeAram ? ARAM_BRIDGE_TURRETS : SUMMONERS_RIFT_TURRETS;
    for (const tDef of turretDefs) {
      const destroySec = destroyedMap[tDef.id];
      if (typeof destroySec === "number" && timeSec >= destroySec) continue;
      const alreadyPresent = existingTurretCoords.some(
        (et) => et.id === tDef.id || Math.hypot(et.x - tDef.x, et.y - tDef.y) < 350
      );
      if (!alreadyPresent) {
        result.push({
          ...tDef,
          kind: "turret",
          hpPct: 100,
          isDead: false,
          attackRangeEdge: TURRET_ATTACK_RANGE_EDGE,
          baseRadius: TURRET_BASE_RADIUS,
        });
      }
    }
    const inhibDefs = activeAram ? ARAM_INHIBITORS : SUMMONERS_RIFT_INHIBITORS;
    for (const iDef of inhibDefs) {
      const rawDestroy = destroyedMap[iDef.id];
      const destroyTimes = Array.isArray(rawDestroy)
        ? rawDestroy
        : typeof rawDestroy === "number"
        ? [rawDestroy]
        : [];
      // Inhibitors respawn 300s (5 minutes) after each destruction!
      const currentlyDown = destroyTimes.some(
        (dSec) => typeof dSec === "number" && timeSec >= dSec && timeSec < dSec + 300
      );
      if (currentlyDown) continue;
      result.push({
        ...iDef,
        kind: "inhibitor",
        hpPct: 100,
        isDead: false,
      });
    }
  }

  for (const extra of addedEntities) {
    if (removedIds.has(extra.id)) continue;
    if (typeof extra.spawnTime === "number" && timeSec < extra.spawnTime) continue;
    if (typeof extra.expireTime === "number" && timeSec > extra.expireTime) continue;
    const ov = posOverrides[extra.id];
    const lo = loadoutOverrides[extra.id] || {};
    let x = ov ? ov.x : extra.x;
    let y = ov ? ov.y : extra.y;
    const clearance = extra.kind === "champion" ? 55 : 22;
    if (terrain && terrain.isWallWorld(x, y)) {
      const snapped = terrain.snapToWalkable(x, y, clearance);
      x = snapped.x;
      y = snapped.y;
    }
    result.push(
      enrichChampionStats({
        ...extra,
        champion: lo.champion || extra.champion,
        displayName: lo.displayName || extra.displayName,
        level: lo.level ?? extra.level ?? 6,
        items: Array.isArray(lo.items) ? lo.items : (extra.items ?? []),
        augments: Array.isArray(lo.augments) ? lo.augments : (extra.augments ?? []),
        flashReady: typeof lo.flashReady === "boolean" ? lo.flashReady : (extra.flashReady ?? true),
        ultReady: typeof lo.ultReady === "boolean" ? lo.ultReady : (extra.ultReady ?? true),
        hpPct: hpOverrides[extra.id] ?? extra.hpPct ?? 100,
        x,
        y,
        isDead: (hpOverrides[extra.id] ?? extra.hpPct ?? 100) <= 0,
        isUserAdded: true,
      })
    );
  }
  return result;
}

/**
 * Evaluate live 5v5 Match Scoreboard at `timeSec`:
 * - Exact Blue vs Red Team Kills (`24 ⚔ 46`), Item Gold Totals, Destroyed Enemy Turrets (`🗼1 vs 🗼11`),
 *   and Dragons / Barons secured up to `timeSec`!
 */
export function evaluateLiveScoreboardAtTime(scenario, entities, timeSec) {
  const champs = (entities || []).filter((e) => e.kind === "champion");
  let blueKills = 0;
  let redKills = 0;
  let blueItemGold = 0;
  let redItemGold = 0;
  let isLiveKda = false;

  for (const ch of champs) {
    if (ch.isLiveKda) isLiveKda = true;
    const k = ch.liveKills ?? ch.kills ?? 0;
    const ig = ch.combatStats?.totalItemGold || 0;
    if (ch.team === "blue") {
      blueKills += k;
      blueItemGold += ig;
    } else if (ch.team === "red") {
      redKills += k;
      redItemGold += ig;
    }
  }

  // Count enemy turrets destroyed up to `timeSec` (destroying a Red turret scores +1 for Blue, and vice versa)
  let blueTowers = 0;
  let redTowers = 0;
  const destroyedMap = scenario?.destroyedTurrets || {};
  const activeAram = isAramVariant(scenario?.riftVariant) || scenario?.gameMode === "HEX_ARAM" || scenario?.gameMode === "ARAM";
  const turretDefs = activeAram ? ARAM_BRIDGE_TURRETS : SUMMONERS_RIFT_TURRETS;
  for (const tDef of turretDefs) {
    const dSec = destroyedMap[tDef.id];
    if (typeof dSec === "number" && timeSec >= dSec) {
      if (tDef.team === "red") blueTowers += 1;
      else if (tDef.team === "blue") redTowers += 1;
    }
  }

  // Count Dragons & Barons secured up to `timeSec` (Summoner's Rift)
  let blueDragons = 0;
  let redDragons = 0;
  let blueBarons = 0;
  let redBarons = 0;
  if (!activeAram) {
    const inferTeamAtPit = (evTime, px, py) => {
      let bestTeam = null;
      let bestScore = Infinity;
      for (const base of scenario?.entities || []) {
        if (base.kind !== "champion") continue;
        const kf = interpolateKeyframes(base.keyframes, evTime, null, 42, base.team);
        if ((kf.hpPct ?? 100) <= 0) continue;
        const d = Math.hypot(kf.x - px, kf.y - py);
        const jgBonus = base.role === "JUNGLE" || base.isJungler ? -320 : 0;
        if (d <= 1900 && d + jgBonus < bestScore) {
          bestScore = d + jgBonus;
          bestTeam = base.team;
        }
      }
      return bestTeam;
    };

    const seenDrakes = [];
    const seenBarons = [];
    for (const sk of scenario?.skirmishes || []) {
      const t = Math.round(Number(sk.time || 0));
      if (t > timeSec) continue;
      const lbl = String(sk.label || "").toUpperCase();
      if (lbl.includes("DRAGON") || lbl.includes("小龙") || lbl.includes("亚龙")) {
        if (seenDrakes.some((x) => Math.abs(x - t) <= 5)) continue;
        seenDrakes.push(t);
        const tm = sk.killerTeam || inferTeamAtPit(t, sk.x ?? 9866, sk.y ?? 4414);
        if (tm === "blue") blueDragons += 1;
        else if (tm === "red") redDragons += 1;
      } else if (lbl.includes("BARON") || lbl.includes("纳什男爵") || lbl.includes("大龙")) {
        if (seenBarons.some((x) => Math.abs(x - t) <= 5)) continue;
        seenBarons.push(t);
        const tm = sk.killerTeam || inferTeamAtPit(t, sk.x ?? 4974, sk.y ?? 10410);
        if (tm === "blue") blueBarons += 1;
        else if (tm === "red") redBarons += 1;
      }
    }
  }

  return {
    isLiveKda,
    isAram: activeAram,
    blueKills,
    redKills,
    blueTowers,
    redTowers,
    blueDragons,
    redDragons,
    blueBarons,
    redBarons,
    blueItemGold,
    redItemGold,
  };
}

/**
 * Precompute & cache chronological camp-clear events `[ { clearSec, respawnAtSec, clearedByTeam } ]`
 * for all 16 Summoner's Rift jungle camps by combining:
 *  1) Explicit `scenario.campClears` & `ELITE_MONSTER_KILL` markers/skirmishes;
 *  2) Continuous jungler (and late-game laner) trajectory proximity to alive camp pits!
 */
const campTimelineCache = new WeakMap();

function getCampSpawnParams(campDef, scenario) {
  const isS2026 = scenario?.seasonRuleset === "s2026";
  if (!isS2026) {
    return { firstSpawnSec: campDef.firstSpawnSec, respawnSec: campDef.respawnSec };
  }
  if (campDef.id === "camp_epic_baron") {
    return { firstSpawnSec: 480, respawnSec: 360 };
  }
  if (campDef.id.endsWith("_krugs")) {
    return { firstSpawnSec: 67, respawnSec: campDef.respawnSec };
  }
  if (campDef.tier === "buff" || campDef.tier === "small") {
    return { firstSpawnSec: 55, respawnSec: campDef.respawnSec };
  }
  return { firstSpawnSec: campDef.firstSpawnSec, respawnSec: campDef.respawnSec };
}

function getOrBuildCampTimeline(scenario, terrain = null) {
  if (campTimelineCache.has(scenario)) return campTimelineCache.get(scenario);

  const isS2026 = scenario?.seasonRuleset === "s2026";
  const observedMap = scenario?.observedCampWindows || null;
  const historyByCamp = new Map();
  for (const c of SUMMONERS_RIFT_CAMPS) {
    historyByCamp.set(c.id, []);
  }

  const recordClear = (campDef, clearSec, byTeam = "neutral", customRespawnAt = null) => {
    const { firstSpawnSec, respawnSec } = getCampSpawnParams(campDef, scenario);
    const arr = historyByCamp.get(campDef.id);
    const last = arr[arr.length - 1];
    if (clearSec < firstSpawnSec - 5) return;
    if (last && clearSec < last.respawnAtSec - 8) return; // Still waiting to respawn
    arr.push({
      clearSec: Math.round(clearSec),
      respawnAtSec: Math.round(customRespawnAt ?? clearSec + respawnSec),
      clearedByTeam: byTeam,
    });
  };

  // 0. If direct `.rofl` minimap camp observations exist, ingest exact client-observed windows for standard/scuttle camps!
  if (observedMap && typeof observedMap === "object") {
    for (const cd of SUMMONERS_RIFT_CAMPS) {
      if (cd.tier === "epic") continue;
      const wins = observedMap[cd.id];
      if (Array.isArray(wins)) {
        const arr = historyByCamp.get(cd.id);
        for (const w of wins) {
          if (typeof w.clearSec === "number" && typeof w.respawnAtSec === "number" && w.respawnAtSec > w.clearSec) {
            arr.push({
              clearSec: Math.round(w.clearSec),
              respawnAtSec: Math.round(w.respawnAtSec),
              clearedByTeam: w.clearedByTeam || "neutral",
            });
          }
        }
      }
    }
  }

  // 1. Ingest explicit `scenario.campClears` (only for camps not already populated by observedMap)
  const enemyJgEnt = (scenario.entities || []).find((e) => e.id === scenario.enemyJunglerId);
  const explicitTeam = enemyJgEnt?.team || "red";
  for (const cc of scenario.campClears || []) {
    let bestCamp = null;
    let bestDist = Infinity;
    for (const cd of SUMMONERS_RIFT_CAMPS) {
      const d = Math.hypot(cd.x - cc.x, cd.y - cc.y);
      if (d < bestDist) {
        bestDist = d;
        bestCamp = cd;
      }
    }
    if (bestCamp && bestDist <= 1450 && !(observedMap && Array.isArray(observedMap[bestCamp.id]))) {
      recordClear(bestCamp, cc.time, explicitTeam);
    }
  }

  // 2. Ingest Epic Monster kills from `objectiveEvents`, `skirmishes` & `timelineMarkers`
  const rawEpics = [...(scenario.skirmishes || []), ...(scenario.timelineMarkers || [])];
  const dedupDragonTimes = [];
  const hordeTimes = [];
  const heraldTimes = [];
  const baronTimes = [];

  for (const ev of rawEpics) {
    const lbl = String(ev.label || "").toUpperCase();
    const t = Math.round(Number(ev.time || 0));
    if (lbl.includes("DRAGON") || lbl.includes("小龙") || lbl.includes("亚龙")) {
      if (!dedupDragonTimes.some((x) => Math.abs(x - t) <= 5)) dedupDragonTimes.push(t);
    } else if (lbl.includes("HORDE") || lbl.includes("巢虫")) {
      if (!hordeTimes.some((x) => Math.abs(x - t) <= 3)) hordeTimes.push(t);
    } else if (lbl.includes("HERALD") || lbl.includes("先锋")) {
      if (!heraldTimes.some((x) => Math.abs(x - t) <= 5)) heraldTimes.push(t);
    } else if (lbl.includes("BARON") || lbl.includes("大龙") || lbl.includes("男爵")) {
      if (!baronTimes.some((x) => Math.abs(x - t) <= 5)) baronTimes.push(t);
    }
  }

  const dragonDef = SUMMONERS_RIFT_CAMPS.find((c) => c.id === "camp_epic_dragon");
  const baronDef = SUMMONERS_RIFT_CAMPS.find((c) => c.id === "camp_epic_baron");
  for (const dt of dedupDragonTimes.sort((a, b) => a - b)) {
    recordClear(dragonDef, dt, "neutral");
  }

  if (isS2026) {
    // S2026 Baron Pit 3-stage authentic lifecycle:
    //  - Voidgrubs (08:00..14:45): single wave of 3 grubs -> pit empties after 3rd grub dies (or 885s despawn) until 900s Herald!
    hordeTimes.sort((a, b) => a - b);
    if (hordeTimes.length >= 3) {
      recordClear(baronDef, hordeTimes[2], "neutral", 900);
    } else {
      recordClear(baronDef, 885, "neutral", 900);
    }
    //  - Rift Herald (15:00..19:45): single spawn -> once killed (or 1185s despawn), pit counts down to 1200s Baron spawn!
    heraldTimes.sort((a, b) => a - b);
    if (heraldTimes.length >= 1) {
      recordClear(baronDef, heraldTimes[0], "neutral", 1200);
    } else {
      recordClear(baronDef, 1185, "neutral", 1200);
    }
    //  - Baron Nashor (>=20:00): 360s (6:00) respawn!
    for (const bt of baronTimes.sort((a, b) => a - b)) {
      recordClear(baronDef, bt, "neutral", bt + 360);
    }
  } else {
    for (const et of [...hordeTimes, ...heraldTimes, ...baronTimes].sort((a, b) => a - b)) {
      recordClear(baronDef, et, "neutral");
    }
  }

  // 3. Scan jungler trajectories every 4s ONLY for camps without direct `.rofl` minimap observations
  const junglers = (scenario.entities || []).filter(
    (e) =>
      e.kind === "champion" &&
      (e.role === "JUNGLE" ||
        e.isJungler ||
        e.id === scenario.enemyJunglerId ||
        (e.id === scenario.focusPlayerId && e.role === "JUNGLE"))
  );

  if (junglers.length > 0) {
    const tStartScan = isS2026 ? 60 : 96;
    const tEnd = Math.min(3600, scenario.endTime || 1800);
    for (let t = tStartScan; t <= tEnd; t += 4) {
      for (const jg of junglers) {
        const firstKfSec = jg.keyframes?.[0]?.t ?? 0;
        if (t < firstKfSec) continue;
        const kf = interpolateKeyframes(jg.keyframes, t, terrain, 42, jg.team);
        if (typeof kf.hpPct === "number" && kf.hpPct <= 0) continue;

        for (const campDef of SUMMONERS_RIFT_CAMPS) {
          if (campDef.tier === "epic") continue;
          if (observedMap && Array.isArray(observedMap[campDef.id])) continue;
          const { firstSpawnSec } = getCampSpawnParams(campDef, scenario);
          if (t < firstSpawnSec + 10) continue;
          const arr = historyByCamp.get(campDef.id);
          const last = arr[arr.length - 1];
          if (last && t < last.respawnAtSec) continue;

          const hitRadius = campDef.tier === "scuttle" ? 780 : 880;
          const d = Math.hypot(kf.x - campDef.x, kf.y - campDef.y);
          if (d <= hitRadius) {
            recordClear(campDef, Math.max(firstSpawnSec + 14, t + 5), jg.team);
          }
        }
      }
    }
  }

  for (const arr of historyByCamp.values()) {
    arr.sort((a, b) => a.clearSec - b.clearSec);
  }

  campTimelineCache.set(scenario, historyByCamp);
  return historyByCamp;
}

/**
 * Evaluate all 16 Summoner's Rift Jungle Camps at `timeSec`, honoring manual sandbox overrides!
 */
export function evaluateJungleCampsAtTime(scenario, timeSec, overrides = {}, terrain = null) {
  const campOverrides = overrides.campStates || {}; // { [campId]: 'alive' | 'cleared' }
  const activeVariant = terrain?.meta?.variantName || scenario?.riftVariant || "mountain";
  if (Boolean(terrain?.meta?.isAram) || isAramVariant(activeVariant)) {
    const defs =
      activeVariant === "butchers_bridge"
        ? [...BUTCHERS_BRIDGE_RELICS, BILGEWATER_POWER_FLOWER]
        : [...ARAM_HEALTH_RELICS];
    return defs.map((rDef) => {
      const manual = campOverrides[rDef.id];
      if (manual === "alive") {
        return {
          ...rDef,
          kind: "aram_relic",
          status: "alive",
          respawnRemainingSec: 0,
          respawnProgress: 1,
          clearedByTeam: null,
          isOverridden: true,
        };
      }
      if (manual === "cleared") {
        return {
          ...rDef,
          kind: "aram_relic",
          status: "respawning",
          respawnRemainingSec: Math.round(rDef.respawnSec * 0.65),
          respawnProgress: 0.35,
          clearedByTeam: "manual",
          isOverridden: true,
        };
      }
      if (timeSec < rDef.firstSpawnSec) {
        return {
          ...rDef,
          kind: "aram_relic",
          status: "unspawned",
          respawnRemainingSec: Math.max(1, Math.ceil(rDef.firstSpawnSec - timeSec)),
          respawnProgress: Math.max(0, Math.min(1, timeSec / rDef.firstSpawnSec)),
          clearedByTeam: null,
          isOverridden: false,
        };
      }
      // Deterministic bridge relic skirmish consumption cycle: mid relics picked up shortly after spawn & fights
      const cycleOffset = rDef.quarter === "neutral" ? 18 : 42;
      const sinceFirst = timeSec - (rDef.firstSpawnSec + cycleOffset);
      if (sinceFirst >= 0) {
        const phase = sinceFirst % (rDef.respawnSec + 28);
        if (phase < rDef.respawnSec) {
          const rem = Math.max(1, Math.ceil(rDef.respawnSec - phase));
          return {
            ...rDef,
            kind: "aram_relic",
            status: "respawning",
            respawnRemainingSec: rem,
            respawnProgress: Math.max(0, Math.min(1, phase / rDef.respawnSec)),
            clearedByTeam: "neutral",
            isOverridden: false,
          };
        }
      }
      return {
        ...rDef,
        kind: "aram_relic",
        status: "alive",
        respawnRemainingSec: 0,
        respawnProgress: 1,
        clearedByTeam: null,
        isOverridden: false,
      };
    });
  }

  const isS2026 = scenario?.seasonRuleset === "s2026";
  const historyByCamp = getOrBuildCampTimeline(scenario, terrain);

  return SUMMONERS_RIFT_CAMPS.map((c) => {
    const { firstSpawnSec, respawnSec } = getCampSpawnParams(c, scenario);
    let shortName = c.shortName;
    let displayName = c.displayName;
    if (c.id === "camp_epic_baron") {
      const heraldStart = isS2026 ? 895 : 835;
      const baronStart = 1195;
      if (timeSec < heraldStart) {
        shortName = "巢虫";
        displayName = "虚空巢虫 (大龙坑)";
      } else if (timeSec < baronStart) {
        shortName = "先锋";
        displayName = "峡谷先锋 (大龙坑)";
      } else {
        shortName = "大龙";
        displayName = "纳什男爵 (大龙坑)";
      }
    }

    const manual = campOverrides[c.id];
    if (manual === "alive") {
      return {
        ...c,
        firstSpawnSec,
        respawnSec,
        kind: "jungle_camp",
        shortName,
        displayName,
        status: "alive", // 'unspawned' | 'alive' | 'respawning'
        respawnRemainingSec: 0,
        respawnProgress: 1,
        clearedByTeam: null,
        isOverridden: true,
      };
    }
    if (manual === "cleared") {
      return {
        ...c,
        firstSpawnSec,
        respawnSec,
        kind: "jungle_camp",
        shortName,
        displayName,
        status: "respawning",
        respawnRemainingSec: Math.round(respawnSec * 0.6),
        respawnProgress: 0.4,
        clearedByTeam: "manual",
        isOverridden: true,
      };
    }

    if (timeSec < firstSpawnSec) {
      const rem = Math.max(1, Math.ceil(firstSpawnSec - timeSec));
      return {
        ...c,
        firstSpawnSec,
        respawnSec,
        kind: "jungle_camp",
        shortName,
        displayName,
        status: "unspawned",
        respawnRemainingSec: rem,
        respawnProgress: Math.max(0, Math.min(1, timeSec / firstSpawnSec)),
        clearedByTeam: null,
        isOverridden: false,
      };
    }

    const events = historyByCamp.get(c.id) || [];
    let activeClear = null;
    for (const ev of events) {
      if (timeSec >= ev.clearSec && timeSec < ev.respawnAtSec) {
        activeClear = ev;
        break;
      }
    }

    if (activeClear) {
      const rem = Math.max(1, Math.ceil(activeClear.respawnAtSec - timeSec));
      const totalSpan = Math.max(1, activeClear.respawnAtSec - activeClear.clearSec);
      const elapsed = timeSec - activeClear.clearSec;
      return {
        ...c,
        firstSpawnSec,
        respawnSec,
        kind: "jungle_camp",
        shortName,
        displayName,
        status: "respawning",
        respawnRemainingSec: rem,
        respawnProgress: Math.max(0, Math.min(1, elapsed / totalSpan)),
        clearedByTeam: activeClear.clearedByTeam,
        isOverridden: false,
      };
    }

    return {
      ...c,
      firstSpawnSec,
      respawnSec,
      kind: "jungle_camp",
      shortName,
      displayName,
      status: "alive",
      respawnRemainingSec: 0,
      respawnProgress: 1,
      clearedByTeam: null,
      isOverridden: false,
    };
  });
}

/**
 * Extract movement trail polyline of an entity up to `timeSec` (following terrain A* corridors!).
 */
export function extractEntityTrail(scenario, entityId, upToTimeSec, stepSec = 1.5, terrain = null) {
  const ent = scenario.entities.find((e) => e.id === entityId);
  if (!ent || !ent.keyframes || ent.keyframes.length < 2) return [];
  const pts = [];
  const tStart = Math.max(scenario.startTime, ent.keyframes[0].t);
  const tEnd = Math.min(scenario.endTime, upToTimeSec);
  for (let t = tStart; t <= tEnd; t += stepSec) {
    const p = interpolateKeyframes(ent.keyframes, t, terrain, 42);
    pts.push({ t, x: p.x, y: p.y, cs: p.cs });
  }
  if (pts.length === 0 || pts[pts.length - 1].t < tEnd) {
    const p = interpolateKeyframes(ent.keyframes, tEnd, terrain, 42);
    pts.push({ t: tEnd, x: p.x, y: p.y, cs: p.cs });
  }
  return pts;
}

/**
 * Compute spacetime-reachable tactical ward spots `[ { spotId, label, x, y, distFromInterp } ]`
 * for an LCU `WARD_PLACED` event (which has exact `timestamp`, `creatorId`, `wardType` but NO `(x, y)`).
 */
export function computeWardReachableCandidates(creatorEntity, wardSec, wardKind = "stealth_ward") {
  const kfs = creatorEntity?.keyframes || [];
  if (kfs.length === 0) {
    return {
      confidence: "low",
      minKeyframeGapSec: 60,
      interpPoint: { x: 7500, y: 7500 },
      candidates: SUMMONERS_RIFT_WARD_SPOTS.slice(0, 4).map((s) => ({
        spotId: s.id,
        label: s.label,
        x: s.x,
        y: s.y,
        distFromInterp: Math.round(Math.hypot(s.x - 7500, s.y - 7500)),
      })),
    };
  }

  let k0 = kfs[0];
  let k1 = kfs[kfs.length - 1];
  for (let i = 0; i < kfs.length; i++) {
    if (kfs[i].t <= wardSec) k0 = kfs[i];
    if (kfs[i].t >= wardSec) {
      k1 = kfs[i];
      break;
    }
  }

  const interp = interpolateKeyframes(kfs, wardSec, null, 42, creatorEntity?.team || "blue");
  const castRange = wardKind === "farsight_ward" ? 4000 : 620;
  // Allow 14% mobility slack for boots/dashes (e.g., Ezreal E, Pyke W, Lee Sin W)
  const effMs = (creatorEntity?.moveSpeed || 345) * 1.15;

  const dt0 = Math.max(0, wardSec - k0.t);
  const dt1 = Math.max(0, k1.t - wardSec);
  const spanSec = Math.max(1, k1.t - k0.t);
  const chord01 = Math.hypot(k1.x - k0.x, k1.y - k0.y);
  const isFountainK1 =
    (k1.x < 1450 && k1.y < 1450) || (k1.x > 13550 && k1.y > 13550);
  // If chord(k0, k1) exceeds walking budget or k1 is at fountain with >=8s left, Recall/TP occurred after wardSec
  const recallOrTpLikely =
    chord01 > effMs * spanSec + 900 || (isFountainK1 && dt1 >= 8 && chord01 > 3200);

  const r0Max = effMs * Math.max(1.2, dt0) + castRange + 260;
  const r1Max = recallOrTpLikely ? Infinity : effMs * Math.max(1.2, dt1) + castRange + 260;

  const enemyTeam = creatorEntity?.team === "blue" ? "red" : "blue";
  const reachable = [];
  const allRanked = [];

  for (const spot of SUMMONERS_RIFT_WARD_SPOTS) {
    const d0 = Math.hypot(spot.x - k0.x, spot.y - k0.y);
    const d1 = Math.hypot(spot.x - k1.x, spot.y - k1.y);
    const distFromInterp = Math.round(Math.hypot(spot.x - interp.x, spot.y - interp.y));
    // Slight tactical preference for river & enemy invasion spots (e.g., enemy F6 / buff)
    const tacticalBias =
      spot.quarter === enemyTeam && spot.tier === "deep_camp"
        ? -260
        : spot.tier === "river" || spot.tier === "tribush"
        ? -140
        : 0;
    const item = {
      spotId: spot.id,
      label: spot.label,
      quarter: spot.quarter,
      tier: spot.tier,
      x: spot.x,
      y: spot.y,
      distFromInterp,
      sortScore: distFromInterp + tacticalBias,
    };
    allRanked.push(item);
    if (d0 <= r0Max && d1 <= r1Max) {
      reachable.push(item);
    }
  }

  reachable.sort((a, b) => a.sortScore - b.sortScore);
  allRanked.sort((a, b) => a.sortScore - b.sortScore);

  const chosen = (reachable.length > 0 ? reachable : allRanked)
    .slice(0, 4)
    .map(({ spotId, label, quarter, tier, x, y, distFromInterp }) => ({
      spotId,
      label,
      quarter,
      tier,
      x,
      y,
      distFromInterp,
    }));

  const minGap = Math.round(Math.min(dt0, recallOrTpLikely ? dt0 : dt1));
  const confidence = minGap <= 4 ? "high" : minGap <= 12 ? "medium" : "low";

  return {
    confidence,
    minKeyframeGapSec: minGap,
    interpPoint: { x: Math.round(interp.x), y: Math.round(interp.y) },
    candidates: chosen,
  };
}

/**
 * Evaluate the live LCU ward ledger (`scenario.wardEvents`) at `timeSec`:
 * separates wards still unlocated (no fake vision circle injected!) from wards locked onto `(x, y)` via `overrides.addedEntities`.
 */
export function evaluateActiveWardLedgerAtTime(scenario, timeSec, overrides = {}) {
  const hasWardLedger = Array.isArray(scenario?.wardEvents);
  const events = hasWardLedger ? scenario.wardEvents : [];
  const removedIds = new Set(overrides?.removedIds || []);
  const added = (overrides?.addedEntities || []).filter((e) => !removedIds.has(e.id));

  const lockedByEventId = new Map();
  for (const ent of added) {
    if (ent.wardEventId) {
      lockedByEventId.set(ent.wardEventId, ent);
    }
  }

  const activeUnlocated = [];
  const activeLocked = [];
  for (const ev of events) {
    if (timeSec < ev.spawnTime || timeSec > ev.expireTime) continue;
    const remainingSec = Math.max(0, Math.round(ev.expireTime - timeSec));
    const lockedEnt = lockedByEventId.get(ev.id);
    if (lockedEnt) {
      activeLocked.push({
        ...ev,
        remainingSec,
        lockedEntityId: lockedEnt.id,
        x: Math.round(lockedEnt.x),
        y: Math.round(lockedEnt.y),
      });
    } else {
      activeUnlocated.push({
        ...ev,
        remainingSec,
      });
    }
  }

  return {
    hasWardLedger,
    totalWardEvents: events.length,
    activeUnlocated,
    activeLocked,
    unlocatedBlueCount: activeUnlocated.filter((w) => w.team === "blue").length,
    unlocatedRedCount: activeUnlocated.filter((w) => w.team === "red").length,
  };
}
