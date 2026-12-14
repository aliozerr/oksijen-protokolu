import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  balance,
  barriers,
  canWitnessAction,
  findReachableStation,
  hasLineOfSight,
  moveCircle,
  OP_ROSTER,
  resolveCircleAABB,
  roomAt,
  sector07,
  SLED_RAIL_LENGTH_M,
  SLED_RECOIL_PROGRESS_DROP,
  type Point,
} from "@oksijen/shared";
import { MatchEngine } from "../src/simulation/matchEngine";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const ENGINE_DIR = path.join(REPO_ROOT, "apps/client/src/engine");
const STYLES_DIR = path.join(REPO_ROOT, "apps/client/src/styles");

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), "utf8");
}

test("Gate 4: all 8 spawns, 14 door centers and 21 stations remain 100% reachable from (0, 0) lift", () => {
  const { radiusM } = balance.movement;
  const open = (p: Point) => barriers.every(box => resolveCircleAABB(p, radiusM, box) === p);

  const key = (p: Point) => `${Math.round(p.x * 4)},${Math.round(p.z * 4)}`;
  const queue: Point[] = [{ x: 0, z: 0 }];
  const visited = new Set<string>([key({ x: 0, z: 0 })]);

  for (const current of queue) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next: Point = { x: current.x + dx / 4, z: current.z + dz / 4 };
      assert.ok(
        Math.abs(next.x) <= sector07.width / 2 && Math.abs(next.z) <= sector07.depth / 2,
        `BFS escaped sector bounds at (${next.x}, ${next.z})`,
      );
      const nextKey = key(next);
      if (visited.has(nextKey) || !open(next)) continue;
      visited.add(nextKey);
      queue.push(next);
    }
  }

  assert.equal(sector07.spawns.length, 8, "Expected exactly 8 operator spawn points");
  assert.equal(sector07.doors.length, 14, "Expected exactly 14 door thresholds");
  assert.equal(sector07.stations.length, 21, "Expected exactly 21 interactive stations");

  for (const spawn of sector07.spawns) {
    assert.equal(roomAt(spawn)?.id, "06", `Spawn (${spawn.x}, ${spawn.z}) must be in room 06`);
    assert.ok(open(spawn) && visited.has(key(spawn)), `Spawn unreachable: ${JSON.stringify(spawn)}`);
  }

  for (const door of sector07.doors) {
    assert.ok(open(door) && visited.has(key(door)), `Door unreachable: ${door.id}`);
  }

  for (const station of sector07.stations) {
    assert.equal(
      roomAt(station)?.id,
      station.roomId,
      `Station ${station.id} outside declared room ${station.roomId}`,
    );
    assert.ok(open(station) && visited.has(key(station)), `Station unreachable: ${station.id}`);
    const found = findReachableStation(station, 2.4, sector07.stations);
    assert.equal(found?.id, station.id, `Station ${station.id} not interactable from its own coords`);
  }
});

test("Gate 4: armored glass blocks movement but transmits sight rays & 110° witness cone; walls block both", () => {
  assert.equal(sector07.windows.length, 11, "Expected 11 armored glass windows");
  assert.ok(sector07.windows.every(w => w.blocksSight === false), "Every window must transmit sight");
  assert.ok(sector07.walls.every(w => w.blocksSight === true), "Every opaque wall must block sight");
  assert.equal(balance.visibility.flashlightDegrees, 110);
  assert.equal(balance.visibility.armoredGlassTransmitsLight, true);

  const { radiusM } = balance.movement;
  const fov = balance.visibility.flashlightDegrees;

  // Armored glass G7 (x = 6.5, z = 4, width = 0.18): blocks movement, transmits LOS + 110° witness cone
  const glassFrom = { x: 5, z: 4 };
  const glassTo = { x: 8, z: 4 };
  const glassMove = moveCircle(glassFrom, { x: 3, z: 0 }, radiusM, barriers);
  const expectedStopX = 6.5 - 0.18 / 2 - radiusM; // 6.05
  assert.ok(
    Math.abs(glassMove.x - expectedStopX) < 1e-6,
    `Expected glass stop at x=${expectedStopX}, got ${glassMove.x}`,
  );
  assert.equal(hasLineOfSight(glassFrom, glassTo, barriers), true);

  // Viewer facing +X (yaw = PI/2) sees target through G7 within 110° cone
  assert.equal(
    canWitnessAction({ ...glassFrom, yaw: Math.PI / 2 }, glassTo, barriers, fov),
    true,
    "110° cone must witness action straight through armored glass G7",
  );
  // Viewer angled 50° off axis (still inside ±55° half-angle of 110° cone) still witnesses
  assert.equal(
    canWitnessAction({ ...glassFrom, yaw: Math.PI / 2 - (50 * Math.PI) / 180 }, glassTo, barriers, fov),
    true,
    "Target 50° off-axis must stay inside 110° cone",
  );
  // Viewer angled 60° off axis (outside ±55° half-angle of 110° cone) cannot witness
  assert.equal(
    canWitnessAction({ ...glassFrom, yaw: Math.PI / 2 - (60 * Math.PI) / 180 }, glassTo, barriers, fov),
    false,
    "Target 60° off-axis must fall outside 110° cone",
  );
  // Viewer facing away (-X) cannot witness
  assert.equal(
    canWitnessAction({ ...glassFrom, yaw: -Math.PI / 2 }, glassTo, barriers, fov),
    false,
  );

  // Additional armored glass panes: G2 (west x=-6.5, z=-4) & G10 (north x=0, z=-13.6)
  assert.equal(hasLineOfSight({ x: -5, z: -4 }, { x: -8, z: -4 }, barriers), true);
  assert.equal(
    canWitnessAction({ x: -5, z: -4, yaw: -Math.PI / 2 }, { x: -8, z: -4 }, barriers, fov),
    true,
  );
  assert.equal(hasLineOfSight({ x: -2, z: -13.6 }, { x: 2, z: -13.6 }, barriers), true);
  assert.equal(
    canWitnessAction({ x: -2, z: -13.6, yaw: Math.PI / 2 }, { x: 2, z: -13.6 }, barriers, fov),
    true,
  );

  // Opaque walls block BOTH movement and sight/witnessing (W24 at x=6.5, z=5.9; W10 at x=-6.5, z=5.9; W33 at x=0, z=-17.1)
  const wallFrom = { x: 5, z: 5.8 };
  const wallTo = { x: 8, z: 5.8 };
  const wallMove = moveCircle(wallFrom, { x: 3, z: 0 }, radiusM, barriers);
  assert.ok(wallMove.x < 6.5, "Opaque wall W24 must block movement");
  assert.equal(hasLineOfSight(wallFrom, wallTo, barriers), false);
  assert.equal(
    canWitnessAction({ ...wallFrom, yaw: Math.PI / 2 }, wallTo, barriers, fov),
    false,
    "Opaque wall W24 must block 110° witness cone",
  );
  assert.equal(hasLineOfSight({ x: -5, z: 5.8 }, { x: -8, z: 5.8 }, barriers), false);
  assert.equal(hasLineOfSight({ x: -2, z: -17.1 }, { x: 2, z: -17.1 }, barriers), false);
});

test("Gate 4: rails, manual brakes, 5 O2 gauge segments, 2.00 m recoil and 12% blackout invariants hold", () => {
  const westRail = sector07.rails.find(r => r.side === "west");
  const eastRail = sector07.rails.find(r => r.side === "east");
  assert.ok(westRail && eastRail, "Both west and east pneumatic rails must exist");

  const westSpan = Math.hypot(westRail.end.x - westRail.start.x, westRail.end.z - westRail.start.z);
  const eastSpan = Math.hypot(eastRail.end.x - eastRail.start.x, eastRail.end.z - eastRail.start.z);
  assert.ok(Math.abs(westSpan - SLED_RAIL_LENGTH_M) < 1e-6);
  assert.ok(Math.abs(eastSpan - SLED_RAIL_LENGTH_M) < 1e-6);
  assert.equal(westRail.start.z, 0);
  assert.equal(eastRail.start.z, 0);

  const brakeWest = sector07.stations.find(s => s.id === "brake-west");
  const brakeEast = sector07.stations.find(s => s.id === "brake-east");
  const cartWest = sector07.stations.find(s => s.id === "cart-west");
  const cartEast = sector07.stations.find(s => s.id === "cart-east");
  assert.equal(brakeWest?.roomId, "05");
  assert.equal(brakeEast?.roomId, "07");
  assert.equal(cartWest?.roomId, "05");
  assert.equal(cartEast?.roomId, "07");

  assert.equal(balance.oxygen.gaugeSegments, 5, "Rear O2 backpack gauge must have exactly 5 segments");
  assert.equal(balance.oxygen.criticalFloorPercent, 1);
  assert.equal(balance.sabotage.sledRecoil.slideM, 2, "Sled recoil must be locked at 2.00 m");
  assert.equal(balance.sabotage.sledRecoil.warningSeconds, 3);
  assert.equal(balance.sabotage.sledRecoil.manualBrake, true);
  assert.equal(balance.sabotage.fusePull.emergencyLightFraction, 0.12);
  assert.ok(Math.abs(SLED_RECOIL_PROGRESS_DROP - (2 / SLED_RAIL_LENGTH_M) * 100) < 1e-9);

  // Verify live MatchEngine recoil drops exactly 2.00 m unless brake is held
  const engine = new MatchEngine();
  for (let i = 0; i < 4; i++) {
    engine.join(String(i));
    engine.setReady(String(i), true);
  }
  assert.ok(engine.tryStart(() => 42));
  engine.state.westSledProgress = 50;
  engine.state.eastSledProgress = 50;

  const p0 = engine.state.players.get("0")!;
  const p1 = engine.state.players.get("1")!;
  p0.x = brakeWest!.x;
  p0.z = brakeWest!.z;
  p1.x = brakeEast!.x;
  p1.z = brakeEast!.z;

  // Trigger west recoil (unbraked) and east recoil (braked during warning)
  engine.input("0", { seq: 1, moveX: 0, moveZ: 0, yaw: 0, interact: false, sabotage: true });
  engine.input("1", { seq: 1, moveX: 0, moveZ: 0, yaw: 0, interact: false, sabotage: true });
  engine.step();
  assert.equal(engine.state.westRecoilWarning, 3);
  assert.equal(engine.state.eastRecoilWarning, 3);

  for (let t = 2; t <= 61; t++) {
    engine.input("0", { seq: t, moveX: 0, moveZ: 0, yaw: 0, interact: false, sabotage: false });
    engine.input("1", { seq: t, moveX: 0, moveZ: 0, yaw: 0, interact: true, sabotage: false });
    engine.step();
  }

  assert.ok(
    Math.abs(engine.state.westSledProgress - (50 - SLED_RECOIL_PROGRESS_DROP)) < 1e-4,
    `Expected unbraked west sled to drop by 2.00 m (${SLED_RECOIL_PROGRESS_DROP.toFixed(2)}%), got ${engine.state.westSledProgress}`,
  );
  assert.equal(
    engine.state.eastSledProgress,
    50,
    "Holding manual brake on east rail must fully cancel 2.00 m recoil",
  );
});

test("Gate 4: source-level verification of HeadMesh, CeilingGroup, GLTFLoader, toneMapping, CSS and O2 textures", () => {
  const operatorSrc = readRepoFile("apps/client/src/engine/operator.ts");
  const sectorSrc = readRepoFile("apps/client/src/engine/sector.ts");
  const sceneSrc = readRepoFile("apps/client/src/engine/IsometricScene.ts");
  const loaderSrc = readRepoFile("apps/client/src/engine/assetLoader.ts");

  // 1. HeadMesh preserved in operator.ts
  assert.match(operatorSrc, /["']HeadMesh["']/, "operator.ts must name its helmet/head rig node HeadMesh");

  // 2. CeilingGroup preserved in sector.ts & synced to firstPerson mode in IsometricScene.ts
  assert.match(sectorSrc, /["']CeilingGroup["']/, "sector.ts must expose a CeilingGroup node");
  assert.match(sceneSrc, /["']CeilingGroup["']/, "IsometricScene.ts must sync CeilingGroup visibility");
  assert.match(sceneSrc, /mode === "firstPerson"/, "IsometricScene.ts must tie CeilingGroup visibility to firstPerson mode");

  // 3. ToneMapping & SRGBColorSpace + 12% blackout dimming preserved in IsometricScene.ts
  assert.match(sceneSrc, /ACESFilmicToneMapping/, "IsometricScene.ts must enable ACESFilmicToneMapping");
  assert.match(sceneSrc, /toneMappingExposure\s*=\s*1\.12/, "IsometricScene.ts must set toneMappingExposure = 1.12");
  assert.match(sceneSrc, /SRGBColorSpace/, "IsometricScene.ts must set SRGBColorSpace on WebGLRenderer");
  assert.match(sceneSrc, /emergencyLightFraction/, "IsometricScene.ts must preserve 12% blackout dimming");

  // 4. GLTFLoader, tryLoadGlbAsset, validateRigNodes & full AssetKey registry in assetLoader.ts
  assert.match(
    loaderSrc,
    /from\s+["']three\/examples\/jsm\/loaders\/GLTFLoader\.js["']/,
    "assetLoader.ts must import GLTFLoader from three/examples/jsm/loaders/GLTFLoader.js",
  );
  assert.match(loaderSrc, /export\s+async\s+function\s+tryLoadGlbAsset\b/);
  assert.match(loaderSrc, /export\s+function\s+validateRigNodes\b/);

  const requiredAssetKeys = [
    "sector07",
    "pod",
    "reactor",
    "pump",
    "bank",
    "sled-west",
    "sled-east",
    ...OP_ROSTER.map((_, i) => `op-0${i + 1}`),
  ];
  for (const key of requiredAssetKeys) {
    assert.ok(
      loaderSrc.includes(`${key}.glb`),
      `assetLoader.ts registry missing .glb mapping for "${key}"`,
    );
  }

  // 5. Zero backdrop-filter in all client stylesheets
  const cssFiles = fs.readdirSync(STYLES_DIR).filter(f => f.endsWith(".css"));
  assert.ok(cssFiles.length > 0, "Expected at least one CSS file in apps/client/src/styles");
  for (const cssFile of cssFiles) {
    const css = fs.readFileSync(path.join(STYLES_DIR, cssFile), "utf8");
    assert.equal(
      /backdrop-filter/i.test(css),
      false,
      `${cssFile} must have 0 backdrop-filter rules`,
    );
  }

  // 6. Zero broken/clipped O₂ subscript strings in 3D engine canvas textures & scene files
  const engineFiles = fs.readdirSync(ENGINE_DIR).filter(f => f.endsWith(".ts"));
  assert.ok(engineFiles.length >= 6);
  for (const file of engineFiles) {
    const src = fs.readFileSync(path.join(ENGINE_DIR, file), "utf8");
    // Strip explicit regex sanitizers (e.g. .replace(/O₂/g, "O2").replace(/₂/g, "2"))
    const withoutSanitizers = src.replace(/\/[^/\n]*₂[^/\n]*\/[gimsuy]*/g, "");
    // Strip comments so prose comments don't trigger false positives; verify all runtime strings/templates
    const withoutComments = withoutSanitizers
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    assert.equal(
      withoutComments.includes("₂"),
      false,
      `3D engine file ${file} must not emit clipped Unicode subscript O₂/₂ in runtime textures or labels`,
    );
  }
});
