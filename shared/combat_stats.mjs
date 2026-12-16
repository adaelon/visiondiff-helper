/**
 * Shared League of Legends Champion & Item Stat Calculator
 * ========================================================
 * Implements official Riot Games mechanics:
 *  1) Curved per-level stat growth: g(L) = (L - 1) * (0.7025 + 0.0175 * (L - 1))
 *  2) 6-slot item stat aggregation (AD, AP, HP, MP, Armor, MR, AS%, Ability Haste, Crit%,
 *     Lethality, Magic Pen, Flat/% Move Speed, Rapid Firecannon energized range)
 *  3) Move speed 415 / 490 soft-cap formula (drives real A* escape/chase time!)
 *  4) Ability Haste -> real Q/W/E/R effective cooldowns: CD / (1 + AH / 100)
 *  5) Edge-to-Edge Basic Attack Range ("真实普攻手长") vs Center-to-Center Skill Range
 */

let registeredGameData = null;
let registeredHexAugments = null;

export function setGameDataRegistry(payload) {
  registeredGameData = payload;
}

export function getGameDataRegistry() {
  return registeredGameData;
}

export function setHexAugmentsRegistry(payload) {
  registeredHexAugments = payload;
}

export function getHexAugmentsRegistry() {
  return registeredHexAugments;
}

export function resolveAugmentEntry(idOrName, hexDb = registeredHexAugments) {
  if (!hexDb?.augments || !idOrName) return null;
  const key = String(idOrName).trim();
  if (hexDb.augments[key]) return hexDb.augments[key];
  const lower = key.toLowerCase();
  const all = Object.values(hexDb.augments);
  return (
    all.find((a) => a.name === key || a.apiName.toLowerCase() === lower) ||
    all.find((a) => a.name.includes(key)) ||
    null
  );
}

export function levelGrowthFactor(level) {
  const lv = Math.max(1, Math.min(18, Math.round(level || 1)));
  return (lv - 1) * (0.7025 + 0.0175 * (lv - 1));
}

export function applyMoveSpeedSoftCaps(rawMs) {
  if (rawMs <= 415) return Math.round(rawMs);
  if (rawMs <= 490) return Math.round(415 + (rawMs - 415) * 0.8);
  return Math.round(475 + (rawMs - 490) * 0.5);
}

/**
 * Infer realistic Q/W/E/R skill ranks for level 1..18 when explicit ranks aren't set.
 */
export function inferSkillRanks(level, explicitSkills = null) {
  const lv = Math.max(1, Math.min(18, Math.round(level || 1)));
  if (explicitSkills && typeof explicitSkills === "object") {
    const sum =
      (explicitSkills.Q || 0) +
      (explicitSkills.W || 0) +
      (explicitSkills.E || 0) +
      (explicitSkills.R || 0);
    // Use explicit ranks if they match current level (or within 1 level)
    if (sum > 0 && Math.abs(sum - lv) <= 1) {
      return {
        Q: explicitSkills.Q || 0,
        W: explicitSkills.W || 0,
        E: explicitSkills.E || 0,
        R: explicitSkills.R || 0,
      };
    }
  }

  const ranks = { Q: 0, W: 0, E: 0, R: 0 };
  const order = ["Q", "E", "W"];
  for (let l = 1; l <= lv; l++) {
    if ((l === 6 || l === 11 || l === 16) && ranks.R < 3) {
      ranks.R++;
      continue;
    }
    const maxCap = Math.min(5, Math.ceil(l / 2));
    // Ensure all 3 basic abilities have 1 point by level 3
    if (l === 1) {
      ranks.Q = 1;
      continue;
    }
    if (l === 2) {
      ranks.E = 1;
      continue;
    }
    if (l === 3) {
      ranks.W = 1;
      continue;
    }
    for (const k of order) {
      if (ranks[k] < maxCap && ranks[k] < 5) {
        ranks[k]++;
        break;
      }
    }
  }
  return ranks;
}

/**
 * Resolve item ID by exact ID ("3078") or fuzzy Chinese name ("三相之力" / "火炮").
 */
export function resolveItemEntry(itemIdOrName, gameData = registeredGameData) {
  if (!gameData?.items || !itemIdOrName) return null;
  const key = String(itemIdOrName).trim();
  if (gameData.items[key]) return gameData.items[key];
  const all = Object.values(gameData.items);
  return (
    all.find((it) => it.name === key) ||
    all.find((it) => it.name.includes(key)) ||
    null
  );
}

/**
 * Resolve champion metadata from full 173-champion registry (with safe fallback).
 */
export function resolveChampionMeta(championIdOrName, gameData = registeredGameData) {
  if (!gameData?.champions || !championIdOrName) return null;
  const key = String(championIdOrName).trim();
  if (gameData.champions[key]) return gameData.champions[key];
  const lower = key.toLowerCase();
  for (const ch of Object.values(gameData.champions)) {
    if (
      ch.id.toLowerCase() === lower ||
      ch.name === key ||
      ch.epithet === key ||
      ch.name.includes(key)
    ) {
      return ch;
    }
  }
  return null;
}

/**
 * Compute full combat stats, effective Q/W/E/R cooldowns, move speed, and edge-to-edge attack range
 * for a champion entity at its current level + equipped items!
 */
export function computeChampionCombatStats(
  entity,
  gameData = registeredGameData,
  hexDb = registeredHexAugments
) {
  const level = Math.max(1, Math.min(18, Math.round(entity.level || 1)));
  const gf = levelGrowthFactor(level);
  const meta = resolveChampionMeta(entity.champion, gameData);

  const base = meta?.stats || {
    hp: 620,
    hpPerLevel: 98,
    mp: 320,
    mpPerLevel: 45,
    moveSpeed: entity.baseMoveSpeed || entity.moveSpeed || 340,
    armor: 33,
    armorPerLevel: 4.4,
    mr: 32,
    mrPerLevel: 1.8,
    attackRange: 500,
    ad: 62,
    adPerLevel: 3.3,
    attackSpeed: 0.658,
    attackSpeedPerLevel: 2.6,
  };

  const hitbox = meta?.hitbox ?? 65;
  const equippedItems = [];
  const rawItemIds = Array.isArray(entity.items) ? entity.items.slice(0, 6) : [];
  const bonus = {
    hp: 0,
    mp: 0,
    ad: 0,
    ap: 0,
    armor: 0,
    mr: 0,
    asPct: 0,
    ah: 0,
    critPct: 0,
    msFlat: 0,
    msPct: 0,
    lethality: 0,
    mpenFlat: 0,
    mpenPct: 0,
    arpenPct: 0,
    vampPct: 0,
    tenacityPct: 0,
    bonusRange: 0,
    totalGold: 0,
  };

  for (const rawId of rawItemIds) {
    const it = resolveItemEntry(rawId, gameData);
    if (!it) continue;
    equippedItems.push(it);
    const m = it.mods || {};
    bonus.hp += m.hp || 0;
    bonus.mp += m.mp || 0;
    bonus.ad += m.ad || 0;
    bonus.ap += m.ap || 0;
    bonus.armor += m.armor || 0;
    bonus.mr += m.mr || 0;
    bonus.asPct += m.asPct || 0;
    bonus.ah += m.ah || 0;
    bonus.critPct += m.critPct || 0;
    bonus.msFlat += m.msFlat || 0;
    bonus.msPct += m.msPct || 0;
    bonus.lethality += m.lethality || 0;
    bonus.mpenFlat += m.mpenFlat || 0;
    bonus.mpenPct += m.mpenPct || 0;
    bonus.arpenPct += m.arpenPct || 0;
    bonus.vampPct += m.vampPct || 0;
    bonus.tenacityPct += m.tenacityPct || 0;
    bonus.totalGold += it.gold || 0;

    if (m.bonusRangePct) {
      const addR = Math.min(m.bonusRangeCap || 150, Math.round(base.attackRange * m.bonusRangePct));
      bonus.bonusRange = Math.max(bonus.bonusRange, addR);
    }
  }

  // Apply Hex ARAM Augments (`entity.augments`) & Howling Abyss Balance Aura when present
  const equippedAugments = [];
  const perSpellHaste = { Q: 0, W: 0, E: 0, R: 0 };
  let augmentBonusRange = 0;
  const isMelee = base.attackRange < 350;
  for (const rawAug of Array.isArray(entity.augments) ? entity.augments : []) {
    const aug = resolveAugmentEntry(rawAug, hexDb);
    if (!aug) continue;
    equippedAugments.push(aug);
    const sm = aug.statMods || {};
    if (sm.bonusAttackRange) augmentBonusRange += sm.bonusAttackRange;
    if (isMelee && sm.bonusRangeMelee) augmentBonusRange += sm.bonusRangeMelee;
    if (!isMelee && sm.bonusRangeRanged) augmentBonusRange += sm.bonusRangeRanged;
    if (sm.ah) bonus.ah += sm.ah;
    if (sm.critPct) bonus.critPct += sm.critPct;
    if (sm.qHaste) perSpellHaste.Q += sm.qHaste;
    if (sm.wHaste) perSpellHaste.W += sm.wHaste;
    if (sm.eHaste) perSpellHaste.E += sm.eHaste;
    if (sm.rHaste) perSpellHaste.R += sm.rHaste;
  }
  bonus.bonusRange += augmentBonusRange;

  const champKey = meta?.id || entity.champion;
  const aramBalanceAura =
    (entity.applyAramBalance || equippedAugments.length > 0) && hexDb?.aramChampionBalance
      ? hexDb.aramChampionBalance[champKey] || null
      : null;
  if (aramBalanceAura) {
    if (aramBalanceAura.ah) bonus.ah += aramBalanceAura.ah;
    if (aramBalanceAura.asPct) bonus.asPct += aramBalanceAura.asPct;
    if (aramBalanceAura.tenacity) bonus.tenacityPct += aramBalanceAura.tenacity;
  }

  const maxHp = Math.round(base.hp + base.hpPerLevel * gf + bonus.hp);
  const curHp = Math.round((maxHp * Math.max(0, Math.min(100, entity.hpPct ?? 100))) / 100);
  const maxMp = Math.round(base.mp + base.mpPerLevel * gf + bonus.mp);
  const ad = Math.round(base.ad + base.adPerLevel * gf + bonus.ad);
  const ap = Math.round(bonus.ap);
  const armor = Math.round(base.armor + base.armorPerLevel * gf + bonus.armor);
  const mr = Math.round(base.mr + base.mrPerLevel * gf + bonus.mr);

  const levelAsPct = base.attackSpeedPerLevel * gf;
  const attackSpeed = Number((base.attackSpeed * (1 + (levelAsPct + bonus.asPct) / 100)).toFixed(2));

  const rawMs = (base.moveSpeed + bonus.msFlat) * (1 + bonus.msPct / 100);
  const moveSpeed = applyMoveSpeedSoftCaps(rawMs);

  const baseAttackRange = base.attackRange;
  const attackRange = baseAttackRange + bonus.bonusRange;
  // Edge-to-edge basic attack reach from champion's center to target's hitbox perimeter:
  const attackCenterToTargetEdge = attackRange + hitbox;

  const abilityHaste = Math.round(bonus.ah);
  const effectiveHasteFactor = (ah) => Math.max(0.25, 1 + ah / 100);
  const cdrPct = Math.round((1 - 1 / effectiveHasteFactor(abilityHaste)) * 100);

  const ranks = inferSkillRanks(level, entity.skills);
  const spells = (meta?.spells || []).map((sp) => {
    const rk = ranks[sp.key] ?? 0;
    const idx = Math.max(0, Math.min((sp.cd?.length || 1) - 1, (rk > 0 ? rk : 1) - 1));
    const baseCd = sp.cd?.[idx] ?? 0;
    const totalSpellAh = abilityHaste + (perSpellHaste[sp.key] || 0);
    const effectiveCd =
      baseCd > 0 ? Number((baseCd / effectiveHasteFactor(totalSpellAh)).toFixed(1)) : 0;
    const rIdx = Math.max(0, Math.min((sp.range?.length || 1) - 1, (rk > 0 ? rk : 1) - 1));
    const range = sp.range?.[rIdx] ?? 0;
    return {
      key: sp.key,
      id: sp.id,
      name: sp.name,
      rank: rk,
      baseCd,
      effectiveCd,
      range,
    };
  });

  return {
    championId: meta?.id || entity.champion,
    cnName: meta?.name || entity.displayName || entity.champion,
    epithet: meta?.epithet || "",
    roleClass: meta?.roleClass || "diver",
    level,
    hitbox,
    baseAttackRange,
    bonusAttackRange: bonus.bonusRange,
    attackRange,
    attackCenterToTargetEdge,
    threatRange: Math.max(meta?.threatRange || 750, attackRange),
    threatLabel: meta?.threatLabel || `普攻手长(${attackRange})`,
    baseMoveSpeed: Math.round(base.moveSpeed),
    moveSpeed,
    maxHp,
    curHp,
    maxMp,
    ad,
    ap,
    armor,
    mr,
    attackSpeed,
    abilityHaste,
    cdrPct,
    critPct: Math.min(100, Math.round(bonus.critPct)),
    lethality: Math.round(bonus.lethality),
    mpenFlat: Math.round(bonus.mpenFlat),
    tenacityPct: Math.round(bonus.tenacityPct),
    arpenPct: Math.round(bonus.arpenPct),
    mpenPct: Math.round(bonus.mpenPct),
    totalItemGold: bonus.totalGold,
    equippedItems: equippedItems.map((it) => ({
      id: it.id,
      name: it.name,
      gold: it.gold,
      category: it.category,
      sprite: it.sprite,
      summary: it.summary,
      mechanicTags: it.mechanicTags || [],
    })),
    equippedAugments: equippedAugments.map((a) => ({
      id: a.id,
      name: a.name,
      rarity: a.rarity,
      rarityCn: a.rarityCn,
      mechanicTags: a.mechanicTags || [],
      boundItems: a.boundItems || [],
      desc: a.desc,
    })),
    aramBalanceAura,
    spells,
  };
}

/**
 * Exact LoL Edge-to-Edge Basic Attack Hit Check:
 * Center distance <= attacker.attackRange + attacker.hitbox + target.hitbox
 */
export function canBasicAttackReach(attackerStats, ax, ay, targetStats, tx, ty) {
  const centerDist = Math.hypot(tx - ax, ty - ay);
  const maxCenterDist =
    attackerStats.attackRange + (attackerStats.hitbox || 65) + (targetStats?.hitbox || 65);
  return {
    inRange: centerDist <= maxCenterDist,
    centerDist: Math.round(centerDist),
    maxCenterDist: Math.round(maxCenterDist),
    edgeGap: Math.round(centerDist - maxCenterDist),
  };
}
