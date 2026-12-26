/// <reference types="node" />
// The sample worlds every engine writer is run against, and the smoke tests'
// fixtures: with WORLD_FIXTURES_OUT set, the bundles are written there as an
// export would write them (files, plus the robot folders copied in), with a
// `<bundle>.smoke.json` beside each saying what the engine should find once
// the world has settled (tools/*_smoke.* read it). Without it, this only
// checks that the bundles build. The robots come from PlastikCAD's reference
// fixtures (ROBOT_FIXTURES, default ../Quick_CAD/fixtures/out); when those
// are missing the worlds hold props only.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assetOf, emptyWorld, isProp } from '../model/types';
import type { Asset, PartAsset, Placed, RobotFormat, Terrain, Vec3, World } from '../model/types';
import { buildPart, partById, settle } from '../parts/library';
import { serializeWorld } from '../model/file';
import { inspectPackage } from '../robot/package';
import type { PackageFiles } from '../robot/package';
import { boundsOf } from './export';
import type { ExportBundle, Resolved, ResolvedMesh } from './export';
import { identifier } from './format';
import { gazeboBundle } from './gazebo';
import { heightAt, rollingField } from './heightmap';
import { dab } from '../terrain/brush';
import { mujocoBundle } from './mjcf';
import { isaacBundle } from './usda';
import { blenderBundle } from './glb';

const OUT = process.env.WORLD_FIXTURES_OUT ? resolve(process.env.WORLD_FIXTURES_OUT) : null;
const ROBOTS = resolve(process.env.ROBOT_FIXTURES ?? '../Quick_CAD/fixtures/out');

const CRATE = 0.6; // m, the edge of the crate

/**
 * A crate as PlastikCAD would export it: a GLB in meters, Y up, its base on
 * y = 0, with flat normals and one coloured material. Written by hand here so
 * the fixtures need no three.js; the triangles come back Z up as the loaders
 * in io/meshes.ts would give them.
 */
function crateGlb(edge: number, rgb: Vec3): ResolvedMesh {
  const h = edge / 2;
  const center: Vec3 = [0, h, 0];
  const axis = (i: number): Vec3 => [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < 3; i++) {
    for (const s of [1, -1]) {
      const n = axis(i).map((v) => v * s) as Vec3;
      let u = axis((i + 1) % 3);
      let v = axis((i + 2) % 3);
      if (s < 0) [u, v] = [v, u];
      const base = positions.length / 3;
      for (const [a, b] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]) {
        positions.push(...center.map((c, k) => c + n[k] * h + u[k] * a * h + v[k] * b * h));
        normals.push(...n);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const min = [0, 1, 2].map((k) => Math.min(...positions.filter((_, j) => j % 3 === k)));
  const max = [0, 1, 2].map((k) => Math.max(...positions.filter((_, j) => j % 3 === k)));
  const pos = new Float32Array(positions);
  const nor = new Float32Array(normals);
  const idx = new Uint16Array(indices);
  const bin = new Uint8Array(pos.byteLength + nor.byteLength + idx.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(nor.buffer), pos.byteLength);
  bin.set(new Uint8Array(idx.buffer), pos.byteLength + nor.byteLength);
  const json = JSON.stringify({
    asset: { version: '2.0', generator: 'PlastikWorld fixtures' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Crate' }],
    meshes: [{ name: 'Crate', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: 'Paint', pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor: 0, roughnessFactor: 0.8 } }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962 },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: nor.byteLength, target: 34962 },
      { buffer: 0, byteOffset: pos.byteLength + nor.byteLength, byteLength: idx.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nor.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: idx.length, type: 'SCALAR' },
    ],
  });
  const pad4 = (n: number) => (4 - (n % 4)) % 4;
  const jsonBytes = new TextEncoder().encode(json);
  const jsonLen = jsonBytes.length + pad4(jsonBytes.length);
  const binLen = bin.byteLength + pad4(bin.byteLength);
  const glb = new Uint8Array(12 + 8 + jsonLen + 8 + binLen);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.byteLength, true);
  view.setUint32(12, jsonLen, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.set(jsonBytes, 20);
  glb.fill(0x20, 20 + jsonBytes.length, 20 + jsonLen);
  view.setUint32(20 + jsonLen, binLen, true);
  view.setUint32(24 + jsonLen, 0x004e4942, true);
  glb.set(bin, 28 + jsonLen);
  // Z up for the writers: glTF's (x, y, z) is the world's (x, -z, y).
  const zup = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    zup[i] = pos[i];
    zup[i + 1] = -pos[i + 2];
    zup[i + 2] = pos[i + 1];
  }
  const data = { positions: zup, indices: new Uint32Array(indices), colors: null };
  return { glb, data, bounds: boundsOf(data) };
}

/** A folder on disk as inspectPackage reads it. */
function folderFiles(dir: string): PackageFiles {
  const paths: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else paths.push(relative(dir, p).split(sep).join('/'));
    }
  };
  walk(dir);
  return { paths, read: async (p) => new Uint8Array(readFileSync(join(dir, p))) };
}

// The Gazebo model and the ROS package are both named reference_rover, and a
// world's bundle has one folder per name: Gazebo takes the model on the hills
// and leaves the package out with a note, while Isaac, which reads the package
// alone, gets a hill to climb from it. The yaw is for the flat yard; on the
// hills each rover is turned to face uphill.
const ROVERS: { id: string; folder: string; worlds: string[]; place: Vec3; yaw: number }[] = [
  { id: 'rover_sdf', folder: 'sdf/reference_rover', worlds: ['Smoke Hills'], place: [0, 0, 0], yaw: 0 },
  { id: 'rover_ros', folder: 'ros/reference_rover', worlds: ['Smoke Flat', 'Smoke Hills'], place: [0, 0, 0], yaw: 1 },
  { id: 'rover_mjcf', folder: 'reference_rover', worlds: ['Smoke Flat', 'Smoke Hills'], place: [0, -4, 0], yaw: -1 },
];

/**
 * Which way a robot's "forward" points in its own frame, as an angle from its
 * +X axis: a ROS package faces +X (base_footprint, as ROS expects, and the
 * URDF importer keeps it for Isaac); PlastikCAD's Gazebo model and MuJoCo
 * exports keep the design axes, where forward is +Y (the Gazebo smoke test
 * found this: the model drove 90° off an +X heading).
 */
const forwardOf = (format: RobotFormat): number => (format === 'ros' ? 0 : Math.PI / 2);

/** The direction of steepest ascent at (x, y), as a yaw; 0 on flat ground. */
function uphill(terrain: Terrain, x: number, y: number): number {
  const d = 0.5;
  const gx = heightAt(terrain, x + d, y) - heightAt(terrain, x - d, y);
  const gy = heightAt(terrain, x, y + d) - heightAt(terrain, x, y - d);
  return Math.hypot(gx, gy) < 1e-6 ? 0 : Math.atan2(gy, gx);
}

/** How a smoke test drives a robot: a twist on cmd_vel where the engine takes one, the wheels told a rate where it does not. */
const DRIVE = { speed: 0.4, wheelRate: 20, seconds: 4, mustMove: 1.0 };

/**
 * Where to start a rover on the hills: a spot on a steady, moderate slope
 * (the middle of the field is a clearing), clear of everything placed and
 * with the way uphill clear too, so that driven forward for the test it
 * visibly climbs without having to clear a crate.
 */
function slopeSpot(terrain: Terrain, taken: [number, number][], downhillClear = 0, room = 1.5): [number, number] {
  const clear = (x: number, y: number, r: number) => taken.every(([tx, ty]) => Math.hypot(tx - x, ty - y) >= r);
  for (let x = -8; x <= 8; x += 0.5) {
    for (let y = -8; y <= 8; y += 0.5) {
      const yaw = uphill(terrain, x, y);
      const rise = (d: number) => heightAt(terrain, x + d * Math.cos(yaw), y + d * Math.sin(yaw)) - heightAt(terrain, x, y);
      const slope = rise(1) - rise(0);
      if (slope < 0.06 || slope > 0.14) continue;
      if (Math.abs(x + 3 * Math.cos(yaw)) > 9 || Math.abs(y + 3 * Math.sin(yaw)) > 9) continue;
      // A steady climb all the way: higher at every meter along the path.
      if (!(rise(1) < rise(2) && rise(2) < rise(3) && rise(3) > 0.15)) continue;
      if (![0, 1, 2, 3].every((d) => clear(x + d * Math.cos(yaw), y + d * Math.sin(yaw), d === 0 ? room : 1.5))) continue;
      // Something that will slide needs the way downhill clear too, and to stay on the terrain.
      if (downhillClear > 0 && ![1, 2, 3, 4].every((d) => d > downhillClear || (clear(x - d * Math.cos(yaw), y - d * Math.sin(yaw), 1.5) && Math.abs(x - d * Math.cos(yaw)) < 10 && Math.abs(y - d * Math.sin(yaw)) < 10))) continue;
      return [x, y];
    }
  }
  throw new Error('no slope on the hills to start a rover on');
}

async function robotAssets(): Promise<Asset[]> {
  const assets: Asset[] = [];
  for (const rover of ROVERS) {
    const dir = join(ROBOTS, rover.folder);
    if (!existsSync(dir)) continue;
    const folder = folderFiles(dir);
    const info = await inspectPackage(folder);
    if (!info) throw new Error(`${dir} is not a robot package`);
    // The package's files travel with the world, as an import in the app would carry them.
    const files: Record<string, Uint8Array> = {};
    for (const p of folder.paths) files[p] = await folder.read(p);
    assets.push({ kind: 'robot', id: rover.id, name: `Rover ${info.format.toUpperCase()}`, format: info.format, source: { name: rover.folder.split('/').pop()!, path: dir, size: 0 }, modelName: info.modelName, entry: info.entry, rootBody: info.rootBody, usd: info.usd, files });
  }
  return assets;
}

/**
 * Where to drop the test crate on the hills: a gentle spot whose height differs
 * most from its mirror images, so a heightmap written upside down, mirrored or
 * transposed lands the crate at a visibly wrong height.
 */
function tellingSpot(terrain: Terrain): Vec3 {
  let best: Vec3 = [3, 3, 0];
  let bestScore = -1;
  const reach = Math.min(terrain.size[0], terrain.size[1]) / 2 - 2;
  for (let x = -reach; x <= reach; x += 0.5) {
    for (let y = -reach; y <= reach; y += 0.5) {
      if (Math.hypot(x, y) < 3) continue;
      const h = heightAt(terrain, x, y);
      const slope = Math.max(Math.abs(heightAt(terrain, x + 0.3, y) - heightAt(terrain, x - 0.3, y)), Math.abs(heightAt(terrain, x, y + 0.3) - heightAt(terrain, x, y - 0.3))) / 0.6;
      if (slope > 0.12) continue;
      // Gentle a meter around as well: the top of the sculpted mound is level only at its very point, and a crate
      // dropped there bounces off down the side in PhysX.
      const around = [heightAt(terrain, x + 1, y), heightAt(terrain, x - 1, y), heightAt(terrain, x, y + 1), heightAt(terrain, x, y - 1)];
      if (around.some((o) => Math.abs(o - h) > 0.2)) continue;
      const score = Math.min(...[heightAt(terrain, x, -y), heightAt(terrain, -x, y), heightAt(terrain, y, x), heightAt(terrain, -x, -y)].map((o) => Math.abs(h - o)));
      if (score > bestScore) {
        bestScore = score;
        best = [x, y, h];
      }
    }
  }
  return best;
}

/**
 * Six spots where the ground height is checked: clear of everything else and
 * nearly level, so a small crate dropped there rests on its base, at heights
 * spread over the terrain's range.
 */
function probeSpots(terrain: Terrain, avoid: Vec3): [number, number][] {
  const candidates: { xy: [number, number]; h: number }[] = [];
  for (let x = -9; x <= 9; x += 0.5) {
    for (let y = -9; y <= 9; y += 0.5) {
      if (Math.hypot(x, y) < 4.5 || Math.hypot(x - avoid[0], y - avoid[1]) < 1.5) continue;
      const slope = Math.max(Math.abs(heightAt(terrain, x + 0.2, y) - heightAt(terrain, x - 0.2, y)), Math.abs(heightAt(terrain, x, y + 0.2) - heightAt(terrain, x, y - 0.2))) / 0.4;
      if (slope < 0.06) candidates.push({ xy: [x, y], h: heightAt(terrain, x, y) });
    }
  }
  candidates.sort((a, b) => a.h - b.h || a.xy[0] - b.xy[0] || a.xy[1] - b.xy[1]);
  const spots: [number, number][] = [];
  for (let i = 0; i < 6 && candidates.length; i++) {
    // Spread over the heights, each at least two meters from the ones before.
    const want = candidates[Math.round((i / 5) * (candidates.length - 1))];
    const pick = [...candidates].sort((a, b) => Math.abs(a.h - want.h) - Math.abs(b.h - want.h)).find((c) => spots.every(([x, y]) => Math.hypot(c.xy[0] - x, c.xy[1] - y) >= 2));
    if (pick) spots.push(pick.xy);
  }
  return spots;
}

const physics = (free: boolean, collision: Placed['physics']['collision'], mass = 1) => ({ static: !free, mass, friction: 0.8, collision });

/** The two worlds: the same yard on flat ground and on rolling hills. */
async function yards(): Promise<{ worlds: World[]; resolved: Resolved }> {
  const robots = await robotAssets();
  const crate = crateGlb(CRATE, [0.76, 0.52, 0.2]);
  const worlds: World[] = [];
  for (const kind of ['plane', 'heightmap'] as const) {
    const world = emptyWorld(kind === 'plane' ? 'Smoke Flat' : 'Smoke Hills');
    if (kind === 'heightmap') {
      world.terrain = { kind, size: [24, 24], friction: 1, rows: 65, cols: 65, heights: rollingField(65, 65, 1.5) };
      // Sculpted as a user would: a mound raised in one corner and a terrace flattened in another, so the
      // engines also see brushed ground, not only the generated field.
      for (let i = 0; i < 15; i++) dab(world.terrain, { kind: 'raise', radius: 2.5, strength: 1, target: 0 }, -7, 7, 0.1);
      for (let i = 0; i < 30; i++) dab(world.terrain, { kind: 'flatten', radius: 2.5, strength: 1, target: 0 }, 7, -7, 0.1, 0.9);
    }
    const ground = (x: number, y: number) => heightAt(world.terrain, x, y);
    const at = (x: number, y: number, lift: number, yaw = 0, roll = 0): Placed['pose'] => ({ xyz: [x, y, ground(x, y) + lift], rpy: [roll, 0, yaw] });
    world.assets.push({ kind: 'mesh', id: 'crate', name: 'Crate', source: { name: 'Crate.glb', path: null, size: crate.glb!.byteLength }, data: crate.glb! }, ...robots);
    const spot = tellingSpot(world.terrain);
    world.objects.push(
      { id: 'o1', name: 'Fixed crate', asset: 'crate', pose: at(2, 1, 0, 0.5), scale: 1, physics: physics(false, 'mesh') },
      { id: 'o2', name: 'Loose crate', asset: 'crate', pose: at(3, -1, 1), scale: 0.5, physics: physics(true, 'box', 2.5) },
      // On the hills the tumbling crate collides as its box: Gazebo cannot settle a moving triangle mesh on a
      // heightmap, and its writer says so in a note; the flat yard keeps the mesh.
      { id: 'o3', name: 'Tumbling crate', asset: 'crate', pose: at(-2, 1, 1.5, 0.3, 0.4), scale: 1, physics: physics(true, kind === 'plane' ? 'mesh' : 'box', 8) },
      { id: 'o4', name: 'Hill crate', asset: 'crate', pose: at(spot[0], spot[1], 1), scale: 0.5, physics: physics(true, 'box', 2.5) },
      { id: 'o5', name: 'Ghost crate', asset: 'crate', pose: at(-3, -2, 0.2), scale: 1, physics: physics(false, 'none') },
    );
    // Half crates set down just over the probe spots: where each one comes to rest is the engine's ground height
    // there. They start low so they land on their base instead of bouncing off down the hill, and they are no
    // smaller than this because a small box on a heightfield's triangles rocks on an edge for seconds in MuJoCo.
    const probes = probeSpots(world.terrain, spot);
    probes.forEach(([x, y], i) => world.objects.push({ id: `probe${i + 1}`, name: `Probe ${i + 1}`, asset: 'crate', pose: at(x, y, 0.1), scale: 0.5, physics: physics(true, 'box', 1) }));
    const taken: [number, number][] = world.objects.map((o) => [o.pose.xyz[0], o.pose.xyz[1]]);
    for (const rover of ROVERS) {
      const asset = robots.find((r) => r.id === rover.id);
      if (!asset || asset.kind !== 'robot' || !rover.worlds.includes(world.name)) continue;
      // On the hills the rover starts on a slope facing uphill, so the drive test can see it climb.
      const [x, y] = kind === 'plane' ? [rover.place[0], rover.place[1]] : slopeSpot(world.terrain, taken);
      const yaw = kind === 'plane' ? rover.yaw : uphill(world.terrain, x, y) - forwardOf(asset.format);
      world.objects.push({ id: `p_${rover.id}`, name: asset.name, asset: rover.id, pose: at(x, y, 0.05, yaw), scale: 1, physics: physics(true, 'mesh') });
      taken.push([x, y], [x + 1.5 * Math.cos(yaw + forwardOf(asset.format)), y + 1.5 * Math.sin(yaw + forwardOf(asset.format))], [x + 3 * Math.cos(yaw + forwardOf(asset.format)), y + 3 * Math.sin(yaw + forwardOf(asset.format))]);
    }
    if (kind === 'heightmap') {
      // Two surface zones on slopes, ice and rubber, with a half crate set down on each: the one on ice must
      // slide, the one on rubber must hold, in every engine (how each combines two frictions was found this way).
      world.materials.push({ id: 'ice', name: 'Ice', friction: 0.05, restitution: 0.02, color: [0.75, 0.88, 0.95] }, { id: 'rubber', name: 'Rubber', friction: 1.2, restitution: 0.3, color: [0.1, 0.1, 0.1] });
      for (const [id, material] of [
        ['ice', 'ice'],
        ['rubber', 'rubber'],
      ] as const) {
        // A 3 m zone must not reach under a probe, which rocks on its edge: room for its half-width and the probe's.
        const [x, y] = slopeSpot(world.terrain, taken, 4, 2.6);
        world.zones.push({ id: `zone_${id}`, name: `${material[0].toUpperCase()}${material.slice(1)} patch`, material, rect: [x - 1.5, y - 1.5, x + 1.5, y + 1.5] });
        world.objects.push({ id: `slider_${id}`, name: `Slider ${id}`, asset: 'crate', pose: at(x, y, 0.1), scale: 0.5, physics: physics(true, 'box', 1) });
        if (id === 'ice') {
          // A waxed crate beside it, across the slope, with a friction as low as the ice: Gazebo's DART drops the
          // friction set on a mesh (the zone, on this heightmap), so there the plain crate holds and only this one slides.
          const across = uphill(world.terrain, x, y) + Math.PI / 2;
          const waxed = { ...physics(true, 'box', 1), friction: 0.05 };
          world.objects.push({ id: 'slider_waxed', name: 'Slider waxed', asset: 'crate', pose: at(x + 0.9 * Math.cos(across), y + 0.9 * Math.sin(across), 0.1), scale: 0.5, physics: waxed });
        }
        taken.push([x, y], [x + 2, y], [x - 2, y], [x, y + 2], [x, y - 2]);
      }
    }
    world.spawns.push({ id: 's1', name: 'Start', pose: at(0, 0, 0) });
    worlds.push(world);
  }
  const resolved: Resolved = { meshes: { crate } };
  worlds.push(rooms(robots, resolved));
  worlds.push(windy(resolved));
  return { worlds, resolved };
}

/**
 * The fourth world: a strong wind over flat ground, at dusk in fog (so the
 * sky and fog go through every engine's reader too). A light crate must be
 * blown along in Gazebo and MuJoCo and stay put in Isaac, which has no wind;
 * a heavy one stays put everywhere.
 */
function windy(resolved: Resolved): World {
  const world = emptyWorld('Smoke Wind');
  world.environment = { sky: 'dusk', fog: { color: [0.7, 0.7, 0.75], start: 10, end: 80 }, wind: [8, 0, 0] };
  const def = partById('crate')!;
  for (const [id, size] of [
    ['leaf', 0.3],
    ['anvil', 0.6],
  ] as const) {
    const asset: PartAsset = { kind: 'part', id, name: id === 'leaf' ? 'Light crate' : 'Heavy crate', part: 'crate', params: settle(def, { size }), source: { name: 'Parts library', path: null, size: 0 } };
    const { pieces, merged } = buildPart(def, asset.params);
    resolved.meshes[id] = { glb: null, data: merged, bounds: boundsOf(merged), pieces };
    world.assets.push(asset);
  }
  world.objects.push(
    { id: 'leaf1', name: 'Light crate', asset: 'leaf', pose: { xyz: [-3, 0, 0.01], rpy: [0, 0, 0] }, scale: 1, physics: { static: false, mass: 0.2, friction: 0.3, collision: 'box' } },
    { id: 'anvil1', name: 'Heavy crate', asset: 'anvil', pose: { xyz: [-3, 3, 0.01], rpy: [0, 0, 0] }, scale: 1, physics: { static: false, mass: 200, friction: 0.8, collision: 'box' } },
  );
  return world;
}

/**
 * The third world: pieces from the parts library on flat ground. A room with
 * a doorway in its +X wall, the rovers inside it facing the door, so that the
 * drive test takes them through it (a jamb in the way shows as a short run);
 * a ramp, stairs and a barrier standing about; a cone and a crate loose.
 */
function rooms(robots: Asset[], resolved: Resolved): World {
  const world = emptyWorld('Smoke Rooms');
  const part = (id: string, name: string, kind: string, params: Record<string, number>): PartAsset => {
    const def = partById(kind)!;
    const asset: PartAsset = { kind: 'part', id, name, part: kind, params: settle(def, params), source: { name: 'Parts library', path: null, size: 0 } };
    const { pieces, merged } = buildPart(def, asset.params);
    resolved.meshes[id] = { glb: null, data: merged, bounds: boundsOf(merged), pieces };
    return asset;
  };
  world.assets.push(
    part('room', 'Room', 'room', { width: 6, depth: 5, height: 2.6, thickness: 0.15, door: 2.4 }),
    part('ramp', 'Ramp', 'ramp', { length: 3, width: 1.5, height: 0.5 }),
    part('stairs', 'Stairs', 'stairs', { steps: 5, rise: 0.17, run: 0.28, width: 1.2 }),
    part('barrier', 'Barrier', 'barrier', {}),
    part('cone', 'Cone', 'cone', { height: 0.7 }),
    part('box', 'Box', 'crate', { size: 0.4 }),
    ...robots,
  );
  const fixed = (free: boolean, mass = 1) => physics(free, 'mesh', mass);
  const pose = (x: number, y: number, z = 0, yaw = 0): Placed['pose'] => ({ xyz: [x, y, z], rpy: [0, 0, yaw] });
  world.objects.push(
    { id: 'r1', name: 'Room', asset: 'room', pose: pose(0, 0), scale: 1, physics: fixed(false) },
    { id: 'ramp1', name: 'Ramp', asset: 'ramp', pose: pose(6, -6), scale: 1, physics: fixed(false) },
    { id: 'stairs1', name: 'Stairs', asset: 'stairs', pose: pose(-7, -6), scale: 1, physics: fixed(false) },
    { id: 'barrier1', name: 'Barrier', asset: 'barrier', pose: pose(0, 7, 0, 0.3), scale: 1, physics: fixed(false) },
    { id: 'cone1', name: 'Cone', asset: 'cone', pose: pose(6, 4, 0.02), scale: 1, physics: physics(true, 'box', 2) },
    // On the room's slab, which is 0.05 m thick.
    { id: 'box1', name: 'Box', asset: 'box', pose: pose(-1.5, 1.5, 0.07), scale: 1, physics: physics(true, 'box', 5) },
  );
  for (const rover of ROVERS) {
    const asset = robots.find((r) => r.id === rover.id);
    if (!asset || asset.kind !== 'robot' || rover.id === 'rover_sdf') continue;
    // Two lanes through the 2.4 m doorway at x = 3: the rover 1.4 m short of it, facing +X.
    const y = rover.id === 'rover_ros' ? -0.6 : 0.6;
    world.objects.push({ id: `p_${rover.id}`, name: asset.name, asset: rover.id, pose: pose(1.6, y, 0.1, -forwardOf(asset.format)), scale: 1, physics: physics(true, 'mesh') });
  }
  world.spawns.push({ id: 's1', name: 'Inside', pose: pose(-2, 0, 0.05) });
  return world;
}

/** What a smoke test should find in the engine once the world has settled. */
function expectations(world: World, bundle: ExportBundle, mainFile: string, resolved: Resolved): object {
  const left = (p: Placed) => bundle.notes.some((n) => n.startsWith(`${p.name}:`));
  const ground = (x: number, y: number) => heightAt(world.terrain, x, y);
  const probes = world.objects.filter((p) => p.name.startsWith('Probe ')).map((p) => ({ xy: [p.pose.xyz[0], p.pose.xyz[1]], ground: ground(p.pose.xyz[0], p.pose.xyz[1]) }));
  return {
    world: world.name,
    file: mainFile,
    // The heights too (meters), so a script can tell the ground under a robot wherever it drove to.
    terrain: world.terrain.kind === 'heightmap' ? { kind: 'heightmap', size: world.terrain.size, height: Math.max(...world.terrain.heights), rows: world.terrain.rows, cols: world.terrain.cols, heights: Array.from(world.terrain.heights) } : { kind: 'plane', size: world.terrain.size, height: 0 },
    probes,
    objects: world.objects
      .filter((p) => isProp(world.assets.find((a) => a.id === p.asset)))
      .map((p) => {
        const slider = /^Slider (\w+)$/.exec(p.name);
        // On ice the crate must slide, except in Gazebo, where a mesh zone's friction is dropped and the crate's own (0.8) counts, so it holds; the waxed crate slides everywhere.
        // In the wind the light crate must be blown along, except in Isaac, which has no wind; the heavy one stays.
        const slide = slider
          ? slider[1] === 'rubber'
            ? { slide: 'mustNot', surface: 'rubber' }
            : slider[1] === 'ice'
              ? { slide: 'must', surface: 'ice', slideGazebo: 'mustNot' }
              : { slide: 'must', surface: 'ice' }
          : p.name === 'Light crate'
            ? { slide: 'must', surface: 'wind', slideIsaac: 'mustNot' }
            : p.name === 'Heavy crate'
              ? { slide: 'mustNot', surface: 'wind' }
              : {};
        const bounds = resolved.meshes[p.asset]?.bounds;
        const edge = (bounds ? bounds.max[2] - bounds.min[2] : CRATE) * p.scale;
        return { id: identifier(p.name, 'prop'), name: p.name, free: !p.physics.static, collision: p.physics.collision, xyz: p.pose.xyz, ground: ground(p.pose.xyz[0], p.pose.xyz[1]), edge, probe: p.name.startsWith('Probe '), placed: !left(p), ...slide };
      }),
    robots: world.objects
      .filter((p) => world.assets.find((a) => a.id === p.asset)?.kind === 'robot')
      .map((p) => {
        const asset = world.assets.find((a) => a.id === p.asset) as Extract<Asset, { kind: 'robot' }>;
        const heading = p.pose.rpy[2] + forwardOf(asset.format);
        // Driven forward for a few seconds it must cover mustMove along its heading, and on the hills gain height.
        const drive = { ...DRIVE, heading, topic: '/cmd_vel', via: asset.format === 'ros' ? 'ros' : 'gz', uphill: world.terrain.kind === 'heightmap' };
        return { id: identifier(p.name, 'robot'), name: p.name, format: asset.format, modelName: asset.modelName, rootBody: asset.rootBody, xyz: p.pose.xyz, ground: ground(p.pose.xyz[0], p.pose.xyz[1]), placed: !left(p), drive };
      }),
    notes: bundle.notes,
    launch: bundle.launch,
  };
}

function writeBundle(engine: string, world: World, bundle: ExportBundle, expected: object): void {
  const dir = join(OUT!, engine, bundle.name);
  rmSync(dir, { recursive: true, force: true });
  const put = (rel: string, bytes: Uint8Array | string) => {
    const path = join(dir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  };
  for (const file of bundle.files) put(file.path, 'text' in file ? file.text : file.bytes);
  // The robot packages go in from the world, as the app's export writes them.
  for (const copy of bundle.copies) {
    const asset = world.assets.find((a) => a.id === copy.asset);
    if (asset?.kind === 'robot') for (const [p, bytes] of Object.entries(asset.files)) put(`${copy.to}/${p}`, bytes);
  }
  writeFileSync(`${dir}.smoke.json`, JSON.stringify(expected, null, 2));
}

const mainFile = (bundle: ExportBundle, ext: string): string => bundle.files.map((f) => f.path).find((p) => !p.includes('/') && p.endsWith(ext))!;

describe('sample worlds', () => {
  it('build for every engine, and are written out for the smoke tests when asked', async () => {
    const { worlds, resolved } = await yards();
    const robots = worlds[0].assets.filter((a) => a.kind === 'robot');
    if (OUT) {
      mkdirSync(join(OUT, 'worlds'), { recursive: true });
      writeFileSync(join(OUT, 'Crate.glb'), resolved.meshes.crate.glb!);
    }
    for (const world of worlds) {
      const gazebo = gazeboBundle(world, resolved);
      const mujoco = mujocoBundle(world, resolved);
      const isaac = isaacBundle(world, resolved);
      const blender = blenderBundle(world, resolved);
      expect(blender.notes.filter((n) => !/robots are left out|Lights, sky, fog and wind/.test(n))).toEqual([]);
      // Each engine takes the props and the robots it can read, and says why it left the others out.
      expect(gazebo.notes.filter((n) => !/MuJoCo model cannot/.test(n) && !/also named reference_rover/.test(n) && !/drops the friction set on a mesh/.test(n))).toEqual([]);
      for (const bundle of [gazebo, mujoco, isaac]) expect(bundle.notes.filter((n) => /^Gazebo may never settle/.test(n))).toEqual([]);
      expect(mujoco.notes.filter((n) => !/not a MuJoCo model/.test(n))).toEqual([]);
      expect(isaac.notes.filter((n) => !/no USD stage|no wind|Fog in Isaac Sim/.test(n))).toEqual([]);
      // The windy world has no robot in it; the others carry one package each.
      if (robots.length === 3 && world.objects.some((o) => world.assets.find((a) => a.id === o.asset)?.kind === 'robot')) {
        expect(gazebo.copies).toHaveLength(1);
        expect(mujoco.copies).toHaveLength(1);
        // A robot goes to Isaac only when its package carries a USD stage. PlastikCAD's packages did until its
        // Isaac export became a scene of its own; without one the writer says so and leaves the robot out.
        const staged = world.objects.filter((o) => robots.some((r) => r.id === o.asset && r.kind === 'robot' && r.usd));
        expect(isaac.copies).toHaveLength(staged.length);
      }
      expect(gazebo.notes.filter((n) => /could not be read/.test(n))).toEqual([]);
      if (!OUT) continue;
      writeFileSync(join(OUT, 'worlds', `${gazebo.name}.plastikworld`), serializeWorld(world));
      writeBundle('gazebo', world, gazebo, expectations(world, gazebo, mainFile(gazebo, '.sdf'), resolved));
      writeBundle('mujoco', world, mujoco, expectations(world, mujoco, mainFile(mujoco, '.xml'), resolved));
      writeBundle('isaac', world, isaac, expectations(world, isaac, mainFile(isaac, '.usda'), resolved));
      // The Blender check imports the GLB and looks for each prop at its place, Z up again.
      mkdirSync(join(OUT, 'blender'), { recursive: true });
      const glb = blender.files[0];
      if ('bytes' in glb) writeFileSync(join(OUT, 'blender', glb.path), glb.bytes);
      const props = world.objects.filter((o) => isProp(assetOf(world, o)!)).map((o) => ({ name: o.name, xyz: o.pose.xyz }));
      writeFileSync(join(OUT, 'blender', `${blender.name}.smoke.json`), JSON.stringify({ props, zones: world.zones.map((z) => z.name) }, null, 2));
    }
    if (OUT) console.log(`sample worlds written under ${OUT} (${robots.length} robot${robots.length === 1 ? '' : 's'} from ${ROBOTS})`);
  });
});
