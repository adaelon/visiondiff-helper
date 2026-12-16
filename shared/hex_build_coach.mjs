/**
 * Deterministic Hex ARAM (`海克斯大乱斗` / Kiwi) Build Synergy, Anti-Synergy & Counter-Build Referee
 * =================================================================================================
 * Evaluates 10-player Hex ARAM replays or custom builds without generic OP.GG dogma:
 *  1) Recognizes augment-warped "cult" synergies (`死亡之环+坚韧+会心治疗`, `砸开那颗蛋+护盾`, `易损+灼烧暴击`, `升级：【装备】`);
 *  2) Catches fatal anti-synergies (`吸血习性 × 狂徒铠甲 / 己方奶妈`, missing bound quest items, ARAM aura headwinds);
 *  3) Audits economy discipline (unspent gold hoarding / uncompleted components in late game);
 *  4) Computes exact armor/MR mitigation multipliers against the actual enemy frontline (`computeChampionCombatStats`)
 *     and supports What-If item/augment swap simulation (`simulateHexBuildSwap`).
 */
import {
  computeChampionCombatStats,
  resolveChampionMeta,
  resolveItemEntry,
  resolveAugmentEntry,
} from "./combat_stats.mjs";

const DEDICATED_HEALER_CHAMPS = new Set([
  "Yuumi",
  "Soraka",
  "Sona",
  "Nami",
  "Milio",
  "Seraphine",
]);

const INHERENT_DRAIN_TANK_CHAMPS = new Set([
  "Aatrox",
  "Vladimir",
  "Swain",
  "DrMundo",
  "Warwick",
  "Briar",
  "Sylas",
  "Illaoi",
  "Zac",
  "Soraka",
]);

const INHERENT_MEGA_SHIELD_CHAMPS = new Set([
  "TahmKench",
  "Shen",
  "Sett",
  "Karma",
  "Lulu",
  "Janna",
  "Nautilus",
  "Blitzcrank",
  "Mordekaiser",
]);

function formatAramAuraSummary(aura) {
  if (!aura) return "无显著增减伤光环 (100% 标准属性)";
  const parts = [];
  if (aura.dmgDealt) parts.push(`造成伤害 ${aura.dmgDealt > 0 ? "+" : ""}${aura.dmgDealt}%`);
  if (aura.dmgTaken) parts.push(`承受伤害 ${aura.dmgTaken > 0 ? "+" : ""}${aura.dmgTaken}%`);
  if (aura.healing) parts.push(`治疗效果 ${aura.healing > 0 ? "+" : ""}${aura.healing}%`);
  if (aura.shielding) parts.push(`护盾强度 ${aura.shielding > 0 ? "+" : ""}${aura.shielding}%`);
  if (aura.ah) parts.push(`技能急速 ${aura.ah > 0 ? "+" : ""}${aura.ah}`);
  if (aura.tenacity) parts.push(`韧性 ${aura.tenacity > 0 ? "+" : ""}${aura.tenacity}%`);
  if (aura.asPct) parts.push(`攻速成长 ${aura.asPct > 0 ? "+" : ""}${aura.asPct}%`);
  return parts.join(" · ") || "标准属性";
}

function collectMechanicSet(entries) {
  const s = new Set();
  for (const e of entries || []) {
    for (const t of e.mechanicTags || []) s.add(t);
  }
  return s;
}

/**
 * Physical / Magical post-mitigation damage ratio in League of Legends:
 *   effectiveResist = max(0, resist * (1 - pctPen/100) - flatPen)
 *   multiplier = 100 / (100 + effectiveResist)
 */
export function computeMitigationMultiplier(resist, pctPen = 0, flatPen = 0) {
  const eff = Math.max(0, resist * (1 - Math.min(75, Math.max(0, pctPen)) / 100) - Math.max(0, flatPen));
  return 100 / (100 + eff);
}

/**
 * Enrich a raw participant record from `.rofl` / LCU / custom input with full combat stats,
 * resolved Chinese items, resolved Chinese augments, and archetype tags.
 */
export function buildParticipantProfile(p, gameData, hexDb) {
  const chMeta = resolveChampionMeta(p.champion, gameData);
  const champId = chMeta?.id || p.champion || "Jax";
  const level = Math.max(1, Math.min(18, Number(p.level || 16)));
  const cs = computeChampionCombatStats(
    {
      champion: champId,
      level,
      items: p.items || [],
      augments: p.augments || [],
      applyAramBalance: true,
    },
    gameData,
    hexDb
  );

  const augTags = collectMechanicSet(cs.equippedAugments);
  const itemTags = collectMechanicSet(cs.equippedItems);

  // Detect dominant damage profile from actual match damage or AD/AP stats
  const physDmg = Number(p.physicalDamageToChampions || 0);
  const magicDmg = Number(p.magicDamageToChampions || 0);
  const trueDmg = Number(p.trueDamageToChampions || 0);
  const totalDmg = Number(p.damageToChampions || physDmg + magicDmg + trueDmg);

  let damageProfile = "mixed";
  if (totalDmg > 0) {
    if (physDmg / totalDmg >= 0.62) damageProfile = "physical";
    else if (magicDmg / totalDmg >= 0.62) damageProfile = "magic";
  } else {
    damageProfile = cs.ap > cs.ad * 0.9 ? "magic" : "physical";
  }

  const hasCircleOfDeath = cs.equippedAugments.some(
    (a) => a.name.includes("死亡之环") || (a.apiName || "").toLowerCase().includes("circleofdeath")
  );
  // Classify player's emergent Hex ARAM Archetype ("流派识别")
  const archetypes = [];
  if (hasCircleOfDeath) {
    archetypes.push("回血转伤电疗流 (死亡之环核心)");
  }
  if (augTags.has("shield_to_damage")) {
    archetypes.push("护盾爆破流 (砸开那颗蛋核心)");
  }
  if (augTags.has("dot_can_crit")) {
    archetypes.push("灼烧暴击流 (易损核心)");
  }
  if (augTags.has("spell_can_crit")) {
    archetypes.push("法术暴击流 (珠光护手核心)");
  }
  if (augTags.has("hp_colossus_synergy") || (itemTags.has("hp_regen_colossus") && cs.maxHp >= 3800)) {
    archetypes.push("叠血巨像铁桶流");
  }
  if (augTags.has("on_hit_as_synergy") && (itemTags.has("on_hit") || cs.attackSpeed >= 1.55)) {
    archetypes.push("高频攻速特效流");
  }
  if (augTags.has("range_sniper")) {
    archetypes.push("超远射程狙击流");
  }
  if (archetypes.length === 0) {
    if (cs.roleClass === "frontline" || cs.maxHp >= 3600) archetypes.push("前排承伤开团位");
    else if (damageProfile === "magic") archetypes.push("法系爆发/消耗位");
    else archetypes.push("物理持续输出/收割位");
  }

  return {
    riotId: p.riotId || cs.cnName,
    team: p.team || "blue",
    win: Boolean(p.win),
    championId: champId,
    cnName: cs.cnName,
    level,
    kda: `${p.kills ?? 0}/${p.deaths ?? 0}/${p.assists ?? 0}`,
    kills: p.kills ?? 0,
    deaths: p.deaths ?? 0,
    assists: p.assists ?? 0,
    goldEarned: p.goldEarned ?? 0,
    goldSpent: p.goldSpent ?? 0,
    unspentGoldAtEnd: p.unspentGoldAtEnd ?? Math.max(0, (p.goldEarned || 0) - (p.goldSpent || 0)),
    longestTimeSpentLivingSec: p.longestTimeSpentLivingSec ?? 0,
    damageToChampions: totalDmg,
    physicalDamageToChampions: physDmg,
    magicDamageToChampions: magicDmg,
    trueDamageToChampions: trueDmg,
    totalHeal: Number(p.totalHeal || 0),
    totalHealOnTeammates: Number(p.totalHealOnTeammates || 0),
    totalShieldedOnTeammates: Number(p.totalShieldedOnTeammates || 0),
    damageTaken: Number(p.damageTaken || 0),
    damageSelfMitigated: Number(p.damageSelfMitigated || 0),
    damageProfile,
    archetypes,
    augTags: Array.from(augTags),
    itemTags: Array.from(itemTags),
    combatStats: cs,
  };
}

/**
 * Evaluate Build Synergy, Anti-Synergies, Counter Coverage & Actionable Swaps for `focus`
 * given `allies` and `enemies` in a Hex ARAM match.
 */
export function auditFocusPlayerBuild(focus, allies, enemies, matchLengthSec = 1200) {
  const cs = focus.combatStats;
  const augTags = new Set(focus.augTags);
  const itemTags = new Set(focus.itemTags);
  const equippedItemNames = cs.equippedItems.map((i) => i.name);

  const synergyHits = [];
  const buildSins = [];
  const counterGaps = [];
  const recommendedSwaps = [];

  let synergyScore = 70;
  let counterScore = 75;

  // 1. Check Item-Bound Upgrade / Quest Augments (`升级：收集者`, `升级：中娅`, `钢化你心`, etc.)
  for (const aug of cs.equippedAugments) {
    if (aug.boundItems && aug.boundItems.length > 0) {
      const matched = aug.boundItems.filter((reqName) =>
        equippedItemNames.some((eqName) => eqName.includes(reqName) || reqName.includes(eqName))
      );
      if (matched.length > 0) {
        synergyScore += 10;
        synergyHits.push({
          rule: "绑定装备海克斯激活",
          detail: `【${aug.name}】已精准配齐核心绑定装【${matched.join("/")}】，被动成长完全解锁。`,
        });
      } else {
        synergyScore -= 22;
        buildSins.push({
          severity: "high",
          rule: "装备绑定海克斯踏空",
          detail: `拿了【${aug.name}】（${aug.desc}），但终盘装备栏未持有【${aug.boundItems.join(" / ")}】，等于白废一个海克斯槽位！`,
        });
      }
    }
  }

  // 2. Check Cult / Multiplicative Positive Synergies
  const hasCircleOfDeath = cs.equippedAugments.some(
    (a) => a.name.includes("死亡之环") || (a.apiName || "").toLowerCase().includes("circleofdeath")
  );
  if (hasCircleOfDeath) {
    const regenSupport = cs.equippedItems.filter(
      (i) => i.mechanicTags.includes("hp_regen_colossus") || i.mechanicTags.includes("heal_shield_power")
    );
    const hasPerseverance = cs.equippedAugments.some((a) => a.name.includes("坚韧") || a.name.includes("会心治疗"));
    if (regenSupport.length >= 2 || hasPerseverance) {
      synergyScore += 18;
      synergyHits.push({
        rule: "S级邪教闭环：回血电疗永动机",
        detail: `【死亡之环】(70%治疗与生命回复转1000码魔法伤害) 联动 ${
          regenSupport.map((i) => `【${i.name}】`).join("+") || "高回血词条"
        }，无需法强装即可边回血边持续电疗全场（本局实测治疗 ${focus.totalHeal} · 魔法伤害 ${focus.magicDamageToChampions}）。`,
      });
    } else {
      synergyScore -= 12;
      buildSins.push({
        severity: "medium",
        rule: "死亡之环缺少回血燃料",
        detail: `拿了棱彩【死亡之环】，但装备未配【狂徒铠甲 / 振奋盔甲 / 歌之权冠】等高频生命回复或治疗放大装，转化率严重浪费。`,
      });
    }
  }

  if (augTags.has("shield_to_damage")) {
    const shieldItems = cs.equippedItems.filter(
      (i) => i.mechanicTags.includes("shield_grant") || i.mechanicTags.includes("heal_shield_power")
    );
    if (shieldItems.length >= 1 || cs.equippedAugments.some((a) => a.mechanicTags.includes("shield_amp"))) {
      synergyScore += 10;
      synergyHits.push({
        rule: "护盾爆破联动成立",
        detail: `护盾转化伤害词条搭配高频护盾/护盾强度装，每次破盾均可稳定炸出额外AOE。`,
      });
    }
  }

  if (augTags.has("dot_can_crit")) {
    const hasDot = itemTags.has("dot_burn");
    const hasCrit = cs.critPct >= 40 || equippedItemNames.includes("无尽之刃");
    if (hasDot && hasCrit) {
      synergyScore += 16;
      synergyHits.push({
        rule: "S级机制乘区：持续灼烧暴击",
        detail: `【易损】配合灼烧装与 ${cs.critPct}% 暴击率，每秒持续跳字均可享受暴击乘区。`,
      });
    } else {
      synergyScore -= 12;
      buildSins.push({
        severity: "medium",
        rule: "易损词条乘区断裂",
        detail: `拿了【易损】（持续伤害与装备效果可暴击），但当前${!hasDot ? "缺少灼烧装（兰德里/黯炎火炬）" : "暴击率过低"}，未能吃满暴击乘区。`,
      });
    }
  }

  // 3. Check `吸血习性` (1346: blocks ally heal & ALL health regeneration!) Fatal Anti-Synergies!
  if (augTags.has("blocks_ally_heal_and_regen")) {
    const deadRegenItems = cs.equippedItems.filter((i) => i.id === "3083"); // 狂徒铠甲
    const deadRegenAugs = cs.equippedAugments.filter((a) => a.name.includes("坚韧"));
    const allyHealers = allies.filter((a) => a.riotId !== focus.riotId && DEDICATED_HEALER_CHAMPS.has(a.championId));

    if (deadRegenItems.length > 0 || deadRegenAugs.length > 0) {
      synergyScore -= 25;
      buildSins.push({
        severity: "critical",
        rule: "致命负联动：吸血习性废掉生命回复",
        detail: `【吸血习性】明确规定“不再获得任何生命回复”，你却同时携带了 ${[
          ...deadRegenItems.map((i) => `【${i.name}】`),
          ...deadRegenAugs.map((a) => `【${a.name}】`),
        ].join("、")}——脱战回血被动直接归零，属于自废一格核心大件！`,
      });
    }
    if (allyHealers.length > 0) {
      synergyScore -= 10;
      buildSins.push({
        severity: "medium",
        rule: "阵容冲突：吸血习性屏蔽己方奶妈",
        detail: `己方阵容有专职治疗辅助【${allyHealers.map((h) => h.cnName).join("/")}】，选择【吸血习性】后你将完全无法吃到队友任何治疗技能！`,
      });
    }
  }

  // 4. Check On-Hit / Per-Attack Stacking Augments vs Attack Speed / Multiplier Items
  const perAttackAugs = cs.equippedAugments.filter(
    (a) =>
      a.mechanicTags.includes("on_hit_as_synergy") ||
      a.name.includes("火上浇油") ||
      a.name.includes("点亮他们")
  );
  if (
    perAttackAugs.length >= 2 ||
    perAttackAugs.some((a) => a.name.includes("火上浇油") || a.name.includes("点亮他们"))
  ) {
    const hasMultiplierOnHit = cs.equippedItems.some((i) =>
      ["3124", "3085", "3091", "3302"].includes(i.id)
    );
    if (hasMultiplierOnHit || cs.attackSpeed >= 1.72) {
      synergyScore += 8;
      synergyHits.push({
        rule: "高频普攻触发器达标",
        detail: `攻速达到 ${cs.attackSpeed}，可高频叠满【${perAttackAugs.map((a) => a.name).join(" / ")}】的普攻触发收益。`,
      });
    } else {
      synergyScore -= 8;
      buildSins.push({
        severity: "low",
        rule: "普攻叠层海克斯攻速偏慢",
        detail: `携带了按攻击次数触发的【${perAttackAugs.map((a) => a.name).join(" / ")}】，但当前攻速仅 ${cs.attackSpeed} 且未出【鬼索的狂暴之刃 / 界弓 / 智慧末刃】双重特效装，叠层速度偏慢。`,
      });
    }
  }

  // 5. Check ARAM Map 12 Champion Balance Aura Headwinds / Tailwinds
  if (cs.aramBalanceAura) {
    const aura = cs.aramBalanceAura;
    if ((aura.healing && aura.healing <= -15) && augTags.has("heal_regen_amp") && !equippedItemNames.includes("振奋盔甲")) {
      synergyScore -= 8;
      buildSins.push({
        severity: "medium",
        rule: "大乱斗英雄治疗削弱逆风",
        detail: `${focus.cnName} 在嚎哭深渊背负【治疗效果 ${aura.healing}%】专属削弱，走回血路线却未补【振奋盔甲 (+25%治疗护盾)】，实际回复打八折。`,
      });
    }
    if (aura.dmgDealt >= 10 && aura.dmgTaken <= -10) {
      synergyHits.push({
        rule: "大乱斗专属数值红利",
        detail: `${focus.cnName} 享有【${formatAramAuraSummary(aura)}】超模光环，半肉/穿甲进场换血性价比极高。`,
      });
    }
  }

  // 6. Check Unfinished Components & Gold Hoarding ("憋钱不死")
  const unfinishedComponents = cs.equippedItems.filter(
    (i) => i.gold <= 1300 && i.category !== "boots" && !["3070", "3112", "3177", "3184", "2051"].includes(i.id)
  );
  if (matchLengthSec >= 840 && unfinishedComponents.length > 0) {
    synergyScore -= 9;
    buildSins.push({
      severity: "medium",
      rule: "决胜团仍卡着低阶散件",
      detail: `对局已进行至 ${Math.round(matchLengthSec / 60)} 分钟，终盘装备栏仍卡着散件【${unfinishedComponents
        .map((i) => `${i.name}(${i.gold}金)`)
        .join("、")}】，关键团战战力未完全兑现。`,
    });
  }
  if (focus.unspentGoldAtEnd >= 1800 || focus.longestTimeSpentLivingSec >= 270) {
    const msgs = [];
    if (focus.unspentGoldAtEnd >= 1800) msgs.push(`结束时兜里揣着 ${focus.unspentGoldAtEnd} 未花金币`);
    if (focus.longestTimeSpentLivingSec >= 270)
      msgs.push(`单命最长存活达 ${Math.floor(focus.longestTimeSpentLivingSec / 60)}分${focus.longestTimeSpentLivingSec % 60}秒未回家补装`);
    buildSins.push({
      severity: "medium",
      rule: "大乱斗憋钱不死隐患",
      detail: `${msgs.join("，")}。海斗不死不能买装，推完兵线后应择机送塔或换命把经济转化为成装战力。`,
    });
  }

  // 7. Enemy Team Monster Scan & Counter-Itemization Audit (Using exact enemy Armor/MR stats!)
  const enemyTanks = enemies
    .filter((e) => e.combatStats.armor >= 145 || e.combatStats.mr >= 130 || e.combatStats.maxHp >= 3500)
    .sort((a, b) => b.combatStats.armor + b.combatStats.mr - (a.combatStats.armor + a.combatStats.mr));

  const enemyHealMonsters = enemies.filter(
    (e) =>
      e.totalHeal >= 16500 ||
      e.augTags.includes("heal_to_damage") ||
      e.augTags.includes("heal_regen_amp") ||
      INHERENT_DRAIN_TANK_CHAMPS.has(e.championId)
  );

  const enemyShieldMonsters = enemies.filter(
    (e) =>
      e.totalShieldedOnTeammates >= 4500 ||
      e.augTags.includes("shield_to_damage") ||
      e.itemTags.includes("shield_grant") ||
      INHERENT_MEGA_SHIELD_CHAMPS.has(e.championId)
  );

  const teamHasAntiHeal = [focus, ...allies].some((p) => p.itemTags.includes("anti_heal"));
  const teamHasAntiShield = [focus, ...allies].some((p) => p.itemTags.includes("anti_shield"));
  const allyAlreadyHasAntiHeal = allies.some(
    (p) => p.riotId !== focus.riotId && p.itemTags.includes("anti_heal")
  );
  const focusHasAntiHeal = itemTags.has("anti_heal");
  const focusHasAntiShield = itemTags.has("anti_shield");
  const focusHasArmorPenPct = itemTags.has("armor_pen_pct") || cs.arpenPct >= 25;
  const focusHasMagicPenPct = itemTags.has("magic_pen_pct") || cs.mpenPct >= 25;
  const isCarryOrBruiserDps =
    focus.damageToChampions >= 16000 || cs.roleClass !== "frontline";

  // 6B. Skill/Summoner Lethality Assassin vs On-Hit BotRK & Stack-Augment Mismatch
  const hasMinionMaster = cs.equippedAugments.some((a) => a.name.includes("仆从大师"));
  const hasKnockThemDown = cs.equippedAugments.some((a) => a.name.includes("将他们放倒"));
  const hasBotrk = cs.equippedItems.some((i) => i.id === "3153");
  const isSkillLethalityAssassin =
    cs.lethality >= 18 || ["Naafiri", "Zed", "Talon", "Qiyana", "Kayn", "Khazix"].includes(focus.championId);

  if (hasKnockThemDown && focus.damageToChampions >= 15000 && focus.magicDamageToChampions < 1800) {
    synergyScore -= 14;
    buildSins.push({
      severity: "high",
      rule: "黄金海克斯【将他们放倒倒倒】叠层踏空",
      detail: `该词条需对同一英雄快速打满 5 层普攻/技能才引爆已损生命魔法伤害，但整局你的总魔法伤害仅 ${focus.magicDamageToChampions}（占比 ${(
        (focus.magicDamageToChampions / Math.max(1, focus.damageToChampions)) *
        100
      ).toFixed(1)}%），爆发拉扯节奏与小狗召唤物无法稳定叠满 5 层，几乎白丢一个黄金海克斯。`,
    });
  }

  if (hasBotrk && (hasMinionMaster || isSkillLethalityAssassin)) {
    synergyScore -= 12;
    buildSins.push({
      severity: "medium",
      rule: "穿甲/召唤物体系误出【破败王者之刃】属性撕裂",
      detail: `你走了穿甲技能流${hasMinionMaster ? " +【仆从大师】(+40%召唤物属性)" : ""}，但花了 3200 金出【破败王者之刃】：召唤物与技能均不触发破败普攻特效，25% 攻速利用率极低，导致 ${focus.goldEarned} 经济仅打出 ${focus.damageToChampions} 伤害。`,
    });
    recommendedSwaps.push({
      replaceItem: "破败王者之刃(3153)",
      replaceItemId: "3153",
      withItem: "黑色切割者(3071)",
      withItemId: "3071",
      mathProof: `纳亚菲利流血+【仆从大师】狗群撕咬 1 秒即可叠满黑切 30% 团队削甲（队友物理位同步受益），且多获 +400 生命值与 +20 技能急速，狗群存活与高频 Q 消耗全面质变${
        allyAlreadyHasAntiHeal && cs.equippedItems.some((i) => i.id === "3033")
          ? "（另：队友已出重伤，你的【凡性的提醒】也可换【赛瑞尔达的怨恨/夜之锋刃】剔除无用暴击）"
          : ""
      }！`,
    });
  }

  // 7A. Tank Shred / % Penetration Audit (Exact Mathematical Referee!)
  if (isCarryOrBruiserDps && enemyTanks.length >= 1) {
    const topTank = enemyTanks[0];
    if (focus.damageProfile === "physical" && topTank.combatStats.armor >= 155 && !focusHasArmorPenPct) {
      const tankArmor = topTank.combatStats.armor;
      const multNow = computeMitigationMultiplier(tankArmor, cs.arpenPct, cs.lethality * 0.85);
      const penItemName =
        enemyHealMonsters.length > 0 && !focusHasAntiHeal ? "凡性的提醒" : "多米尼克领主的致意";
      const penItemId = penItemName === "凡性的提醒" ? "3033" : "3036";
      const exactPenPct = penItemId === "3033" ? 30 : 35;
      const multWithPen = computeMitigationMultiplier(tankArmor, exactPenPct, cs.lethality * 0.85);
      const dmgGainPct = Math.round(((multWithPen - multNow) / multNow) * 1000) / 10;

      counterScore -= 26;
      counterGaps.push({
        severity: "critical",
        rule: "打不动前排根因：0% 护甲穿透撞上铁桶阵",
        detail: `敌方前排【${topTank.cnName}】护甲高达 ${tankArmor}（自减伤 ${topTank.damageSelfMitigated}）${
          enemyTanks.length >= 2 ? `，且敌方共有 ${enemyTanks.length} 名重装前排（${enemyTanks.map((t) => t.cnName).join("+")}）` : ""
        }。你本局物理伤害占比极高（${focus.physicalDamageToChampions}），但 6 格装备 **0% 百分比护甲穿透**，每次物理攻击被减免 ${Math.round(
          (1 - multNow) * 1000
        ) / 10}%！`,
      });

      const replaceTarget =
        unfinishedComponents[0] ||
        cs.equippedItems.find((i) => ["6673", "6333", "3072"].includes(i.id)) ||
        cs.equippedItems[cs.equippedItems.length - 1];

      recommendedSwaps.push({
        replaceItem: replaceTarget ? `${replaceTarget.name}(${replaceTarget.id})` : "第6格散件/防御装",
        replaceItemId: replaceTarget?.id || null,
        withItem: `${penItemName}(${penItemId})`,
        withItemId: penItemId,
        mathProof: `对 ${tankArmor} 护甲的【${topTank.cnName}】，单次物理有效穿透率从 ${Math.round(
          multNow * 1000
        ) / 10}% 提升至 ${Math.round(multWithPen * 1000) / 10}%（**对前排实际物理伤害直接提升 +${dmgGainPct}%**${
          penItemId === "3033" ? "，且顺带挂上 40% 重伤" : ""
        }）！`,
      });
    } else if (focus.damageProfile === "magic" && topTank.combatStats.mr >= 135 && !focusHasMagicPenPct) {
      const tankMr = topTank.combatStats.mr;
      const multNow = computeMitigationMultiplier(tankMr, cs.mpenPct, cs.mpenFlat);
      const multWithVoid = computeMitigationMultiplier(tankMr, 40, cs.mpenFlat);
      const dmgGainPct = Math.round(((multWithVoid - multNow) / multNow) * 1000) / 10;

      counterScore -= 22;
      counterGaps.push({
        severity: "high",
        rule: "法系缺少百分比法穿",
        detail: `敌方【${topTank.cnName}】魔抗达 ${tankMr}，你未出【虚空之杖(40%法穿) / 掘墓者】，法术伤害被减免 ${Math.round(
          (1 - multNow) * 100
        )}%。`,
      });
      const replaceTarget = unfinishedComponents[0] || cs.equippedItems[cs.equippedItems.length - 1];
      recommendedSwaps.push({
        replaceItem: replaceTarget ? `${replaceTarget.name}(${replaceTarget.id})` : "第6格装备",
        replaceItemId: replaceTarget?.id || null,
        withItem: "虚空之杖(3135)",
        withItemId: "3135",
        mathProof: `对 ${tankMr} 魔抗前排的实际法术有效伤害直接提升 **+${dmgGainPct}%**！`,
      });
    } else if (focusHasArmorPenPct || focusHasMagicPenPct) {
      counterScore += 10;
      synergyHits.push({
        rule: "前排穿透针对到位",
        detail: `面对敌方前排【${topTank.cnName}】，已及时配备百分比穿透装，未出现刮痧脱节。`,
      });
    }
  }

  // 7B. Anti-Heal Audit
  if (enemyHealMonsters.length > 0) {
    const topHealer = [...enemyHealMonsters].sort((a, b) => b.totalHeal - a.totalHeal)[0];
    if (!teamHasAntiHeal) {
      counterScore -= 18;
      counterGaps.push({
        severity: "high",
        rule: "全队 0 重伤放任敌方回血怪",
        detail: `敌方【${topHealer.cnName}】拥有强回血体系（治疗量 ${topHealer.totalHeal}，海克斯：${topHealer.combatStats.equippedAugments
          .map((a) => a.name)
          .join("/")}），但你们全队 5 人 **0 件重伤装**！`,
      });
    } else if (focusHasAntiHeal) {
      counterScore += 8;
      synergyHits.push({
        rule: "重伤克制覆盖",
        detail: `已配备重伤装备压制敌方【${topHealer.cnName}】（治疗量 ${topHealer.totalHeal}）的回复链。`,
      });
    }
  }

  // 7C. Anti-Shield Audit (`巨蛇之牙 6695`)
  if (
    enemyShieldMonsters.length >= 2 &&
    focus.damageProfile === "physical" &&
    !teamHasAntiShield &&
    (cs.lethality >= 15 || cs.roleClass !== "frontline")
  ) {
    counterScore -= 10;
    counterGaps.push({
      severity: "medium",
      rule: "敌方多护盾体系未出巨蛇之牙",
      detail: `敌方存在多名护盾英雄/护盾装备（${enemyShieldMonsters
        .slice(0, 3)
        .map((e) => e.cnName)
        .join("、")}），物理输出位补出【巨蛇之牙(6695)】可瞬间削减 50%/35% 巨盾厚度。`,
    });
  }

  synergyScore = Math.max(15, Math.min(100, synergyScore));
  counterScore = Math.max(15, Math.min(100, counterScore));

  return {
    synergyScore,
    counterScore,
    overallGrade:
      (synergyScore + counterScore) / 2 >= 86
        ? "S"
        : (synergyScore + counterScore) / 2 >= 74
        ? "A"
        : (synergyScore + counterScore) / 2 >= 58
        ? "B"
        : "C",
    aramAuraSummary: formatAramAuraSummary(cs.aramBalanceAura),
    synergyHits,
    buildSins,
    counterGaps,
    recommendedSwaps,
  };
}

/**
 * Full 10-player Hex ARAM Match Build & Counter-Build Analysis.
 */
export function analyzeHexBuildMatch(matchSummary, focusQuery, gameData, hexDb) {
  const profiles = (matchSummary.participants || []).map((p) =>
    buildParticipantProfile(p, gameData, hexDb)
  );
  if (profiles.length === 0) {
    throw new Error("对局中没有找到任何玩家数据。");
  }

  // Locate focus player: by exact/partial Riot ID, Chinese/English champion name, or default to 'DemoSummoner' / P1
  let focus = null;
  if (focusQuery) {
    const q = String(focusQuery).trim().toLowerCase();
    focus =
      profiles.find(
        (p) =>
          p.riotId.toLowerCase() === q ||
          p.championId.toLowerCase() === q ||
          p.cnName.toLowerCase() === q
      ) ||
      profiles.find(
        (p) =>
          p.riotId.toLowerCase().includes(q) ||
          p.cnName.toLowerCase().includes(q) ||
          p.championId.toLowerCase().includes(q)
      );
  }
  if (!focus) {
    focus =
      profiles.find((p) => p.riotId.includes("DemoSummoner")) ||
      profiles[0];
  }

  const allies = profiles.filter((p) => p.team === focus.team);
  const enemies = profiles.filter((p) => p.team !== focus.team);
  const matchLenSec = matchSummary.gameLengthSec || 1200;

  const focusAudit = auditFocusPlayerBuild(focus, allies, enemies, matchLenSec);

  // Rank enemy threats so coach immediately points out who became the raid boss on the enemy bridge!
  const enemyRaidBosses = [...enemies]
    .sort(
      (a, b) =>
        b.damageToChampions + b.totalHeal * 0.7 + b.damageSelfMitigated * 0.6 -
        (a.damageToChampions + a.totalHeal * 0.7 + a.damageSelfMitigated * 0.6)
    )
    .slice(0, 3)
    .map((e) => ({
      riotId: e.riotId,
      champion: `${e.cnName} (${e.championId})`,
      kda: e.kda,
      archetypes: e.archetypes,
      augments: e.combatStats.equippedAugments.map((a) => `[${a.rarityCn}]${a.name}`),
      items: e.combatStats.equippedItems.map((i) => i.name),
      stats: {
        maxHp: e.combatStats.maxHp,
        armor: e.combatStats.armor,
        mr: e.combatStats.mr,
        damageToChampions: e.damageToChampions,
        totalHeal: e.totalHeal,
        damageSelfMitigated: e.damageSelfMitigated,
      },
    }));

  return {
    matchMeta: {
      fileName: matchSummary.fileName || "custom_hex_aram",
      gameMode: matchSummary.gameMode || "HEX_ARAM",
      gameVersion: matchSummary.gameVersion || "16.x",
      durationClock: `${Math.floor(matchLenSec / 60)}:${String(matchLenSec % 60).padStart(2, "0")}`,
      result: focus.win ? "胜利 (WIN)" : "落败 (LOSS)",
    },
    focusPlayer: {
      riotId: focus.riotId,
      champion: `${focus.cnName} (${focus.championId})`,
      team: focus.team,
      kda: focus.kda,
      damageProfile: focus.damageProfile,
      archetypes: focus.archetypes,
      aramBalanceAura: focusAudit.aramAuraSummary,
      augments: focus.combatStats.equippedAugments.map((a) => ({
        id: a.id,
        rarity: a.rarityCn,
        name: a.name,
        desc: a.desc,
      })),
      items: focus.combatStats.equippedItems.map((i) => ({
        id: i.id,
        name: i.name,
        gold: i.gold,
        summary: i.summary,
      })),
      computedStats: {
        maxHp: focus.combatStats.maxHp,
        ad: focus.combatStats.ad,
        ap: focus.combatStats.ap,
        armor: focus.combatStats.armor,
        mr: focus.combatStats.mr,
        attackSpeed: focus.combatStats.attackSpeed,
        attackRange: focus.combatStats.attackRange,
        critPct: focus.combatStats.critPct,
        arpenPct: focus.combatStats.arpenPct,
        mpenPct: focus.combatStats.mpenPct,
        lethality: focus.combatStats.lethality,
        abilityHaste: focus.combatStats.abilityHaste,
      },
      matchLedger: {
        damageToChampions: focus.damageToChampions,
        physicalDamage: focus.physicalDamageToChampions,
        magicDamage: focus.magicDamageToChampions,
        trueDamage: focus.trueDamageToChampions,
        totalHeal: focus.totalHeal,
        damageTaken: focus.damageTaken,
        damageSelfMitigated: focus.damageSelfMitigated,
        goldEarned: focus.goldEarned,
        goldSpent: focus.goldSpent,
        unspentGoldAtEnd: focus.unspentGoldAtEnd,
        longestTimeSpentLivingSec: focus.longestTimeSpentLivingSec,
      },
    },
    buildAudit: focusAudit,
    enemyRaidBosses,
    allPlayersOverview: profiles.map((p) => ({
      team: p.team,
      riotId: p.riotId,
      champion: p.cnName,
      kda: p.kda,
      archetype: p.archetypes[0],
      augments: p.combatStats.equippedAugments.map((a) => `${a.name}(${a.rarityCn})`),
      items: p.combatStats.equippedItems.map((i) => i.name),
      dmg: p.damageToChampions,
      heal: p.totalHeal,
      mitigated: p.damageSelfMitigated,
    })),
  };
}

/**
 * Simulate swapping items (or augments) on the focus player against the exact same 5 enemies
 * and compute the exact mathematical delta in Synergy Score, Counter Score, and Post-Mitigation Tank Shred!
 */
export function simulateHexBuildSwap(matchSummary, opts, gameData, hexDb) {
  const beforeReport = analyzeHexBuildMatch(matchSummary, opts.focusQuery, gameData, hexDb);
  const rawParticipants = matchSummary.participants || [];
  const focusIdx = rawParticipants.findIndex(
    (p) =>
      (p.riotId || "") === beforeReport.focusPlayer.riotId &&
      beforeReport.focusPlayer.champion.includes(p.champion)
  );
  const baseRaw =
    focusIdx >= 0
      ? rawParticipants[focusIdx]
      : rawParticipants.find((p) => (p.riotId || "") === beforeReport.focusPlayer.riotId) ||
        rawParticipants[0];

  // Resolve new items list
  let nextItemIds = [...(baseRaw.items || [])];
  if (Array.isArray(opts.newItems) && opts.newItems.length > 0) {
    nextItemIds = opts.newItems
      .map((x) => resolveItemEntry(x, gameData)?.id)
      .filter(Boolean)
      .slice(0, 6);
  } else if (Array.isArray(opts.swaps)) {
    for (const sw of opts.swaps) {
      const fromIt = resolveItemEntry(sw.remove, gameData);
      const toIt = resolveItemEntry(sw.add, gameData);
      if (!toIt) continue;
      const pos = fromIt ? nextItemIds.findIndex((id) => id === fromIt.id || id.endsWith(fromIt.id)) : -1;
      if (pos >= 0) nextItemIds[pos] = toIt.id;
      else if (nextItemIds.length < 6) nextItemIds.push(toIt.id);
      else nextItemIds[nextItemIds.length - 1] = toIt.id;
    }
  }

  let nextAugIds = [...(baseRaw.augments || [])];
  if (Array.isArray(opts.newAugments) && opts.newAugments.length > 0) {
    nextAugIds = opts.newAugments
      .map((x) => resolveAugmentEntry(x, hexDb)?.id)
      .filter(Boolean)
      .slice(0, 6);
  }

  const clonedParticipants = rawParticipants.map((p) =>
    p === baseRaw ? { ...p, items: nextItemIds, augments: nextAugIds, unspentGoldAtEnd: 0 } : p
  );
  const afterReport = analyzeHexBuildMatch(
    { ...matchSummary, participants: clonedParticipants },
    beforeReport.focusPlayer.riotId,
    gameData,
    hexDb
  );

  // Compute exact Tank-Shred Multiplier Delta against the tankiest enemy frontline!
  const enemies = rawParticipants
    .filter((p) => p.team !== baseRaw.team)
    .map((p) => buildParticipantProfile(p, gameData, hexDb));
  const topTank = [...enemies].sort(
    (a, b) =>
      b.combatStats.armor + b.combatStats.mr - (a.combatStats.armor + a.combatStats.mr)
  )[0];

  let vsTopTankDelta = null;
  if (topTank) {
    const isMagic = beforeReport.focusPlayer.damageProfile === "magic";
    const bStats = beforeReport.focusPlayer.computedStats;
    const aStats = afterReport.focusPlayer.computedStats;
    const resist = isMagic ? topTank.combatStats.mr : topTank.combatStats.armor;
    const multBefore = isMagic
      ? computeMitigationMultiplier(resist, bStats.mpenPct, 0)
      : computeMitigationMultiplier(resist, bStats.arpenPct, bStats.lethality * 0.85);
    const multAfter = isMagic
      ? computeMitigationMultiplier(resist, aStats.mpenPct, 0)
      : computeMitigationMultiplier(resist, aStats.arpenPct, aStats.lethality * 0.85);
    const relativeGainPct = Number((((multAfter - multBefore) / multBefore) * 100).toFixed(1));

    vsTopTankDelta = {
      targetEnemy: `${topTank.cnName} (护甲 ${topTank.combatStats.armor} / 魔抗 ${topTank.combatStats.mr} / 生命 ${topTank.combatStats.maxHp})`,
      damageType: isMagic ? "魔法伤害穿透率" : "物理伤害穿透率",
      postMitigationPctBefore: Number((multBefore * 100).toFixed(1)),
      postMitigationPctAfter: Number((multAfter * 100).toFixed(1)),
      effectiveDamageGainPct: relativeGainPct,
    };
  }

  return {
    champion: beforeReport.focusPlayer.champion,
    itemsBefore: beforeReport.focusPlayer.items.map((i) => i.name),
    itemsAfter: afterReport.focusPlayer.items.map((i) => i.name),
    augmentsAfter: afterReport.focusPlayer.augments.map((a) => `[${a.rarity}]${a.name}`),
    gradeDelta: `${beforeReport.buildAudit.overallGrade} -> ${afterReport.buildAudit.overallGrade}`,
    synergyScoreDelta: `${beforeReport.buildAudit.synergyScore} -> ${afterReport.buildAudit.synergyScore}`,
    counterScoreDelta: `${beforeReport.buildAudit.counterScore} -> ${afterReport.buildAudit.counterScore}`,
    statsBefore: beforeReport.focusPlayer.computedStats,
    statsAfter: afterReport.focusPlayer.computedStats,
    vsTopTankDelta,
    remainingIssues: [...afterReport.buildAudit.buildSins, ...afterReport.buildAudit.counterGaps],
  };
}

/**
 * Isomorphic helper shared by Browser (pure static mode) and Node (`/api/hex-audit`)
 * to build a normalized Hex ARAM match audit input from active scenario + entities.
 */
export function buildSyntheticHexMatchFromScenario(sc, entities, timeSec, mergedOverrides = {}) {
  const champs = (entities || []).filter((e) => e.kind === "champion");
  return {
    fileName: sc.id,
    gameMode: sc.gameMode || "HEX_ARAM",
    gameLengthSec: Math.max(timeSec, sc.endTime || 900),
    participants: champs.map((c) => {
      const baseEnt = (sc.entities || []).find((x) => x.id === c.id) || c;
      const led = c.combatLedger || baseEnt.combatLedger || {};
      const lo = (mergedOverrides.loadouts || {})[c.id] || {};
      const fullAugs = Array.isArray(lo.augments)
        ? lo.augments
        : baseEnt.augments?.length
        ? baseEnt.augments
        : c.augments || [];
      const fullItems = Array.isArray(lo.items)
        ? lo.items
        : timeSec < (sc.endTime || 900) * 0.5 && baseEnt.items?.length > (c.items?.length || 0)
        ? baseEnt.items
        : c.items || [];
      return {
        entityId: c.id,
        riotId: c.displayName || c.champion,
        champion: c.champion,
        team: c.team,
        win: Boolean(baseEnt.win),
        level: Math.max(c.level || 16, baseEnt.level || 16),
        kills: baseEnt.kills ?? 0,
        deaths: baseEnt.deaths ?? 0,
        assists: baseEnt.assists ?? 0,
        items: fullItems,
        augments: fullAugs,
        ...led,
      };
    }),
  };
}
