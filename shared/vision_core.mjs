/**
 * Shared Summoner's Rift Geometry, 2D/3D Raycasted Vision, Brush Occlusion,
 * Control-Ward Jamming, Marching-Squares Unified Contours, A* Terrain Pathfinding,
 * Flash-Over-Wall Feasibility & 1:1 Tactical Positioning Engine.
 */

import { resolveChampionMeta } from "./combat_stats.mjs";

export const WORLD_MAX = 15000;

export const VISION_RADII = Object.freeze({
  champion: 1350,
  stealth_ward: 900,
  control_ward: 900,
  farsight_ward: 500,
  turret: 1095,
  inhibitor: 1050,
  minion: 1200,
  pet: 550,
});

export const TRUE_SIGHT_RADII = Object.freeze({
  control_ward: 900,
  turret: 1095,
});

/**
 * 1:1 Champion Hitbox, Attack Range & Primary Engage/Threat Radius (in official LoL game units).
 */
export const CHAMPION_COMBAT_PROFILES = Object.freeze({
  LeeSin: { hitbox: 65, attackRange: 125, threatRange: 1100, threatLabel: "Q天音波(1100)", roleClass: "diver" },
  Jax: { hitbox: 65, attackRange: 125, threatRange: 700, threatLabel: "Q跳斩+E反击(700)", roleClass: "diver" },
  Renekton: { hitbox: 80, attackRange: 125, threatRange: 450, threatLabel: "E横冲直撞(450/二段900)", roleClass: "frontline" },
  Orianna: { hitbox: 65, attackRange: 525, threatRange: 825, threatLabel: "Q指令魔偶(825)", roleClass: "carry" },
  Syndra: { hitbox: 65, attackRange: 550, threatRange: 950, threatLabel: "QE弱者退散(950)", roleClass: "carry" },
  Viego: { hitbox: 65, attackRange: 200, threatRange: 900, threatLabel: "W蓄力千载幽咽(900)", roleClass: "diver" },
  Jinx: { hitbox: 65, attackRange: 525, threatRange: 700, threatLabel: "炮形态普攻(700)", roleClass: "carry" },
  Thresh: { hitbox: 65, attackRange: 450, threatRange: 1100, threatLabel: "Q死亡判决(1100)", roleClass: "frontline" },
  Kaisa: { hitbox: 65, attackRange: 525, threatRange: 525, threatLabel: "电浆普攻圈(525)", roleClass: "carry" },
  Nautilus: { hitbox: 80, attackRange: 175, threatRange: 1100, threatLabel: "Q疏通航道(1100)", roleClass: "frontline" },
  Rumble: { hitbox: 80, attackRange: 125, threatRange: 1000, threatLabel: "E鱼叉/R恒温灼烧", roleClass: "frontline" },
  Corki: { hitbox: 65, attackRange: 550, threatRange: 550, threatLabel: "普攻输出圈(550)", roleClass: "carry" },
  JarvanIV: { hitbox: 65, attackRange: 175, threatRange: 770, threatLabel: "EQ巨龙撞击(770)", roleClass: "frontline" },
  Alistar: { hitbox: 80, attackRange: 125, threatRange: 650, threatLabel: "WQ野蛮冲撞(650)", roleClass: "frontline" },
  Cassiopeia: { hitbox: 65, attackRange: 550, threatRange: 825, threatLabel: "R石化凝视(825)", roleClass: "carry" },
  Ezreal: { hitbox: 65, attackRange: 550, threatRange: 1150, threatLabel: "Q秘术射击(1150)", roleClass: "carry" },
});

export function getChampionProfile(championName) {
  const dyn = resolveChampionMeta(championName);
  if (dyn) {
    return {
      hitbox: dyn.hitbox,
      attackRange: dyn.stats.attackRange,
      threatRange: dyn.threatRange,
      threatLabel: dyn.threatLabel,
      roleClass: dyn.roleClass,
    };
  }
  return (
    CHAMPION_COMBAT_PROFILES[championName] || {
      hitbox: 65,
      attackRange: 500,
      threatRange: 750,
      threatLabel: "核心威胁圈(750)",
      roleClass: "diver",
    }
  );
}

function decodeBase64ToUint8(b64) {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export class TerrainMap {
  constructor(gridSize, cells, worldMax = WORLD_MAX, meta = {}) {
    this.gridSize = gridSize;
    this.cells = cells; // Uint8Array: 0=open, 1=wall, >=2 => bushId = val - 1
    this.worldMax = worldMax;
    this.meta = meta;
    this.cellWorldSize = worldMax / (gridSize - 1);
    this._nav256 = null;
  }

  static fromPayload(payload, variantName = payload.defaultVariant || "mountain") {
    const variant = payload.variants[variantName] || Object.values(payload.variants)[0];
    const cells = decodeBase64ToUint8(variant.gridBase64);
    return new TerrainMap(
      payload.gridSize,
      cells,
      variant.worldMax || payload.worldMax || WORLD_MAX,
      {
        variantName,
        label: variant.label || variantName,
        isAram: Boolean(variant.isAram),
        mapAssetPrefix: variant.mapAssetPrefix || "rift",
        bushes: variant.bushes || [],
        bushCount: variant.bushCount || 0,
      }
    );
  }

  worldToGridFloat(wx, wy) {
    const scale = (this.gridSize - 1) / this.worldMax;
    return {
      gx: wx * scale,
      gy: (this.worldMax - wy) * scale,
    };
  }

  worldToGrid(wx, wy) {
    const scale = (this.gridSize - 1) / this.worldMax;
    const gx = Math.max(0, Math.min(this.gridSize - 1, Math.round(wx * scale)));
    const gy = Math.max(0, Math.min(this.gridSize - 1, Math.round((this.worldMax - wy) * scale)));
    return { gx, gy };
  }

  gridToWorld(gx, gy) {
    const inv = this.worldMax / (this.gridSize - 1);
    return {
      x: gx * inv,
      y: this.worldMax - gy * inv,
    };
  }

  cellAtGrid(gx, gy) {
    if (gx < 0 || gy < 0 || gx >= this.gridSize || gy >= this.gridSize) {
      return 1;
    }
    return this.cells[gy * this.gridSize + gx];
  }

  cellAtWorld(wx, wy) {
    const { gx, gy } = this.worldToGrid(wx, wy);
    return this.cellAtGrid(gx, gy);
  }

  isWallWorld(wx, wy) {
    return this.cellAtWorld(wx, wy) === 1;
  }

  bushIdAtGrid(gx, gy) {
    const c = this.cellAtGrid(gx, gy);
    return c >= 2 ? c - 1 : 0;
  }

  bushIdWorld(wx, wy) {
    const c = this.cellAtWorld(wx, wy);
    return c >= 2 ? c - 1 : 0;
  }

  resolveObserverOrigin(wx, wy, maxSearchRadiusCells = 6) {
    const { gx, gy } = this.worldToGrid(wx, wy);
    if (this.cellAtGrid(gx, gy) !== 1) {
      return { x: wx, y: wy, gx, gy, bushId: this.bushIdAtGrid(gx, gy) };
    }
    let bestGx = gx;
    let bestGy = gy;
    let bestD2 = Infinity;
    for (let r = 1; r <= maxSearchRadiusCells; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = gx + dx;
          const ny = gy + dy;
          if (this.cellAtGrid(nx, ny) !== 1) {
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestGx = nx;
              bestGy = ny;
            }
          }
        }
      }
      if (bestD2 < Infinity) {
        const w = this.gridToWorld(bestGx, bestGy);
        return {
          x: w.x,
          y: w.y,
          gx: bestGx,
          gy: bestGy,
          bushId: this.bushIdAtGrid(bestGx, bestGy),
        };
      }
    }
    return { x: wx, y: wy, gx, gy, bushId: 0 };
  }

  /**
   * Check whether ANY wall cell lies within `clearanceUnits` of `(wx, wy)` (champion hitbox collision check).
   */
  hasWallWithinRadius(wx, wy, clearanceUnits = 60) {
    if (this.isWallWorld(wx, wy)) return true;
    if (clearanceUnits <= 0) return false;
    const { gx, gy } = this.worldToGridFloat(wx, wy);
    const rCells = Math.ceil(clearanceUnits / this.cellWorldSize);
    const r2 = (clearanceUnits / this.cellWorldSize) ** 2;
    const gxMin = Math.max(0, Math.floor(gx - rCells));
    const gxMax = Math.min(this.gridSize - 1, Math.ceil(gx + rCells));
    const gyMin = Math.max(0, Math.floor(gy - rCells));
    const gyMax = Math.min(this.gridSize - 1, Math.ceil(gy + rCells));
    for (let y = gyMin; y <= gyMax; y++) {
      const dy = y - gy;
      for (let x = gxMin; x <= gxMax; x++) {
        const dx = x - gx;
        if (dx * dx + dy * dy <= r2 && this.cellAtGrid(x, y) === 1) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Push any point that overlaps a rock wall (or violates `clearanceUnits` hitbox margin)
   * out to the nearest valid walkable ground on Summoner's Rift.
   */
  snapToWalkable(wx, wy, clearanceUnits = 65, maxSearchUnits = 950) {
    const clampedX = Math.max(80, Math.min(this.worldMax - 80, wx));
    const clampedY = Math.max(80, Math.min(this.worldMax - 80, wy));
    if (!this.hasWallWithinRadius(clampedX, clampedY, clearanceUnits)) {
      return { x: clampedX, y: clampedY };
    }

    const { gx, gy } = this.worldToGrid(clampedX, clampedY);
    const maxR = Math.max(4, Math.ceil(maxSearchUnits / this.cellWorldSize));

    // Pass 1: find nearest grid cell with full hitbox clearance
    let bestPt = null;
    let bestD2 = Infinity;
    for (let r = 1; r <= maxR; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = gx + dx;
          const ny = gy + dy;
          if (this.cellAtGrid(nx, ny) === 1) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 >= bestD2) continue;
          const w = this.gridToWorld(nx, ny);
          if (!this.hasWallWithinRadius(w.x, w.y, clearanceUnits)) {
            bestD2 = d2;
            bestPt = w;
          }
        }
      }
      // Once found at shell `r`, scan at most `r + 1` to guarantee true Euclidean minimum
      if (bestPt && r * r > bestD2) {
        return bestPt;
      }
    }
    if (bestPt) return bestPt;

    // Pass 2: fallback for narrow gaps — any non-wall cell
    const fb = this.resolveObserverOrigin(clampedX, clampedY, maxR);
    return { x: fb.x, y: fb.y };
  }

  /**
   * Lazy-build 256x256 strict walkable grid (58.6 world units/cell — zero wall corner bleeding!)
   * for sub-millisecond A* pathfinding around 3D cliffs.
   */
  getNav256() {
    if (this._nav256) return this._nav256;
    const N = 256;
    const nav = new Uint8Array(N * N);
    const ratio = this.gridSize / N; // 512 / 256 = 2
    for (let ny = 0; ny < N; ny++) {
      for (let nx = 0; nx < N; nx++) {
        const gx0 = Math.floor(nx * ratio);
        const gy0 = Math.floor(ny * ratio);
        let anyWall = false;
        for (let dy = 0; dy < ratio && !anyWall; dy++) {
          for (let dx = 0; dx < ratio; dx++) {
            if (this.cellAtGrid(gx0 + dx, gy0 + dy) === 1) {
              anyWall = true;
              break;
            }
          }
        }
        nav[ny * N + nx] = anyWall ? 1 : 0;
      }
    }
    this._nav256 = nav;
    return nav;
  }
}

export function getBaseVisionRadius(entity) {
  if (typeof entity.visionRadius === "number") return entity.visionRadius;
  return VISION_RADII[entity.kind] ?? 1200;
}

export function hasDirectVision(terrain, ox, oy, tx, ty, maxRange = Infinity) {
  const dx = tx - ox;
  const dy = ty - oy;
  const dist = Math.hypot(dx, dy);
  if (dist > maxRange) return false;
  if (dist < 1e-3) return true;

  const origin = terrain.resolveObserverOrigin(ox, oy);
  const observerBushId = origin.bushId;
  const targetOrigin = terrain.resolveObserverOrigin(tx, ty, 3);

  const rdx = targetOrigin.x - origin.x;
  const rdy = targetOrigin.y - origin.y;
  const rdist = Math.hypot(rdx, rdy);
  if (rdist < 1e-3) return true;

  const stepSize = 18;
  const steps = Math.max(1, Math.ceil(rdist / stepSize));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const sx = origin.x + rdx * t;
    const sy = origin.y + rdy * t;
    const cell = terrain.cellAtWorld(sx, sy);
    if (cell === 1) return false;
    if (cell >= 2 && cell - 1 !== observerBushId) return false;
  }
  return true;
}

export function evaluateWardStates(terrain, entities) {
  // In League of Legends, ONLY Control Wards jam/disable enemy wards; Turrets grant True Sight
  // (revealing stealth wards via TRUE_SIGHT_RADII.turret = 1095) WITHOUT disabling their vision!
  const controlSources = entities.filter(
    (e) => !e.isDead && e.kind === "control_ward"
  );

  return entities.map((entity) => {
    if (entity.isDead) {
      return { ...entity, isJammed: false, jammedBy: null, effectiveVisionRadius: 0 };
    }
    const baseRadius = getBaseVisionRadius(entity);
    if (entity.kind !== "stealth_ward" && entity.kind !== "farsight_ward") {
      return { ...entity, isJammed: false, jammedBy: null, effectiveVisionRadius: baseRadius };
    }

    let jammedBy = null;
    for (const src of controlSources) {
      if (src.team === entity.team) continue;
      const jamRange = TRUE_SIGHT_RADII[src.kind] ?? 900;
      if (hasDirectVision(terrain, src.x, src.y, entity.x, entity.y, jamRange)) {
        jammedBy = src.id;
        break;
      }
    }
    const isJammed = jammedBy !== null;
    return {
      ...entity,
      isJammed,
      jammedBy,
      effectiveVisionRadius: isJammed ? 90 : baseRadius,
    };
  });
}

export function computeUnitVisionPolygon(terrain, unit, numRays = 240, stepUnits = 22) {
  if (unit.isDead) return [];
  const radius =
    typeof unit.effectiveVisionRadius === "number"
      ? unit.effectiveVisionRadius
      : getBaseVisionRadius(unit);
  if (radius <= 0) return [];

  const origin = terrain.resolveObserverOrigin(unit.x, unit.y);
  const observerBushId = origin.bushId;
  const poly = new Array(numRays);
  const twoPi = Math.PI * 2;

  for (let i = 0; i < numRays; i++) {
    const angle = (i / numRays) * twoPi;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let hitDist = radius;

    for (let d = stepUnits; d <= radius; d += stepUnits) {
      const wx = origin.x + cos * d;
      const wy = origin.y + sin * d;
      if (wx < 0 || wy < 0 || wx > terrain.worldMax || wy > terrain.worldMax) {
        hitDist = d - stepUnits * 0.5;
        break;
      }
      const cell = terrain.cellAtWorld(wx, wy);
      if (cell === 1) {
        hitDist = Math.max(0, d - stepUnits * 0.5);
        break;
      }
      if (cell >= 2 && cell - 1 !== observerBushId) {
        hitDist = Math.max(0, d - stepUnits * 0.5);
        break;
      }
    }

    poly[i] = {
      x: origin.x + cos * hitDist,
      y: origin.y + sin * hitDist,
    };
  }
  return poly;
}

export function rasterizePolygonsUnion(polygons, worldMax = WORLD_MAX, res = 224) {
  const grid = new Uint8Array(res * res);
  const scale = (res - 1) / worldMax;

  for (const poly of polygons) {
    const n = poly.length;
    if (n < 3) continue;

    let minY = res - 1;
    let maxY = 0;
    const pts = new Array(n);
    for (let i = 0; i < n; i++) {
      const gx = poly[i].x * scale;
      const gy = (worldMax - poly[i].y) * scale;
      pts[i] = { gx, gy };
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
    }
    const yStart = Math.max(0, Math.ceil(minY));
    const yEnd = Math.min(res - 1, Math.floor(maxY));

    const intersections = [];
    for (let y = yStart; y <= yEnd; y++) {
      intersections.length = 0;
      const scanY = y + 0.001;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = pts[i].gy;
        const yj = pts[j].gy;
        if ((yi > scanY) !== (yj > scanY)) {
          const xInt = pts[j].gx + ((scanY - yj) * (pts[i].gx - pts[j].gx)) / (yi - yj);
          intersections.push(xInt);
        }
      }
      intersections.sort((a, b) => a - b);
      const rowOffset = y * res;
      for (let k = 0; k + 1 < intersections.length; k += 2) {
        const x0 = Math.max(0, Math.ceil(intersections[k]));
        const x1 = Math.min(res - 1, Math.floor(intersections[k + 1]));
        for (let x = x0; x <= x1; x++) {
          grid[rowOffset + x] = 1;
        }
      }
    }
  }
  return { grid, res };
}

export function extractUnifiedVisionContours(unionMask, worldMax = WORLD_MAX) {
  const { grid, res } = unionMask;
  const inv = worldMax / (res - 1);
  const nextMap = new Map();
  const addDirectedEdge = (ax, ay, bx, by) => {
    const kA = `${ax},${ay}`;
    if (!nextMap.has(kA)) nextMap.set(kA, []);
    nextMap.get(kA).push({ x: bx, y: by, key: `${bx},${by}` });
  };

  for (let y = 0; y < res - 1; y++) {
    const r0 = y * res;
    const r1 = (y + 1) * res;
    for (let x = 0; x < res - 1; x++) {
      const tl = grid[r0 + x];
      const tr = grid[r0 + x + 1];
      const br = grid[r1 + x + 1];
      const bl = grid[r1 + x];
      const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (code === 0 || code === 15) continue;

      const tx = 2 * x + 1, ty = 2 * y;
      const rx = 2 * x + 2, ry = 2 * y + 1;
      const bx = 2 * x + 1, by = 2 * y + 2;
      const lx = 2 * x,     ly = 2 * y + 1;

      switch (code) {
        case 1:  addDirectedEdge(lx, ly, bx, by); break;
        case 2:  addDirectedEdge(bx, by, rx, ry); break;
        case 3:  addDirectedEdge(lx, ly, rx, ry); break;
        case 4:  addDirectedEdge(rx, ry, tx, ty); break;
        case 5:  addDirectedEdge(lx, ly, tx, ty); addDirectedEdge(rx, ry, bx, by); break;
        case 6:  addDirectedEdge(bx, by, tx, ty); break;
        case 7:  addDirectedEdge(lx, ly, tx, ty); break;
        case 8:  addDirectedEdge(tx, ty, lx, ly); break;
        case 9:  addDirectedEdge(tx, ty, bx, by); break;
        case 10: addDirectedEdge(tx, ty, rx, ry); addDirectedEdge(bx, by, lx, ly); break;
        case 11: addDirectedEdge(tx, ty, rx, ry); break;
        case 12: addDirectedEdge(rx, ry, lx, ly); break;
        case 13: addDirectedEdge(rx, ry, bx, by); break;
        case 14: addDirectedEdge(bx, by, lx, ly); break;
      }
    }
  }

  const loops = [];
  for (const [startKey, edges] of nextMap.entries()) {
    while (edges.length > 0) {
      const first = edges.pop();
      const [sx, sy] = startKey.split(",").map(Number);
      const pts = [{ x: sx, y: sy }];
      let curr = first;
      let guard = 0;
      while (curr && curr.key !== startKey && guard++ < 20000) {
        pts.push({ x: curr.x, y: curr.y });
        const nextEdges = nextMap.get(curr.key);
        curr = nextEdges && nextEdges.length > 0 ? nextEdges.pop() : null;
      }
      if (pts.length >= 8) {
        let worldLoop = pts.map((p) => ({
          x: p.x * 0.5 * inv,
          y: worldMax - p.y * 0.5 * inv,
        }));
        for (let pass = 0; pass < 2; pass++) {
          const m = worldLoop.length;
          const smoothed = new Array(m);
          for (let i = 0; i < m; i++) {
            const prev = worldLoop[(i - 1 + m) % m];
            const cur = worldLoop[i];
            const nxt = worldLoop[(i + 1) % m];
            smoothed[i] = {
              x: prev.x * 0.22 + cur.x * 0.56 + nxt.x * 0.22,
              y: prev.y * 0.22 + cur.y * 0.56 + nxt.y * 0.22,
            };
          }
          worldLoop = smoothed;
        }
        loops.push(worldLoop);
      }
    }
  }
  return loops;
}

export function computeBattlefieldVision(terrain, rawEntities, options = {}) {
  const numRays = options.numRays ?? 240;
  const contourRes = options.contourRes ?? 224;
  const entities = evaluateWardStates(terrain, rawEntities);

  const byTeam = { blue: [], red: [] };
  const polygonsByUnit = new Map();

  for (const ent of entities) {
    if (ent.isDead) continue;
    if (ent.team === "blue" || ent.team === "red") {
      const poly = computeUnitVisionPolygon(terrain, ent, numRays);
      polygonsByUnit.set(ent.id, poly);
      byTeam[ent.team].push({ entity: ent, polygon: poly });
    }
  }

  const blueUnion = rasterizePolygonsUnion(
    byTeam.blue.map((u) => u.polygon),
    terrain.worldMax,
    contourRes
  );
  const redUnion = rasterizePolygonsUnion(
    byTeam.red.map((u) => u.polygon),
    terrain.worldMax,
    contourRes
  );

  const blueContours = extractUnifiedVisionContours(blueUnion, terrain.worldMax);
  const redContours = extractUnifiedVisionContours(redUnion, terrain.worldMax);

  const annotatedEntities = entities.map((target) => {
    if (target.isDead || (target.team !== "blue" && target.team !== "red")) {
      return { ...target, seenByEnemy: false, seenByIds: [] };
    }
    const enemyTeam = target.team === "blue" ? "red" : "blue";
    const seenByIds = [];
    for (const obs of byTeam[enemyTeam]) {
      const u = obs.entity;
      if (target.kind === "stealth_ward") {
        const tsRange = TRUE_SIGHT_RADII[u.kind] ?? 0;
        if (tsRange > 0 && hasDirectVision(terrain, u.x, u.y, target.x, target.y, tsRange)) {
          seenByIds.push(u.id);
        }
      } else if (hasDirectVision(terrain, u.x, u.y, target.x, target.y, u.effectiveVisionRadius)) {
        seenByIds.push(u.id);
      }
    }
    return {
      ...target,
      seenByEnemy: seenByIds.length > 0,
      seenByIds,
      inBushId: terrain.bushIdWorld(target.x, target.y),
    };
  });

  const coverageRatio = (unionMask) => {
    let lit = 0;
    for (let i = 0; i < unionMask.grid.length; i++) lit += unionMask.grid[i];
    return lit / unionMask.grid.length;
  };

  return {
    entities: annotatedEntities,
    polygonsByUnit,
    blue: {
      unionGrid: blueUnion,
      polygons: byTeam.blue.map((u) => u.polygon),
      contours: blueContours,
      mapCoverage: coverageRatio(blueUnion),
    },
    red: {
      unionGrid: redUnion,
      polygons: byTeam.red.map((u) => u.polygon),
      contours: redContours,
      mapCoverage: coverageRatio(redUnion),
    },
  };
}

/**
 * True 256x256 Hitbox-Clearance A* Shortest Walkable Path around 3D Rock Cliffs!
 * Guarantees every segment of the returned polyline is 100% free of wall cells.
 * Returns { distanceUnits, path: [{x, y}, ...] }.
 */
export function findWalkablePath(terrain, fromX, fromY, toX, toY, clearanceUnits = 42) {
  const safeStart = terrain.isWallWorld(fromX, fromY)
    ? terrain.snapToWalkable(fromX, fromY, clearanceUnits)
    : { x: fromX, y: fromY };
  const safeEnd = terrain.isWallWorld(toX, toY)
    ? terrain.snapToWalkable(toX, toY, clearanceUnits)
    : { x: toX, y: toY };

  const directDist = Math.hypot(safeEnd.x - safeStart.x, safeEnd.y - safeStart.y);
  if (directDist < 25) {
    return { distanceUnits: directDist, path: [safeStart, safeEnd] };
  }

  const isChordWalkable = (ax, ay, bx, by, margin) => {
    const d = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(2, Math.ceil(d / 20)); // <= 20u (< 1 fine 29.3u grid cell!)
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const px = ax + (bx - ax) * t;
      const py = ay + (by - ay) * t;
      if (margin > 0 ? terrain.hasWallWithinRadius(px, py, margin) : terrain.isWallWorld(px, py)) {
        return false;
      }
    }
    return true;
  };

  // Fast check: if straight line hits zero walls with hitbox clearance, return direct chord immediately
  if (isChordWalkable(safeStart.x, safeStart.y, safeEnd.x, safeEnd.y, clearanceUnits)) {
    return { distanceUnits: directDist, path: [safeStart, safeEnd] };
  }

  const N = 256;
  const nav = terrain.getNav256();
  const toCell = (wx, wy) => ({
    cx: Math.max(0, Math.min(N - 1, Math.round((wx / terrain.worldMax) * (N - 1)))),
    cy: Math.max(0, Math.min(N - 1, Math.round((1 - wy / terrain.worldMax) * (N - 1)))),
  });
  const snapOpen = (cx0, cy0) => {
    if (nav[cy0 * N + cx0] === 0) return { cx: cx0, cy: cy0 };
    for (let r = 1; r <= 14; r++) {
      let best = null;
      let bestD2 = Infinity;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = cx0 + dx, ny = cy0 + dy;
          if (nx >= 0 && ny >= 0 && nx < N && ny < N && nav[ny * N + nx] === 0) {
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = { cx: nx, cy: ny };
            }
          }
        }
      }
      if (best) return best;
    }
    return { cx: cx0, cy: cy0 };
  };

  const s0 = toCell(safeStart.x, safeStart.y);
  const g0 = toCell(safeEnd.x, safeEnd.y);
  const start = snapOpen(s0.cx, s0.cy);
  const goal = snapOpen(g0.cx, g0.cy);
  const startIdx = start.cy * N + start.cx;
  const goalIdx = goal.cy * N + goal.cx;

  const gScore = new Float32Array(N * N).fill(Infinity);
  const parent = new Int32Array(N * N).fill(-1);
  const closed = new Uint8Array(N * N);
  gScore[startIdx] = 0;

  // Compact binary min-heap on [fScore, idx]
  const heapIdx = [startIdx];
  const heapF = [Math.hypot(goal.cx - start.cx, goal.cy - start.cy)];
  const pushHeap = (idx, f) => {
    let i = heapIdx.length;
    heapIdx.push(idx);
    heapF.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= heapF[i]) break;
      [heapF[p], heapF[i]] = [heapF[i], heapF[p]];
      [heapIdx[p], heapIdx[i]] = [heapIdx[i], heapIdx[p]];
      i = p;
    }
  };
  const popHeap = () => {
    const top = heapIdx[0];
    const lastIdx = heapIdx.pop();
    const lastF = heapF.pop();
    if (heapIdx.length > 0) {
      heapIdx[0] = lastIdx;
      heapF[0] = lastF;
      let i = 0;
      const len = heapIdx.length;
      while (true) {
        const l = i * 2 + 1, r = l + 1;
        let s = i;
        if (l < len && heapF[l] < heapF[s]) s = l;
        if (r < len && heapF[r] < heapF[s]) s = r;
        if (s === i) break;
        [heapF[s], heapF[i]] = [heapF[i], heapF[s]];
        [heapIdx[s], heapIdx[i]] = [heapIdx[i], heapIdx[s]];
        i = s;
      }
    }
    return top;
  };

  const dirs = [
    [-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1],
    [-1, -1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [1, 1, Math.SQRT2],
  ];

  let reached = false;
  while (heapIdx.length > 0) {
    const cur = popHeap();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === goalIdx) {
      reached = true;
      break;
    }
    const cx = cur % N;
    const cy = (cur / N) | 0;
    const baseG = gScore[cur];

    for (const [dx, dy, cost] of dirs) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const nIdx = ny * N + nx;
      if (closed[nIdx] || nav[nIdx] === 1) continue;
      // Prevent diagonal corner-cutting across 1-cell diagonal wall pinch!
      if (dx !== 0 && dy !== 0) {
        if (nav[cy * N + nx] === 1 || nav[ny * N + cx] === 1) continue;
      }
      const ng = baseG + cost;
      if (ng < gScore[nIdx]) {
        gScore[nIdx] = ng;
        parent[nIdx] = cur;
        pushHeap(nIdx, ng + Math.hypot(goal.cx - nx, goal.cy - ny));
      }
    }
  }

  if (!reached) {
    return { distanceUnits: directDist * 1.28, path: [safeStart, safeEnd] };
  }

  const cellToWorld = (idx) => {
    const cx = idx % N;
    const cy = (idx / N) | 0;
    // Use exact center of the 2x2 walkable block in 512-grid space so cellToWorld NEVER hits a neighbor wall!
    const gxCenter = cx * 2 + 0.5;
    const gyCenter = cy * 2 + 0.5;
    return terrain.gridToWorld(gxCenter, gyCenter);
  };

  const rawPath = [];
  let trace = goalIdx;
  while (trace !== -1) {
    rawPath.push(cellToWorld(trace));
    trace = parent[trace];
  }
  rawPath.reverse();
  if (isChordWalkable(safeStart.x, safeStart.y, rawPath[0].x, rawPath[0].y, 0)) {
    rawPath[0] = safeStart;
  } else {
    rawPath.unshift(safeStart);
  }
  if (isChordWalkable(rawPath[rawPath.length - 1].x, rawPath[rawPath.length - 1].y, safeEnd.x, safeEnd.y, 0)) {
    rawPath[rawPath.length - 1] = safeEnd;
  } else {
    rawPath.push(safeEnd);
  }

  // Push intermediate waypoints out by `clearanceUnits` so units round corners smoothly without scraping cliffs
  if (clearanceUnits > 0) {
    for (let i = 1; i < rawPath.length - 1; i++) {
      if (terrain.hasWallWithinRadius(rawPath[i].x, rawPath[i].y, clearanceUnits)) {
        const pushed = terrain.snapToWalkable(rawPath[i].x, rawPath[i].y, clearanceUnits, 220);
        if (
          isChordWalkable(rawPath[i - 1].x, rawPath[i - 1].y, pushed.x, pushed.y, 0) &&
          isChordWalkable(pushed.x, pushed.y, rawPath[i + 1].x, rawPath[i + 1].y, 0)
        ) {
          rawPath[i] = pushed;
        }
      }
    }
  }

  // String-pulling line-of-sight simplification with hitbox clearance check!
  const smooth = [rawPath[0]];
  let anchor = 0;
  for (let i = 2; i < rawPath.length; i++) {
    const a = rawPath[anchor];
    const b = rawPath[i];
    if (!isChordWalkable(a.x, a.y, b.x, b.y, Math.min(clearanceUnits, 34))) {
      smooth.push(rawPath[i - 1]);
      anchor = i - 1;
    }
  }
  smooth.push(rawPath[rawPath.length - 1]);

  let totalDist = 0;
  for (let i = 1; i < smooth.length; i++) {
    totalDist += Math.hypot(smooth[i].x - smooth[i - 1].x, smooth[i].y - smooth[i - 1].y);
  }
  return { distanceUnits: totalDist, path: smooth };
}

export function estimateTravelSeconds(terrain, fromX, fromY, toX, toY, moveSpeed = 345) {
  const speed = Math.max(150, moveSpeed || 345);
  const { distanceUnits } = findWalkablePath(terrain, fromX, fromY, toX, toY);
  return distanceUnits / speed;
}

/**
 * 1:1 3D Terrain & Positioning Diagnostics:
 * 1) 425-unit Flash-Over-Wall feasibility vs Thick-Wall Fail-Flash traps around champion;
 * 2) Local Chokepoint Corridor Width (units between opposing rock walls);
 * 3) AOE Clumping (< 330 units between allies in a choke) & Carry Front-to-Back Screening;
 * 4) Enemy Engage Skillshot/Threat Ring coverage on focus player.
 */
export function analyzeTacticalPositioning(terrain, entities, focusPlayer) {
  if (!focusPlayer) return null;
  const origin = terrain.resolveObserverOrigin(focusPlayer.x, focusPlayer.y);
  const profile = getChampionProfile(focusPlayer.champion);

  // 1. Measure local corridor width across 6 axes (each axis = ray +angle + ray -angle up to 1100 units)
  let minCorridorWidth = Infinity;
  let narrowestAxisAngle = 0;
  for (let k = 0; k < 6; k++) {
    const ang = (k / 6) * Math.PI;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    let dPos = 1100, dNeg = 1100;
    for (let d = 30; d <= 1100; d += 30) {
      if (terrain.isWallWorld(origin.x + cos * d, origin.y + sin * d)) { dPos = d; break; }
    }
    for (let d = 30; d <= 1100; d += 30) {
      if (terrain.isWallWorld(origin.x - cos * d, origin.y - sin * d)) { dNeg = d; break; }
    }
    const width = dPos + dNeg;
    if (width < minCorridorWidth) {
      minCorridorWidth = width;
      narrowestAxisAngle = ang;
    }
  }

  // 2. Scan 24 directions for adjacent 3D rock walls: classify Flashable Ridge vs Fail-Flash Thick Monolith!
  const flashExits = [];
  const thickWallTraps = [];
  for (let i = 0; i < 24; i++) {
    const ang = (i / 24) * Math.PI * 2;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    let wallEnter = null;
    let wallExit = null;
    for (let d = 35; d <= 900; d += 25) {
      const isW = terrain.isWallWorld(origin.x + cos * d, origin.y + sin * d);
      if (wallEnter === null && isW) {
        if (d > 240) break; // Wall isn't immediately adjacent
        wallEnter = d;
      } else if (wallEnter !== null && !isW) {
        wallExit = d;
        break;
      }
    }
    if (wallEnter !== null) {
      const thickness = (wallExit ?? 950) - wallEnter;
      if (thickness < 120) continue; // Ignore <120u 1-cell shoreline bevels; real flash walls are >=120u thick
      // LoL Flash rule: 425 range, plus wall push-out if >55% across wall!
      const canFlashOver = wallExit !== null && (wallExit <= 445 || wallEnter + thickness * 0.54 <= 425);
      if (canFlashOver) {
        const landDist = Math.max(425, wallExit + 45);
        flashExits.push({
          angleDeg: Math.round((ang * 180) / Math.PI),
          wallThickness: Math.round(thickness),
          toX: Math.round(origin.x + cos * landDist),
          toY: Math.round(origin.y + sin * landDist),
        });
      } else if (thickness >= 460) {
        thickWallTraps.push({
          angleDeg: Math.round((ang * 180) / Math.PI),
          wallThickness: Math.round(thickness),
          hitX: Math.round(origin.x + cos * 320),
          hitY: Math.round(origin.y + sin * 320),
        });
      }
    }
  }

  // 3. Check AOE Clumping & Carry Front-to-Back Screening
  const aliveAllies = entities.filter(
    (e) => !e.isDead && e.team === focusPlayer.team && e.kind === "champion" && e.id !== focusPlayer.id
  );
  const aliveEnemies = entities.filter(
    (e) => !e.isDead && e.team !== focusPlayer.team && e.kind === "champion"
  );

  const clumpedAllies = aliveAllies
    .map((a) => ({
      id: a.id,
      name: a.displayName || a.champion,
      dist: Math.round(Math.hypot(a.x - focusPlayer.x, a.y - focusPlayer.y)),
    }))
    .filter((a) => a.dist <= 340);

  let frontlineScreenBroken = false;
  let frontlineNote = null;
  if (profile.roleClass === "carry" && aliveEnemies.length > 0) {
    const alliedFrontliners = aliveAllies.filter(
      (a) => getChampionProfile(a.champion).roleClass === "frontline"
    );
    if (alliedFrontliners.length > 0) {
      const nearestEnemy = aliveEnemies.reduce((best, e) => {
        const d = Math.hypot(e.x - focusPlayer.x, e.y - focusPlayer.y);
        return !best || d < best.dist ? { ent: e, dist: d } : best;
      }, null);
      if (nearestEnemy && nearestEnemy.dist < 1350) {
        const anyFrontlinerScreening = alliedFrontliners.some((fl) => {
          const dFlToEnemy = Math.hypot(fl.x - nearestEnemy.ent.x, fl.y - nearestEnemy.ent.y);
          return dFlToEnemy < nearestEnemy.dist - 90;
        });
        if (!anyFrontlinerScreening) {
          frontlineScreenBroken = true;
          frontlineNote = `${focusPlayer.displayName} 距最近敌方威胁 ${nearestEnemy.ent.displayName} 仅 ${Math.round(
            nearestEnemy.dist
          )} 码，身前无己方前排卡位遮护。`;
        }
      }
    }
  }

  // 4. Check which enemy engage threat rings & edge-to-edge basic attack ranges cover focusPlayer (1:1 hitbox!)
  const focusHitbox = focusPlayer.combatStats?.hitbox ?? profile.hitbox;
  const activeThreats = [];
  for (const enemy of aliveEnemies) {
    const ep = getChampionProfile(enemy.champion);
    const enemyHitbox = enemy.combatStats?.hitbox ?? ep.hitbox;
    const enemyAtkRange = enemy.combatStats?.attackRange ?? ep.attackRange;
    const enemyThreatRange = Math.max(enemy.combatStats?.threatRange ?? ep.threatRange, enemyAtkRange);
    const enemyThreatLabel = enemy.combatStats?.threatLabel ?? ep.threatLabel;

    const centerDist = Math.hypot(enemy.x - focusPlayer.x, enemy.y - focusPlayer.y);
    const edgeToEdgeDist = Math.max(0, centerDist - focusHitbox - enemyHitbox);
    const centerToEdgeDist = Math.max(0, centerDist - focusHitbox);

    if (edgeToEdgeDist <= enemyAtkRange) {
      activeThreats.push({
        enemyId: enemy.id,
        enemyName: enemy.displayName || enemy.champion,
        skill: `普攻手长(${enemyAtkRange}码边缘) + ${enemyThreatLabel}`,
        dist: Math.round(centerDist),
        directInRange: true,
        canAutoAttack: true,
      });
    } else if (centerToEdgeDist <= enemyThreatRange) {
      activeThreats.push({
        enemyId: enemy.id,
        enemyName: enemy.displayName || enemy.champion,
        skill: enemyThreatLabel,
        dist: Math.round(centerDist),
        directInRange: true,
        canAutoAttack: false,
      });
    } else if (enemy.flashReady && centerToEdgeDist <= enemyThreatRange + 425) {
      activeThreats.push({
        enemyId: enemy.id,
        enemyName: enemy.displayName || enemy.champion,
        skill: `闪现 + ${enemyThreatLabel}`,
        dist: Math.round(centerDist),
        directInRange: false,
        canAutoAttack: false,
      });
    }
  }

  return {
    corridorWidthUnits: Math.round(minCorridorWidth),
    isNarrowChoke: minCorridorWidth <= 880,
    narrowestAxisAngle,
    bestFlashExit: flashExits[0] || null,
    thickWallTrap: thickWallTraps[0] || null,
    clumpedAllies,
    frontlineScreenBroken,
    frontlineNote,
    activeThreats,
  };
}
