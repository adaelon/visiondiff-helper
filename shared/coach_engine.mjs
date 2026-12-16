import {
  computeBattlefieldVision,
  estimateTravelSeconds,
  hasDirectVision,
  analyzeTacticalPositioning,
} from "./vision_core.mjs";
import { formatGameClock } from "./scenarios.mjs";

/**
 * Build strictly fog-isolated Opponent POV Ledger:
 * NEVER exposes friendly entities where `seenByEnemy === false`.
 */
export function buildEnemyPovLedger(
  terrain,
  visionSnap,
  focusTeam,
  focusPlayer,
  enemyJungler,
  campClears = [],
  activeUnlocatedWards = []
) {
  const enemyTeam = focusTeam === "blue" ? "red" : "blue";
  const friendlyUnits = visionSnap.entities.filter((e) => !e.isDead && e.team === focusTeam);

  const visibleToEnemy = friendlyUnits.filter((e) => e.seenByEnemy);
  const hiddenFromEnemy = friendlyUnits.filter(
    (e) => !e.seenByEnemy && (e.kind === "champion" || e.kind === "stealth_ward")
  );

  const focusSeen = Boolean(focusPlayer?.seenByEnemy);
  const visibleSignals = [];
  const enemyUnlocated = (activeUnlocatedWards || []).filter((w) => w.team === enemyTeam);
  let nearbyUnlocatedEnemyWard = null;
  let nearbyCandidateSpot = null;
  if (focusPlayer && enemyUnlocated.length > 0) {
    for (const w of enemyUnlocated) {
      for (const c of w.candidates || []) {
        if (Math.hypot(c.x - focusPlayer.x, c.y - focusPlayer.y) <= 1500) {
          nearbyUnlocatedEnemyWard = w;
          nearbyCandidateSpot = c;
          break;
        }
      }
      if (nearbyUnlocatedEnemyWard) break;
    }
  }

  if (campClears && campClears.length > 0) {
    const recent = campClears[campClears.length - 1];
    visibleSignals.push(
      `刷野节奏账单：${enemyJungler?.displayName || "敌方打野"} 刚在 ${formatGameClock(
        recent.time
      )} 清完【${recent.camp}】（累计 ${recent.cs} 补刀，每组野 +4 CS 铁证），正处于刷完半区的出招空窗。`
    );
  }

  if (focusPlayer) {
    const riverProgress =
      focusTeam === "blue"
        ? Math.round(((focusPlayer.x + (15000 - focusPlayer.y) * 0.25) / 6000) * 100)
        : 50;
    if (focusSeen) {
      visibleSignals.push(
        `目标暴露：${focusPlayer.displayName} 在敌方真实视野内完全暴露（坐标 ${Math.round(
          focusPlayer.x
        )}, ${Math.round(focusPlayer.y)}，当前血量 ${focusPlayer.hpPct ?? 100}%${
          focusPlayer.flashReady === false ? "，且无闪现" : ""
        }）。`
      );
    } else if (nearbyUnlocatedEnemyWard && nearbyCandidateSpot) {
      visibleSignals.push(
        `⚠ 未定位敌眼暴露风险：${nearbyUnlocatedEnemyWard.creatorName} 在 ${formatGameClock(
          nearbyUnlocatedEnemyWard.spawnTime
        )} 插下 1 颗【${nearbyUnlocatedEnemyWard.wardLabel}】（剩余 ${
          nearbyUnlocatedEnemyWard.remainingSec ?? Math.max(0, nearbyUnlocatedEnemyWard.expireTime - nearbyUnlocatedEnemyWard.spawnTime)
        }s，官方接口隐去坐标），其可达落点包含你身旁的【${
          nearbyCandidateSpot.label
        }】，切勿当成绝对盲区，可在沙盘点选候选点落位复核。`
      );
    } else {
      visibleSignals.push(
        `目标隐蔽：${focusPlayer.displayName} 当前处于敌方迷雾/草丛盲区内，敌方视角无法锁定你的精确落位。`
      );
    }
    if (focusTeam === "blue" && focusPlayer.role === "TOP" && focusPlayer.x > 2950 && focusPlayer.y > 13050) {
      visibleSignals.push("兵线诱因：蓝方兵线压进红方上一塔前，退回蓝方一塔路线长达 3300+ 码。");
    }
  }

  // Check if allied mid or jungler is visible to enemy far away or pinned
  for (const ally of visibleToEnemy) {
    if (ally.id === focusPlayer?.id || ally.kind !== "champion") continue;
    visibleSignals.push(
      `敌方可见友军动向：${ally.displayName} 在 (${Math.round(ally.x)}, ${Math.round(
        ally.y
      )}) 露头（血量 ${ally.hpPct ?? 100}%），敌方可确认其无法及时反蹲支援。`
    );
  }

  // Check jammed friendly wards (enemy control ward knows it disabled a ward!)
  const jammedWards = friendlyUnits.filter((e) => e.isJammed);
  if (jammedWards.length > 0) {
    visibleSignals.push(
      `反视野确认：敌方控制守卫（真眼）已致盲我方 ${jammedWards.length} 颗假眼，敌方打野明确知道该绕后通道对你方是全黑的。`
    );
  }

  let opponentDecisionSummary = "";
  const isEarlyRouting = campClears && campClears.length > 0;
  if (!focusSeen && nearbyUnlocatedEnemyWard && nearbyCandidateSpot) {
    opponentDecisionSummary = `敌方场上存在未定位活眼（${formatGameClock(
      nearbyUnlocatedEnemyWard.spawnTime
    )} ${nearbyUnlocatedEnemyWard.creatorName}·${nearbyUnlocatedEnemyWard.wardLabel}），可达范围覆盖【${
      nearbyCandidateSpot.label
    }】；若该眼落在你身旁，敌方已掌握你的动向。`;
  } else if (!focusSeen) {
    opponentDecisionSummary =
      "在敌方盲视野视角下，你已脱离其可见范围且无确定先手角度；敌方继续盲冲的期望收益低于转控河道资源/回城。";
  } else if (jammedWards.length > 0) {
    opponentDecisionSummary = isEarlyRouting
      ? "敌方视角同时满足【刚刷完半区有空窗 + 你暴露在压深位置 + 绕后草丛已被真眼排黑 + 邻路无反蹲威胁】四项诱因，必然发起绕后包夹。"
      : "敌方视角下，控制守卫已封死正面河道视野，且看到你方C位无闪现暴露在窄口、侧翼突进位处于你方迷雾盲区，具备极高胜率的口袋阵先手条件。";
  } else {
    opponentDecisionSummary =
      "敌方可见你方站位靠前，但是否能抓成取决于其切入通道是否提前踩中你方未致盲的预警视野。";
  }

  return {
    enemyTeam,
    isFocusPlayerVisibleToEnemy: focusSeen,
    hasNearbyUnlocatedEnemyWardRisk: Boolean(nearbyUnlocatedEnemyWard),
    unlocatedEnemyWardCount: enemyUnlocated.length,
    visibleToEnemyIds: visibleToEnemy.map((e) => e.id),
    // Count only — hidden coordinates are strictly withheld from opponent prompt!
    hiddenFromEnemyCount: hiddenFromEnemy.length,
    hiddenFromEnemyIdsForAudit: hiddenFromEnemy.map((e) => e.id),
    visibleSignals,
    opponentDecisionSummary,
  };
}

/**
 * Deterministic Physics & Line-of-Sight Early-Warning Referee:
 * Computes exact retreat time vs enemy approach detection & intercept time.
 */
export function computePhysicsReferee(terrain, visionSnap, focusTeam, focusPlayer, enemyJungler) {
  const friendlyUnits = visionSnap.entities.filter((e) => !e.isDead && e.team === focusTeam);
  const jammedFriendlyWards = friendlyUnits.filter((e) => e.isJammed).length;
  const blueCoveragePct = Number((visionSnap.blue.mapCoverage * 100).toFixed(1));
  const redCoveragePct = Number((visionSnap.red.mapCoverage * 100).toFixed(1));

  if (!focusPlayer || !enemyJungler) {
    return {
      retreatSec: 0,
      interceptSec: 10,
      earlyDetectionDist: 0,
      safetyMarginSec: 10,
      jammedFriendlyWards,
      blueCoveragePct,
      redCoveragePct,
    };
  }

  const defaultAnchor =
    focusTeam === "blue"
      ? { x: 1450, y: 10550, label: "蓝方安全塔线" }
      : { x: 10680, y: 6250, label: "红方野区宽口安全线" };
  const anchor = focusPlayer.escapeAnchor || defaultAnchor;

  const baseRetreatSec = estimateTravelSeconds(
    terrain,
    focusPlayer.x,
    focusPlayer.y,
    anchor.x,
    anchor.y,
    focusPlayer.moveSpeed || 345
  );
  const noFlashPenalty = focusPlayer.flashReady === false ? 0.85 : 0;
  const retreatSec = Number((baseRetreatSec + noFlashPenalty).toFixed(2));

  // Cut-off point lies 38% along player's retreat vector toward safety anchor
  const cutX = focusPlayer.x * 0.62 + anchor.x * 0.38;
  const cutY = focusPlayer.y * 0.62 + anchor.y * 0.38;

  // Sample enemy jungler's gank approach segment (jg -> cutPoint) to find the FIRST point
  // spotted by any active, unjammed friendly observer (ward/champion/minion/turret)!
  const activeObservers = friendlyUnits.filter((u) => (u.effectiveVisionRadius ?? 0) > 150);
  const samples = 16;
  let detectedAtFraction = null;

  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const sx = enemyJungler.x + (cutX - enemyJungler.x) * u;
    const sy = enemyJungler.y + (cutY - enemyJungler.y) * u;
    const spotted = activeObservers.some((obs) =>
      hasDirectVision(terrain, obs.x, obs.y, sx, sy, obs.effectiveVisionRadius)
    );
    if (spotted) {
      detectedAtFraction = u;
      break;
    }
  }

  let effectiveDetectX = cutX;
  let effectiveDetectY = cutY;
  if (detectedAtFraction !== null) {
    effectiveDetectX = enemyJungler.x + (cutX - enemyJungler.x) * detectedAtFraction;
    effectiveDetectY = enemyJungler.y + (cutY - enemyJungler.y) * detectedAtFraction;
  }

  const earlyDetectionDist = Math.round(Math.hypot(effectiveDetectX - cutX, effectiveDetectY - cutY));
  // Player can only react once enemy threat enters friendly vision!
  const remainingThreatTravelSec =
    detectedAtFraction === null
      ? 1.8
      : Math.max(
          1.8,
          estimateTravelSeconds(
            terrain,
            effectiveDetectX,
            effectiveDetectY,
            cutX,
            cutY,
            enemyJungler.moveSpeed || 355
          )
        );

  const interceptSec = Number(remainingThreatTravelSec.toFixed(2));
  const safetyMarginSec = Number((interceptSec - retreatSec).toFixed(2));

  return {
    retreatSec,
    interceptSec,
    earlyDetectionDist,
     junglerCurrentlySpotted: Boolean(enemyJungler.seenByEnemy),
    safetyMarginSec,
    jammedFriendlyWards,
    blueCoveragePct,
    redCoveragePct,
    escapeAnchor: anchor,
  };
}

/**
 * Evaluate candidate counterfactual (recommended retreat spot + unjammed ward placement)
 * using the exact same raycasting & physics referee to guarantee the suggestion actually works!
 */
function synthesizeVerifiedCounterfactual(terrain, rawEntities, focusTeam, focusPlayer, enemyJungler, referee) {
  if (!focusPlayer || !enemyJungler) return null;
  if (referee.safetyMarginSec >= 1.5) {
    return null; // Already safe — clear ghost overlay so canvas shows clean resolved state
  }

  const anchor = referee.escapeAnchor;
  // Candidate retreat positions along lane/jungle corridor (from moderate pullback to safer tower-side pocket)
  const retreatCandidates =
    focusPlayer.role === "TOP" || focusPlayer.y > 9500
      ? [
          { x: 2050, y: 12180 },
          { x: 1720, y: 11520 },
          { x: Math.round(focusPlayer.x * 0.25 + anchor.x * 0.75), y: Math.round(focusPlayer.y * 0.25 + anchor.y * 0.75) },
        ]
      : [
          { x: Math.round(focusPlayer.x * 0.42 + anchor.x * 0.58), y: Math.round(focusPlayer.y * 0.42 + anchor.y * 0.58) },
          { x: Math.round(focusPlayer.x * 0.22 + anchor.x * 0.78), y: Math.round(focusPlayer.y * 0.22 + anchor.y * 0.78) },
        ];

  // Pick candidate defensive ward spots along river/flank corridor that will NOT be jammed by existing enemy control wards!
  const candidateWards =
    focusPlayer.role === "TOP" || focusPlayer.y > 9500
      ? [
          { x: 3580, y: 11750, kind: "stealth_ward", label: "上河道口防绕后眼 (避开三角草真眼900码圈)" },
          { x: 3242, y: 10898, kind: "stealth_ward", label: "上路河道长草预警眼" },
          { x: 5249, y: 9138, kind: "stealth_ward", label: "上河道像素草深眼" },
        ]
      : [
          { x: 8731, y: 4739, kind: "control_ward", label: "龙坑背侧草丛反蹲真眼" },
          { x: 9503, y: 5604, kind: "control_ward", label: "河道像素草争夺真眼" },
          { x: 9020, y: 5050, kind: "stealth_ward", label: "龙坑侧翼入口眼" },
        ];

  let bestPlan = null;
  for (const rawMove of retreatCandidates) {
    const snappedMove = terrain.resolveObserverOrigin(rawMove.x, rawMove.y, 10);
    for (const cand of candidateWards) {
      const testEntities = rawEntities.map((e) =>
        e.id === focusPlayer.id ? { ...e, x: snappedMove.x, y: snappedMove.y } : e
      );
      const wardId = "__cf_test_ward__";
      testEntities.push({
        id: wardId,
        kind: cand.kind,
        team: focusTeam,
        x: cand.x,
        y: cand.y,
      });

      const testSnap = computeBattlefieldVision(terrain, testEntities, { numRays: 120, contourRes: 128 });
      const addedWard = testSnap.entities.find((e) => e.id === wardId);
      if (addedWard?.isJammed) continue; // Reject wards that would get blinded by an enemy Control Ward!

      const modFocus = testSnap.entities.find((e) => e.id === focusPlayer.id);
      const modJg = testSnap.entities.find((e) => e.id === enemyJungler.id);
      const testRef = computePhysicsReferee(terrain, testSnap, focusTeam, modFocus, modJg);

      if (!bestPlan || testRef.safetyMarginSec > bestPlan.projectedMarginSec) {
        bestPlan = {
          move: snappedMove,
          ward: { ...cand, team: focusTeam },
          projectedMarginSec: testRef.safetyMarginSec,
          projectedRetreatSec: testRef.retreatSec,
          projectedInterceptSec: testRef.interceptSec,
        };
      }
    }
    // Prefer the least passive retreat that already achieves >= +1.8s safe margin
    if (bestPlan && bestPlan.projectedMarginSec >= 1.8) break;
  }

  if (!bestPlan) return null;
  const snappedMove = bestPlan.move;

  return {
    recommendedMove: {
      entityId: focusPlayer.id,
      fromX: Math.round(focusPlayer.x),
      fromY: Math.round(focusPlayer.y),
      toX: Math.round(snappedMove.x),
      toY: Math.round(snappedMove.y),
      label: `退至安全拉扯位 (${Math.round(snappedMove.x)}, ${Math.round(snappedMove.y)})`,
    },
    recommendedWard: bestPlan.ward,
    projectedMarginSec: bestPlan.projectedMarginSec,
    summary: `经沙盘射线与移速验算：将【${focusPlayer.displayName}】后撤至 (${Math.round(
      snappedMove.x
    )}, ${Math.round(snappedMove.y)}) 并在【${
      bestPlan.ward.label
    }】落眼（避开敌方真眼致盲区），撤退耗时降至 ${bestPlan.projectedRetreatSec.toFixed(
      1
    )}s，预警截击窗口扩至 ${bestPlan.projectedInterceptSec.toFixed(1)}s，逃生净余量将从 ${
      referee.safetyMarginSec >= 0 ? "+" : ""
    }${referee.safetyMarginSec.toFixed(1)}s 提升至 ${
      bestPlan.projectedMarginSec >= 0 ? "+" : ""
    }${bestPlan.projectedMarginSec.toFixed(1)}s。`,
  };
}

/**
 * Evaluate distilled coaching Skill checklist against current physical & vision facts.
 */
function evaluateDistilledSkill(skillsMap = new Map(), currentTime, referee, pov, focusPlayer, enemyJungler) {
  const isEarlyGank = currentTime <= 600;
  const skill =
    (isEarlyGank ? skillsMap.get("jungle_gank_routing") : skillsMap.get("river_vision_control")) ||
    Array.from(skillsMap.values())[0];

  const checks = [];
  if (isEarlyGank) {
    checks.push({
      rule: "检查项 1 · 识别 +4 补刀半区刷完时间窗 (03:10–03:30)",
      passed: referee.junglerCurrentlySpotted || referee.safetyMarginSec >= 1.2,
      evidence: referee.junglerCurrentlySpotted
        ? `已在视野内锁定 ${enemyJungler?.displayName || "敌方打野"} 动向。`
        : `${enemyJungler?.displayName || "敌方打野"} 已达 ${enemyJungler?.cs ?? 20} CS（5组野刷空），正处于上半区出招点却未在你方视野中露头。`,
    });
    const hasEffectiveCorridorSight = referee.earlyDetectionDist >= 1350;
    checks.push({
      rule: "检查项 2 · 绕后通道保有【未被真眼屏蔽】的有效预警眼",
      passed: hasEffectiveCorridorSight,
      evidence: hasEffectiveCorridorSight
        ? `通过：已通过未致盲河道眼建立 ${referee.earlyDetectionDist} 码提前预警线${
            referee.jammedFriendlyWards > 0 ? "（已绕开敌方三角草真眼屏蔽区）" : ""
          }。`
        : `违背：我方 ${referee.jammedFriendlyWards} 颗防守假眼被敌方真眼致盲失效，预警距离仅剩 ${referee.earlyDetectionDist} 码。`,
    });
    checks.push({
      rule: "检查项 3 · 压线撤退耗时 < 敌方包夹截击耗时 (需留 +1.2s 余量)",
      passed: referee.safetyMarginSec >= 1.2,
      evidence: `实测撤退需 ${referee.retreatSec}s，有效预警截击窗口 ${referee.interceptSec}s（净余量 ${
        referee.safetyMarginSec >= 0 ? "+" : ""
      }${referee.safetyMarginSec}s）。`,
    });
  } else {
    checks.push({
      rule: "检查项 1 · 河道口前出视野未被敌方控制守卫单向封死",
      passed: referee.jammedFriendlyWards === 0,
      evidence:
        referee.jammedFriendlyWards > 0
          ? `违背：河道口 ${referee.jammedFriendlyWards} 颗前出假眼被敌方真眼致盲，正面河道沦为单向黑区。`
          : "通过：正面河道视野未被敌方真眼单向致盲。",
    });
    checks.push({
      rule: "检查项 2 · 侧翼突进英雄（盲僧/先锋位）不处于未知迷雾口袋",
      passed: referee.junglerCurrentlySpotted,
      evidence: referee.junglerCurrentlySpotted
        ? `通过：敌方突进位 ${enemyJungler?.displayName} 已暴露在我方视野包络内。`
        : `违背：敌方开团位 ${enemyJungler?.displayName} 潜伏在侧翼迷雾盲区，随时可隔墙突进。`,
    });
    checks.push({
      rule: "检查项 3 · 双C展开空间与无闪现撤退余量 >= +1.2s",
      passed: referee.safetyMarginSec >= 1.2,
      evidence: `${focusPlayer?.displayName || "主视角C位"}${
        focusPlayer?.flashReady === false ? "（无闪现）" : ""
      } 退至宽口需 ${referee.retreatSec}s，敌方突进窗口 ${referee.interceptSec}s（净余量 ${
        referee.safetyMarginSec >= 0 ? "+" : ""
      }${referee.safetyMarginSec}s）。`,
    });
  }

  return {
    id: skill?.id || "default_skill",
    title: skill?.title || "峡谷图权与时间窗判准",
    sourceTag: skill?.sourceTag || "内置蒸馏卡",
    checks,
  };
}

/**
 * Optional OpenAI-compatible LLM commentary strictly grounded on the fog-isolated ledger & physics referee.
 */
async function requestOptionalLlmCommentary(llmConfig, structuredReport, userQuestion) {
  const envObj = typeof process !== "undefined" && process?.env ? process.env : {};
  const apiKey = llmConfig?.apiKey || envObj.OPENAI_API_KEY || envObj.DEEPSEEK_API_KEY;
  if (!apiKey) return null;

  const baseUrl = (
    llmConfig?.baseUrl ||
    envObj.OPENAI_BASE_URL ||
    "https://api.openai.com/v1"
  ).replace(/\/+$/, "");
  const model = llmConfig?.model || envObj.OPENAI_MODEL || "gpt-4o-mini";

  const promptPayload = {
    clock: formatGameClock(structuredReport.currentTime),
    userQuestion: userQuestion || "分析这波对手的行为逻辑以及我应该如何调整",
    physicsReferee: structuredReport.physicsReferee,
    positioningReferee: structuredReport.positioningReferee,
    // Strictly pass ONLY the fog-isolated enemy POV ledger (zero hidden ally coordinates!)
    enemyPovLedger: {
      isFocusPlayerVisibleToEnemy: structuredReport.enemyPovLedger.isFocusPlayerVisibleToEnemy,
      visibleSignals: structuredReport.enemyPovLedger.visibleSignals,
      opponentDecisionSummary: structuredReport.enemyPovLedger.opponentDecisionSummary,
    },
    failedChecks: structuredReport.matchedSkill.checks.filter((c) => !c.passed),
    verifiedCounterfactual: structuredReport.counterfactual?.summary || "当前站位已安全",
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        max_tokens: 360,
        messages: [
          {
            role: "system",
            content:
              "你是英雄联盟赛训图权复盘教练。严格依据给定的物理移速裁判账单、迷雾隔离敌方视角账单和违背的Skill检查项，用不超过160字犀利指出：1)敌方打野/开团位在盲视野下的真实决策诱因；2)玩家真正的错题点与破局动作。严禁编造账单之外的技能CD或隐藏坐标。",
          },
          { role: "user", content: JSON.stringify(promptPayload) },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) return { model, text: `[大模型接口返回 HTTP ${res.status}，以上方本地确定性裁判结果为准]` };
    const json = await res.json();
    const text = json.choices?.[0]?.message?.content?.trim();
    return text ? { model, text } : null;
  } catch (err) {
    return { model, text: `[大模型调用超时或网络受阻 (${err.message})，以上方本地确定性裁判结果为准]` };
  } finally {
    clearTimeout(timer);
  }
}

export async function analyzeBoardState(terrain, requestBody, skillsMap = new Map()) {
  const {
    scenarioMeta = {},
    currentTime = 198,
    entities = [],
    userQuestion = "",
    llmConfig = {},
  } = requestBody;

  const focusTeam = scenarioMeta.focusTeam || "blue";
  const visionSnap = computeBattlefieldVision(terrain, entities, { numRays: 180, contourRes: 192 });

  const focusPlayer =
    visionSnap.entities.find((e) => e.id === scenarioMeta.focusPlayerId) ||
    visionSnap.entities.find((e) => e.team === focusTeam && e.kind === "champion");
  const enemyJungler =
    visionSnap.entities.find((e) => e.id === scenarioMeta.enemyJunglerId) ||
    visionSnap.entities.find((e) => e.team !== focusTeam && e.role === "JUNGLE") ||
    visionSnap.entities.find((e) => e.team !== focusTeam && e.kind === "champion");

  const enemyPovLedger = buildEnemyPovLedger(
    terrain,
    visionSnap,
    focusTeam,
    focusPlayer,
    enemyJungler,
    scenarioMeta.campClears || [],
    scenarioMeta.activeUnlocatedWards || []
  );

  const physicsReferee = computePhysicsReferee(
    terrain,
    visionSnap,
    focusTeam,
    focusPlayer,
    enemyJungler
  );

  const positioningReferee = analyzeTacticalPositioning(
    terrain,
    visionSnap.entities,
    focusPlayer
  );

  const matchedSkill = evaluateDistilledSkill(
    skillsMap,
    currentTime,
    physicsReferee,
    enemyPovLedger,
    focusPlayer,
    enemyJungler
  );

  const counterfactual = synthesizeVerifiedCounterfactual(
    terrain,
    entities,
    focusTeam,
    focusPlayer,
    enemyJungler,
    physicsReferee
  );

  const isSafe = physicsReferee.safetyMarginSec >= 1.2;
  const headline = isSafe
    ? `当前站位与视野具备 +${physicsReferee.safetyMarginSec.toFixed(1)}s 逃生余量，敌方包夹难以奏效`
    : `错题定格：逃生余量 ${physicsReferee.safetyMarginSec.toFixed(1)}s（差 ${Math.abs(
        physicsReferee.safetyMarginSec
      ).toFixed(1)} 秒退不走），属必抓死阵型`;

  const deathClock = scenarioMeta.deathTime ? formatGameClock(scenarioMeta.deathTime) : null;
  const decisionClock = scenarioMeta.decisionTime ? formatGameClock(scenarioMeta.decisionTime) : null;
  const rewindExplanation =
    deathClock && decisionClock && Math.abs(currentTime - scenarioMeta.decisionTime) <= 12
      ? `已将复盘锚点从阵亡时刻 (${deathClock}) 自动回拨至死前 ${Math.round(
          scenarioMeta.deathTime - currentTime
        )} 秒的【最后可挽回决策点 ${formatGameClock(currentTime)}】——此时动身仍可改写结局。`
      : `当前定格于对局 ${formatGameClock(currentTime)}，可随时拖动英雄或增补真假眼实时重算余量。`;

  const report = {
    currentTime,
    headline,
    rewindExplanation,
    physicsReferee,
    positioningReferee,
    enemyPovLedger,
    matchedSkill,
    counterfactual,
    llmCommentary: null,
    llmModelUsed: null,
  };

  const llmRes = await requestOptionalLlmCommentary(llmConfig, report, userQuestion);
  if (llmRes) {
    report.llmCommentary = llmRes.text;
    report.llmModelUsed = llmRes.model;
  }

  return report;
}
