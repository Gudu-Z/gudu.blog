import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../js/black-hole.js', import.meta.url), 'utf8');

function shaderFunction(name, preview = false) {
  const start = source.search(new RegExp(`\\b(?:float|vec3|RayHit|void) ${name}\\(`));
  assert(start >= 0, `Missing shader function ${name}`);
  let end = source.indexOf('{', start), depth = 1;
  while (depth && ++end < source.length) {
    if (source[end] === '{') depth += 1;
    if (source[end] === '}') depth -= 1;
  }
  assert.equal(depth, 0, `Unclosed shader function ${name}`);
  return source.slice(start, end + 1).replace(/#ifdef THEME_PREVIEW([\s\S]*?)#endif/g, preview ? '$1' : '').replace(/\/\/[^\n]*/g, '');
}

// Execute the actual GLSL ray integrator on the CPU. This deliberately small
// expression translator supplies GLSL vector arithmetic, rather than copying
// the acceleration, step sizes, branch thresholds or sky-mapping equations.
// It does not test float32/GPU precision, texture filtering or shader linking.
function expression(input) {
  const tokens = input.match(/\d*\.\d+(?:e[-+]?\d+)?|\d+(?:e[-+]?\d+)?|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*|[()+,*/<>?:-]/gi) || [];
  assert.equal(tokens.join(''), input.replace(/\s/g, ''), `Unsupported GLSL expression: ${input}`);
  let index = 0;
  function value() {
    const token = tokens[index++];
    if (token === '-') return `mul(-1,${value()})`;
    if (token === '+') return value();
    if (token === '(') {
      const result = binary(0);
      assert.equal(tokens[index++], ')');
      return `(${result})`;
    }
    assert(token && !/^[),*/]$/.test(token), `Invalid GLSL expression: ${input}`);
    if (tokens[index] !== '(') return token;
    index += 1;
    const args = [];
    if (tokens[index] !== ')') {
      do {
        args.push(binary(0));
        if (tokens[index] !== ',') break;
        index += 1;
      } while (true);
    }
    assert.equal(tokens[index++], ')');
    return `${token}(${args.join(',')})`;
  }
  function binary(minimum) {
    let result = value();
    const precedence = { '<': 1, '>': 1, '+': 2, '-': 2, '*': 3, '/': 3 };
    const operation = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' };
    while ((precedence[tokens[index]] || 0) > minimum) {
      const operator = tokens[index++];
      const rhs = binary(precedence[operator]);
      result = operation[operator] ? `${operation[operator]}(${result},${rhs})` : `(${result}${operator}${rhs})`;
    }
    if (minimum === 0 && tokens[index] === '?') {
      index++;
      const yes = binary(0);
      assert.equal(tokens[index++], ':');
      result = `(${result} ? ${yes} : ${binary(0)})`;
    }
    return result;
  }
  const result = binary(0);
  assert.equal(index, tokens.length, `Unconsumed GLSL expression: ${input}`);
  return result;
}

function declarations(input) {
  let depth = 0;
  return input.replace(/[(),]/g, token => {
    if (token === '(') depth += 1;
    if (token === ')') depth -= 1;
    return token === ',' && depth === 0 ? '\0' : token;
  }).split('\0').map(part => {
    const [name, rhs] = part.split('=');
    return rhs === undefined ? name.trim() : `${name.trim()} = ${expression(rhs)}`;
  }).join(', ');
}

function javaScript(glsl) {
  return glsl
    .replace(/^(?:float|vec3|RayHit|void) (\w+)\(([^)]*)\)/, (_, name, args) =>
      `function ${name}(${args.replace(/\b(?:float|vec3|inout|RayHit)\s+/g, '')})`)
    .replace(/\bRayHit (\w+);/g, 'let $1 = {};')
    .replace(/\bbool\s+/g, 'let ')
    .replace(/\b(?:const\s+)?(?:float|vec3|int)\s+([^;]+);/g, (_, list) => `let ${declarations(list)};`)
    .replace(/(^|\n)(\s*)([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*(\+?=)\s*([^;]+);/g,
      (_, prefix, indent, name, op, rhs) => `${prefix}${indent}${name} = ${expression(op === '+=' ? name + ' + ' + rhs : rhs)};`)
    .replace(/\breturn ([^;]+);/g, (_, rhs) => `return ${expression(rhs)};`);
}

function vector(...values) {
  const result = Object.fromEntries(values.map((value, i) => ['xyzw'[i], value]));
  Object.defineProperties(result, {
    xy: { get: () => vector(result.x, result.y), set: v => { result.x = v.x; result.y = v.y; } },
    xz: { get: () => vector(result.x, result.z) },
  });
  return result;
}
const components = value => ['x', 'y', 'z', 'w'].filter(key => key in value);
function arithmetic(a, b, operation) {
  if (typeof a === 'number' && typeof b === 'number') return operation(a, b);
  return vector(...components(typeof a === 'number' ? b : a)
    .map(key => operation(typeof a === 'number' ? a : a[key], typeof b === 'number' ? b : b[key])));
}
const add = (a, b) => arithmetic(a, b, (x, y) => x + y);
const sub = (a, b) => arithmetic(a, b, (x, y) => x - y);
const mul = (a, b) => a?.matrix
  ? vector(a.matrix[0] * b.x + a.matrix[2] * b.y, a.matrix[1] * b.x + a.matrix[3] * b.y)
  : arithmetic(a, b, (x, y) => x * y);
const div = (a, b) => arithmetic(a, b, (x, y) => x / y);
const dot = (a, b) => components(a).reduce((sum, key) => sum + a[key] * b[key], 0);
const length = a => Math.sqrt(dot(a, a));
const normalize = a => div(a, length(a));
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
const context = vm.createContext({
  add, sub, mul, div, dot, length, normalize, clamp,
  vec3: (x, y = x, z = x) => vector(x, y, z),
  vec4: (x, y = x, z = x, w = x) => typeof x === 'object' ? vector(x.x, x.y, x.z, y) : vector(x, y, z, w),
  sign: Math.sign,
  mat2: (...matrix) => ({ matrix }),
  cross: (a, b) => vector(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x),
  mix: (a, b, t) => add(mul(a, 1 - t), mul(b, t)),
  smoothstep: (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); },
  step: (edge, x) => Number(x >= edge),
  ...Object.fromEntries(['min', 'max', 'abs', 'sqrt', 'sin', 'cos', 'tan'].map(name => [name, Math[name]])),
  atan: Math.atan2, u_ink: 0, u_time: 12, u_pitch: 0, u_chapter: 1,
});
vm.runInContext(['acceleration', 'inkHeight', 'traceLayers', 'tiltSky', 'orientSky']
  .map(name => javaScript(shaderFunction(name))).join('\n'), context);

const radius = Number(source.match(/float cameraDistance = ([\d.]+);/)?.[1]);
assert(Number.isFinite(radius), 'Camera radius must come from the shader');
const origin = vector(0, 0, radius);
const right = vector(1, 0, 0), up = vector(0, 1, 0), forward = vector(0, 0, -1);
function ray(impact, ink = 0) {
  context.u_ink = ink;
  const direction = vector(impact / radius, 0, -Math.sqrt(1 - (impact / radius) ** 2));
  const hit = context.traceLayers(origin, direction, 0);
  return { direction, hit, mapped: context.orientSky(structuredClone(hit), origin, direction, right, up, forward, 0) };
}
const angle = value => Math.atan2(value.x, -value.z);

// Execute the preview branch in isolation, so the main trace and its
// acceleration benchmark keep the normal site's shader configuration.
function jetScene(bending, angle) {
  const jets = vm.createContext({
    ...context, exp: Math.exp, u_ink: 0, u_chapter: 0, u_switch: vector(4, angle ? 0.59 : 0.34, 1, 0),
    jetCore: Number(source.match(/const float jetCore = ([\d.]+);/)?.[1]),
    jetShadow: Number(source.match(/const float jetShadow = ([\d.]+);/)?.[1]),
    u_jet: vector(Number(bending), 16, 0.62, angle),
    u_wave: vector(Math.sin(angle), Math.cos(angle), 0),
  });
  vm.runInContext(['jetOutlet', 'jetLimb', 'straightOffset', 'jetLag', 'jetWall', 'jetChord', 'straightJet',
    'jetFoot', 'jetGlow', 'jetTransmission', 'traceLayers']
    .map(name => javaScript(shaderFunction(name, true))).join('\n'), jets);
  return jets;
}

// Positive impact looks toward the projection of +Y. Work in the
// camera basis before screen roll, which rotates both objects together.
function poleRay(jets, degrees, impact, skip = 0, offset = 0) {
  const tilt = degrees * Math.PI / 180, yaw = 0.08;
  const eye = mul(vector(Math.sin(yaw) * Math.sin(tilt), Math.cos(tilt), Math.cos(yaw) * Math.sin(tilt)), radius);
  const aim = normalize(mul(eye, -1));
  const vertical = jets.cross(normalize(jets.cross(aim, up)), aim);
  const dy = impact / radius, dx = offset / radius;
  const side = normalize(jets.cross(aim, up));
  const ray = add(mul(aim, Math.sqrt(1 - dy * dy - dx * dx)), add(mul(vertical, dy), mul(side, dx)));
  return jets.traceLayers(eye, ray, skip, 1);
}

test('the cylinder and both cone lobes are centred on the disk normal in 3D', () => {
  for (const bending of [false, true]) for (const angle of [0, 0.45]) {
    const jets = jetScene(bending, angle);
    for (const y of [-4, 4]) {
      const edge = Math.max(jets.u_jet.z, Math.abs(y) * Math.tan(angle));
      // A circular section parallel to the disk must have the same radius
      // in both disk directions, including the one pointing into the scene.
      for (const offset of [right, forward]) for (const sign of [-1, 1]) {
        const point = add(mul(up, y), mul(offset, sign * edge));
        assert(Math.abs(jets.jetWall(point)) < 1e-10);
      }
      assert(jets.jetWall(mul(up, y)) > 0);
    }
  }
});

test('straight rays follow both projected tangents, including while the nozzle is opening', () => {
  // In camera space a tangent plane contains the eye and a generator.
  // Its two opposite sides project to lines, even with the disk tilted.
  for (const angle of [0, 0.12, 0.32, 0.55, 0.88]) {
    const j = jetScene(false, angle);
    j.u_jet.y = 24; // keep the tangent points inside the finite leading cap
    const intercept = Math.max(0, j.u_jet.z * Math.cos(angle) - j.jetShadow * Math.sin(angle));
    for (const tilt of [72, 81, 90, 99, 108]) for (const pole of [-1, 1]) {
      const i = tilt * Math.PI / 180;
      const eye = vector(0, radius * Math.cos(i), radius * Math.sin(i));
      const aim = normalize(mul(eye, -1)), vertical = j.cross(right, aim);
      const ny = pole * Math.sin(angle);
      const nz = (-intercept / radius - ny * Math.cos(i)) / Math.sin(i);
      const nx = Math.sqrt(1 - ny * ny - nz * nz);
      for (const y of [3.5, 5, 7]) for (const side of [-1, 1]) {
        const plane = vector(-side * nx, ny, nz);
        const centre = add(mul(aim, radius), mul(vertical, pole * y));
        const x = -dot(plane, centre) / plane.x;
        const depth = offset => {
          const hit = { material: -1 };
          const ray = normalize(add(centre, mul(right, x + side * offset)));
          j.straightJet(eye, ray, pole, hit);
          return hit.jetDepth;
        };
        assert.ok(Math.abs(depth(0)) < 1e-8, 'the apparent wall stays on the tangent plane');
        assert.ok(depth(-0.02) > 0 && depth(0.02) < 0);
      }
    }
  }
});

test('the opening travels outwards along both poles, keeping each cross section circular', () => {
  const jets = jetScene(true, 0.52);
  jets.u_wave.z = Math.tan(0.16);
  for (const sign of [-1, 1]) for (const axis of [right, forward]) {
    const sample = h => jets.jetWall(add(mul(up, sign * h), mul(axis, h * Math.tan(0.42))));
    assert(sample(4) > 0, 'the inner stream has already opened');
    assert(sample(11) < 0, 'the outer stream has yet to open');
  }
});

test('the jet head arrives on axis before reaching the sheath', () => {
  const jets = jetScene(true, 0);
  jets.u_switch.y = 0.27;
  jets.u_jet.y = 4;
  for (const pole of [-1, 1]) {
    const sample = x => {
      const hit = { jetDepth: -1e6, jetPoint: vector(0, 0, 0, 1e6), jetVolume: vector(0, 0, 0, 0) };
      jets.jetChord(vector(x, 3.8 * pole, 0.1), vector(0, 0, -0.2), 1, pole, hit);
      return hit.jetDepth;
    };
    assert(sample(0) > 0);
    assert(sample(0.48) < 0);
    jets.u_jet.y = 5;
    assert(sample(0.48) > 0);
    jets.u_jet.y = 4;
  }
});

test('thin gas at the base fades in from the spine and swaps poles with the camera', () => {
  const jets = jetScene(true, 0);
  const gas = (pole, r, depth) => ({
    material: 0, jetPoint: vector(r, 2 * pole, 0, r * r), jetVolume: vector(0, 0, 0, depth), jetDepth: 0.62 - r,
  });
  const near = gas(1, 0, 0.07);
  const far = gas(-1, 0, 0.07);
  const foot = (hit, elevation) => jets.jetFoot(hit, elevation, jets.jetShadow);
  assert.equal(foot(gas(1, 0, 0), 0.15), 0);
  assert.equal(foot(gas(-1, 0, 0), 0.15), 0);
  assert.equal(foot(gas(1, 0.62, 1), 0.15), 0);
  assert.equal(foot(near, 0), foot(far, 0));
  assert.equal(foot(near, 0.15), foot(far, -0.15));
  assert(foot(near, 0.15) > foot(far, 0.15));
  assert(foot(near, 0.15) > foot(gas(1, 0.4, 0.07), 0.15));
  jets.u_switch.y = 1;
  jets.u_jet.w = Math.PI / 2;
  assert.equal(foot(gas(1, 0.62, 0), 0.15), 1, 'the final sweep leaves no unlit seam');
});

test('the approaching nozzle emerges inside the shadow with a rounded, continuous base', () => {
  for (const bending of [false, true]) {
    const j = jetScene(bending, 0);
    for (const [tilt, sign] of [[81, 1], [99, -1]]) {
      const emission = (b, offset = 0) => {
        const hit = poleRay(j, tilt, sign * Math.sqrt(b * b - offset * offset), 0, offset);
        return hit.jetDepth > 0 ? j.jetFoot(hit, Math.cos(tilt * Math.PI / 180), b) : 0;
      };
      assert.equal(emission(1.85), 0, 'the centre stays dark');
      assert(emission(2.2) > 0.5, 'the near pole must not be pushed back onto the photon ring');
      assert(emission(2.2) > emission(2.2, 0.5) + 0.4, 'the spine emerges before the shoulders');
      let last = 0, soft = 0;
      for (let n = 0; n <= 90; n++) {
        const current = emission(1.9 + n * 0.01);
        assert.ok(current >= last - 0.001, 'no dark ring across the stream');
        assert.ok(current - last < 0.12, 'no abrupt cut through the base');
        if (current > 0.1 && current < 0.9) soft++;
        last = current;
      }
      assert(soft >= 10 && last > 0.99);
    }
  }
});

test('the initial cylinder keeps broad shoulders inside the shadow at either approaching pole', () => {
  for (const bending of [false, true]) {
    const j = jetScene(bending, 0);
    for (const pole of [-1, 1]) {
      const tilt = 90 - pole * 9;
      const elevation = Math.cos(tilt * Math.PI / 180);
      // Cut across the beam perpendicular to its projected axis. Staying
      // on a circle around the hole would also move us down the jet.
      for (const [height, offset, minimum] of [[2.4, 0.42, 0.70], [2.5, 0.48, 0.55]]) {
        const impact = Math.hypot(height, offset);
        assert(impact < j.jetShadow);
        for (const x of [-offset, offset]) {
          const hit = poleRay(j, tilt, pole * height, 0, x);
          assert(hit.jetDepth > 0);
          assert(j.jetFoot(hit, elevation, impact) > minimum,
            `pinched cylinder at height ${height}, offset ${x}, tilt ${tilt}, bending ${bending}`);
        }
      }
    }
  }
});

test('the near sheath does not step out at the photon ring on either side of the beam', () => {
  for (const bending of [false, true]) for (const angle of [0, 0.4]) {
    const j = jetScene(bending, angle);
    if (bending) j.u_wave.z = Math.tan(0.34 * angle);
    for (const x of [-0.72, -0.56, 0.56, 0.72]) {
      // Follow a strand parallel to the projected axis through the rim.
      // Include the glow just outside the solid wall, where depth < 0.
      const rimY = Math.sqrt(j.jetShadow ** 2 - x ** 2);
      const sample = y => {
        const hit = poleRay(j, 81, y, 0, x);
        return j.jetFoot(hit, Math.cos(81 * Math.PI / 180), Math.hypot(x, y));
      };
      let previous = sample(rimY - 0.12);
      for (let i = -2; i <= 10; i++) {
        const current = sample(rimY + 0.04 * i);
        assert(Math.abs(current - previous) < 0.13, 'no abrupt widening above the silhouette');
        previous = current;
      }
      assert(sample(4) > 0.94, 'the full width returns outside the launch region');
    }
  }
});

test('the translucent disk rim only dims jet glow that originates behind it', () => {
  for (const bending of [false, true]) {
    const j = jetScene(bending, 0);
    const scale = 4.05 / radius;
    for (const x of [-0.74, 0.74]) {
      const rim = poleRay(j, 81, 5.22, 0, x);
      const through = poleRay(j, 81, 5.22, 1, x);
      assert(rim.alpha > 0 && rim.alpha < 1 && rim.jetDepth < 0);
      assert(j.jetGlow(rim.jetDepth * scale) > 0.8);
      assert.equal(j.jetTransmission(rim.jetDepth * scale, through.jetDepth * scale, rim.alpha), 1);
    }
    const front = poleRay(j, 81, -2.55);
    const back = poleRay(j, 81, -2.55, 1);
    assert(front.alpha > 0 && front.alpha < 1 && j.jetGlow(front.jetDepth * scale) === 0);
    assert(j.jetGlow(back.jetDepth * scale) > 0);
    const visible = j.jetTransmission(front.jetDepth * scale, back.jetDepth * scale, front.alpha);
    assert(Math.abs(visible - (1 - front.alpha)) < 1e-6);
  }
});

test('the visible base follows pitch through the edge-on view and across the photon ring', () => {
  for (const bending of [false, true]) for (const angle of [0, 0.5]) {
    const j = jetScene(bending, angle);
    const sample = (tilt, b, x = 0, skip = 0) => {
      const hit = poleRay(j, tilt, Math.sqrt(b * b - x * x), skip, x);
      return hit.jetDepth > 0 ? j.jetFoot(hit, Math.cos(tilt * Math.PI / 180), b) : 0;
    };
    const b = angle ? 1.98 : 2.15;
    assert(sample(77, b) > sample(81, b) && sample(81, b) > sample(85, b));
    assert(sample(81, b) > sample(90, b) + 0.3, 'the pole moves inward as the disk tilts');
    assert(sample(99, 2.4, 0, 1) < 0.05, 'the far pole stays behind the shadow');
    assert(sample(99, j.jetShadow + 0.01, 0, 1) > 0.9, 'no gap beyond the far limb');
    for (const tilt of [81, 85, 90, 99]) for (const offset of [0, 0.45]) {
      const across = delta => sample(tilt, j.jetShadow + delta, offset, Number(tilt > 90));
      assert(Math.abs(across(-0.001) - across(0.001)) < 0.04, 'no jump at the silhouette');
    }
  }
});

test('near and far jets swap at the equator, with the rear foot behind the disk', () => {
  for (const angle of [0, 0.45]) for (const bending of [false, true]) {
    const jets = jetScene(bending, angle);
    for (const [tilt, sign] of [[81, 1], [99, -1]]) {
      const near = poleRay(jets, tilt, sign * 2.15);
      const far = poleRay(jets, tilt, -sign * 2.15);
      assert.equal(near.material, 0, 'the near ray ends in the shadow');
      assert(near.jetDepth > 0 && near.jetPoint.y * sign > 0, 'it encounters the near plume before capture');
      assert(poleRay(jets, tilt, 0).jetDepth < 0, 'the opaque core hides the apex');
      assert.equal(far.material, 1);
      assert(Math.abs(far.point.y) < 1e-10 && far.alpha === 1, 'the rear ray first hits the opaque disk in XZ');
      assert(far.jetDepth < 0 && far.jetVolume.w === 0, 'no jet or glow collected through the disk');
      const rim = poleRay(jets, tilt, -sign * 2.4);
      assert(rim.alpha > 0 && rim.alpha < 1 && rim.jetDepth < 0);
      const behind = poleRay(jets, tilt, -sign * 2.4, 1);
      if (bending) assert(behind.jetDepth > 0, 'the translucent rim reveals the lensed far jet');
      else {
        assert(behind.jetDepth < 0, 'the visible shadow still blocks the straight jet behind the rim');
        assert(poleRay(jets, tilt, -sign * 2.7).jetDepth > 0, 'the straight far jet clears the shadow');
      }
    }
    const impact = bending ? 2.4 : 2.7;
    const top = poleRay(jets, 90, impact), bottom = poleRay(jets, 90, -impact);
    assert(top.jetDepth > 0 && Math.abs(top.jetDepth - bottom.jetDepth) < 1e-9);
    assert(Math.abs(top.jetVolume.w - bottom.jetVolume.w) < 1e-9, 'the edge-on view is symmetric');
  }
  const bent = poleRay(jetScene(true, 0), 81, 3.5), straight = poleRay(jetScene(false, 0), 81, 3.5);
  assert(bent.jetPoint.y < straight.jetPoint.y - 0.1, 'lensing magnifies the plume');
  assert.deepEqual(bent.point, straight.point, 'both views keep the same disk intersection');
});

test('charge, launch and occlusion use the same two 3D outlets', () => {
  for (const bent of [false, true]) {
    const jets = jetScene(bent, 0);
    for (const [tilt, sign] of [[81, 1], [99, -1]]) {
      jets.u_switch.y = 0.21;
      jets.u_jet.y = 0.3;
      const impact = sign * (bent ? 2.29 : 2.14);
      const near = poleRay(jets, tilt, impact);
      const far = poleRay(jets, tilt, -impact);
      assert(near.nozzleDistance2 < 0.01 && near.jetDepth < 0, 'charge sits inside the shadow before launch');
      assert(far.nozzleDistance2 > 1, 'the opaque foreground blocks the opposite outlet');
      jets.u_switch.y = 0.36;
      jets.u_jet.y = 16;
      assert(poleRay(jets, tilt, impact).jetDepth > 0, 'the column emerges through the charged region');
    }
  }
});

test('reusing Verlet acceleration preserves every hit while removing repeated force evaluations', () => {
  // Derive a reference from the real shader that restores the previous
  // per-step recalculation. All other integration and intersection code stays
  // shared, so this comparison isolates reuse rather than model differences.
  const trace = shaderFunction('traceLayers');
  const initial = 'vec3 a = acceleration(p, h2);';
  assert.equal(trace.split(initial).length, 2);
  assert(trace.indexOf(initial) < trace.indexOf('for (int i'));
  assert(trace.includes('a = nextA;'));
  const uncached = trace.replace('traceLayers(', 'traceLayersUncached(')
    .replace(initial, '')
    .replace('vec3 next =', `${initial}\n          vec3 next =`)
    .replace('a = nextA;', '');
  vm.runInContext(javaScript(uncached), context);
  const acceleration = context.acceleration;
  let calls = 0, beforeCalls = 0, afterCalls = 0;
  const materials = new Set();
  context.acceleration = (...args) => { calls++; return acceleration(...args); };
  try {
    for (const ink of [0, 1]) {
      context.u_ink = ink;
      const pitch = (ink ? 83 : 81) * Math.PI / 180;
      const camera = vector(0, radius * Math.cos(pitch), radius * Math.sin(pitch));
      const ahead = normalize(mul(camera, -1));
      const above = context.cross(right, ahead);
      for (const chapter of [0, 1]) {
        const focal = (ink ? 3.7 : 4.05) * (1 - 0.66 * chapter);
        for (let row = 0; row < 8; row++) for (let column = 0; column < 12; column++) {
          const x = ((column + 0.5) / 12 - 0.5) * 2 * (16 / 9) / (1.85 / 1.5);
          const y = ((row + 0.5) / 8 - 0.5) * 2 / (1.85 / 1.5);
          const direction = normalize(add(mul(ahead, focal), add(mul(right, x), mul(above, y))));
          context.u_time = 12 + ((row * 12 + column) % 19) * 1.75;
          for (const skip of [0, 1]) {
            calls = 0;
            const before = context.traceLayersUncached(camera, direction, skip);
            const uncachedCalls = calls;
            beforeCalls += calls;
            calls = 0;
            const after = context.traceLayers(camera, direction, skip);
            afterCalls += calls;
            materials.add(after.material);
            assert.deepEqual(structuredClone(after), structuredClone(before));
            assert.equal(calls, uncachedCalls ? uncachedCalls / 2 + 1 : 0,
              'traced rays need one initial force plus one per step; ink shortcuts need none');
          }
        }
      }
    }
    assert.deepEqual([...materials].sort(), [-1, 0, 1], 'cover escaping sky, capture and disk intersections');
    assert(afterCalls < beforeCalls * 0.55, 'the comparison must eliminate nearly half the force evaluations');
  } finally {
    context.acceleration = acceleration;
    context.u_ink = 0;
    context.u_time = 12;
  }
});

test('background mapping is continuous across the former distant-ray shortcut', () => {
  // Historical cutoff is a regression location, not a current implementation parameter.
  const boundary = Math.sqrt(140), delta = 0.0001;
  const before = ray(boundary - delta), after = ray(boundary + delta);
  assert.equal(before.hit.material, -1);
  assert.equal(after.hit.material, -1);
  assert(Math.abs(angle(after.mapped.ray) - angle(before.mapped.ray)) < 0.0001,
    'Far sky suddenly switches from bent to straight rays');
});

test('aligned distant source retains its full lens ring instead of a compressed one', () => {
  // With this camera, the outer axis crossing lies near b=8.7. The former
  // background blend moved it to b=5.54. Broad bounds allow integration tuning.
  assert(ray(8.4).mapped.ray.x < 0);
  assert(ray(9.0).mapped.ray.x > 0);
  assert(ray(5.6).mapped.ray.x < -0.2, 'Background image has been compressed toward the shadow');
});

test('far background rays keep smoothly decreasing nonzero gravitational deflection', () => {
  let previous = Infinity;
  for (const impact of [12, 16, 20, 25, 30]) {
    const { direction, hit, mapped } = ray(impact);
    assert.equal(hit.material, -1, `Ray at b=${impact} did not escape within the shader budget`);
    const bend = angle(direction) - angle(mapped.ray);
    assert(bend > 0.005 && bend < previous, `Incorrect far-field bending at b=${impact}: ${bend}`);
    assert(Math.abs(length(mapped.ray) - 1) < 1e-12);
    previous = bend;
  }
});

test('sky orientation is a rotation of escaped light, preserving angular separation', () => {
  context.u_ink = 0;
  const first = vector(0.2, 0.3, -0.7), second = vector(-0.4, 0.1, -0.8);
  const map = direction => context.orientSky({ material: -1, ray: direction }, origin,
    forward, right, up, forward, 0.37).ray;
  assert(Math.abs(dot(map(first), map(second)) - dot(normalize(first), normalize(second))) < 1e-12,
    'Sky orientation changed the relative directions of escaped rays');
});

test('under the catalog tilt each tilted sight line bends as the hole bent the slid view', () => {
  context.u_ink = 0;
  const pitch = 50 * Math.PI / 180;
  context.u_pitch = pitch;
  try {
    const focal = 4.05 * 0.34, drop = focal * Math.tan(pitch);
    // The tilted camera's ray through the pixel the slid view sees along `seen`.
    const sight = seen => normalize(vector(focal * seen.x / -seen.z, focal * seen.y / -seen.z - drop, -focal));
    // The particle pass charts the stars in the tilted frame.
    const tilted = v => vector(v.x, v.y * Math.cos(pitch) + v.z * Math.sin(pitch), v.z * Math.cos(pitch) - v.y * Math.sin(pitch));
    for (const seen of [vector(0.3, 0.4, -0.866), vector(-0.5, 0.1, -0.86), vector(0.2, -0.9, -1)].map(normalize)) {
      assert(length(sub(context.tiltSky(seen, seen), sight(seen))) < 1e-9, 'unbent light shows the tilted camera\'s own sky');
    }
    const escaped = normalize(vector(0.3, -0.2, -0.9));
    assert(length(sub(context.tiltSky(vector(0, 0, -1), escaped), tilted(escaped))) < 1e-9,
      'the hole\'s own pixel sends its lensed light to the sky turned with the camera');
    for (const impact of [6, 9, 12, 25]) {
      const { direction, hit, mapped } = ray(impact);
      if (hit.material !== -1) continue;
      const bend = Math.acos(Math.min(1, dot(direction, normalize(hit.ray))));
      const turned = Math.acos(Math.min(1, dot(sight(direction), mapped.ray)));
      assert(turned <= bend + 1e-9, `b=${impact}: the sight line turned ${turned} for a bend of ${bend}`);
      assert(Math.abs(length(mapped.ray) - 1) < 1e-12);
    }
  } finally { context.u_pitch = 0; }
});

test('sky-only remapping preserves accretion disk intersections and black-hole capture', () => {
  context.u_ink = 0;
  const camera = vector(0, radius * Math.cos(81 * Math.PI / 180), radius * Math.sin(81 * Math.PI / 180));
  const target = vector(6, 0, 4);
  const direction = normalize(sub(target, camera));
  const hit = context.traceLayers(camera, direction, 0);
  assert.equal(hit.material, 1, 'Disk fixture must actually intersect the accretion disk');
  assert(length(hit.point.xz) > 3 && length(hit.point.xz) < 11);
  const before = structuredClone(hit);
  const after = context.orientSky(hit, camera, direction, right, up, forward, 0.37);
  assert.deepEqual(structuredClone(after), before, 'Sky mapping modified a disk hit');
  const captured = ray(1).mapped;
  assert.equal(captured.material, 0);
  assert.equal(captured.alpha, 1);
});

test('ink keeps its existing distant-ray shortcut and sky orientation', () => {
  const { direction, hit, mapped } = ray(16, 1);
  assert.equal(hit.material, -1);
  assert.deepEqual(structuredClone(hit.ray), structuredClone(direction));
  assert.deepEqual(structuredClone(mapped), structuredClone(hit));
  assert(Math.abs(angle(ray(16).mapped.ray) - angle(direction)) > 0.05,
    'The ink-only shortcut also bypassed minimal background tracing');
});
