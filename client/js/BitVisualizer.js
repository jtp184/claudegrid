import { Vector3, Euler, Quaternion, IcosahedronGeometry, OctahedronGeometry, MathUtils } from 'three';
import { hashCode } from './utils.js';

const TAU = Math.PI * 2;
const cyan = [68, 221, 255];
const keyLight = new Vector3(-.42, .72, .55).normalize();
const palette = {
  neutral: cyan, thinking: cyan, yes: [255, 221, 68], no: [255, 68, 34], tool: [240, 251, 255]
};
const speed = { neutral: .5, thinking: 3, yes: 1, no: 1 };
const reformDuration = 1100;
const starBase = .62;
const starRadius = 1.72;

// Keep the solids in object space. The dashboard and preview use the same
// camera, flat face normals and translucent back edges, also without WebGL.
function solid(geometry) {
  const points = geometry.getAttribute('position');
  const vertices = [];
  const faces = [];
  for (let i = 0; i < points.count; i++) {
    const point = new Vector3().fromBufferAttribute(points, i);
    let index = vertices.findIndex(p => p.equals(point));
    if (index === -1) index = vertices.push(point) - 1;
    if (i % 3 === 0) faces.push([]);
    faces.at(-1).push(index);
  }
  return { vertices, faces };
}

function addSpike(triangles, [a, b, c], tip) {
  triangles.push([a, b, tip], [b, c, tip], [c, a, tip]);
}

function star({ vertices, faces }) {
  const spikes = vertices.map(point => point.clone().multiplyScalar(starBase));
  const triangles = [];
  for (const face of faces) {
    const [a, b, c] = face;
    const tip = vertices[a].clone().add(vertices[b]).add(vertices[c]).setLength(starRadius);
    addSpike(triangles, face, spikes.push(tip) - 1);
  }
  return { vertices: spikes, faces: triangles };
}

function normals({ faces, vertices }) {
  return faces.map(([a, b, c]) => {
    const [p, q, r] = [vertices[a], vertices[b], vertices[c]];
    return q.clone().sub(p).cross(r.clone().sub(p)).normalize();
  });
}

const gem = solid(new IcosahedronGeometry(1));
const shapes = { yes: solid(new OctahedronGeometry(1.2)), no: star(gem) };
const shape = state => shapes[state] || gem;
for (const mesh of [gem, shapes.yes, shapes.no]) {
  mesh.radius = Math.max(...mesh.vertices.map(p => p.length()));
  mesh.normals = normals(mesh);
}

// Each spike sits on one face of the cyan Bit. Break it free, tumble it
// outwards and flatten its tip as its three corners lock back into place.
function reform(progress) {
  const spread = progress < .4 ? 1 - (1 - progress / .4) ** 3 : 1 - MathUtils.smoothstep(progress, .4, 1);
  const mix = MathUtils.smoothstep(progress, .3, .7);
  const base = MathUtils.lerp(starBase, 1, mix);
  const shrink = 1 - .54 * spread;
  const vertices = [], faces = [];
  gem.faces.forEach((face, i) => {
    const axis = gem.vertices[face[0]];
    const normal = gem.normals[i];
    const center = normal.clone().multiplyScalar(axis.dot(normal));
    const spin = new Quaternion().setFromAxisAngle(axis, spread * (2 + Math.sin(i * 7)));
    const offset = center.clone().multiplyScalar(base).addScaledVector(normal, spread * (1.35 + .28 * Math.sin(i * 5)));
    const place = point => vertices.push(point.multiplyScalar(shrink).applyQuaternion(spin).add(offset)) - 1;
    const corners = face.map(index => place(gem.vertices[index].clone().sub(center).multiplyScalar(base)));
    if (mix < 1) {
      const height = (starRadius - starBase * center.length()) * (1 - mix);
      addSpike(faces, corners, place(normal.clone().multiplyScalar(height)));
    } else faces.push(corners);
  });
  const tint = mix < .5 ? palette.no : cyan;
  const color = tint.map(channel => Math.round(MathUtils.lerp(channel, 255, 4 * mix * (1 - mix))));
  return { vertices, faces, normals: normals({ vertices, faces }), color, spread };
}

function dot(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

function paint(view, { center, state, size, rotation, idle = false, mesh = shape(state) }) {
  const { ctx, project, camera, time } = view;
  const origin = project(center);
  const r = origin.scale * size;
  if (r < 1 || origin.z < 0) return;
  const color = mesh.color || palette[state];
  const pulse = .92 + .08 * Math.sin(time * 3);
  const brightness = (state === 'thinking' ? 1.18 : state === 'tool' ? 1.5 : 1) * pulse;
  const radius = r * (state === 'no' ? 2.65 : 2.1);
  const halo = ctx.createRadialGradient(origin.x, origin.y, 0, origin.x, origin.y, radius);
  const glow = brightness * (idle ? .45 : 1) * (1 - (mesh.spread || 0));
  halo.addColorStop(0, `rgba(${color},${.42 * glow})`);
  halo.addColorStop(.48, `rgba(${color},${.13 * glow})`);
  halo.addColorStop(1, `rgba(${color},0)`);
  ctx.fillStyle = halo;
  ctx.fillRect(origin.x - radius, origin.y - radius, radius * 2, radius * 2);

  const orientation = new Quaternion().setFromEuler(rotation);
  const vertices = mesh.vertices.map(p => project(p.clone().applyQuaternion(orientation).multiplyScalar(size).add(center)));
  // Bring the two lighting directions into object space once per solid.
  orientation.invert();
  const toCamera = camera.position.clone().sub(center).normalize().applyQuaternion(orientation);
  const light = keyLight.clone().applyQuaternion(camera.quaternion).applyQuaternion(orientation);
  const highlight = light.clone().add(toCamera).normalize();
  const faces = mesh.faces.map(([i, j, k], index) => {
    const a = vertices[i], b = vertices[j], c = vertices[k];
    const front = (b.x - a.x) * (c.y - a.y) < (b.y - a.y) * (c.x - a.x);
    const path = new Path2D();
    path.moveTo(a.x, a.y);
    path.lineTo(b.x, b.y);
    path.lineTo(c.x, c.y);
    path.closePath();
    return { path, normal: mesh.normals[index], front, depth: a.z + b.z + c.z };
  });
  faces.sort((a, b) => b.depth - a.depth);

  // Draw the rear wire through the front facets. Grazing faces catch more
  // light, so the bright rim moves with the solid instead of the screen.
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineWidth = MathUtils.clamp(r / 115, .65, 1.1);
  for (const front of [false, true]) {
    const wire = new Path2D();
    for (const face of faces) {
      if (face.front !== front) continue;
      const { normal, path } = face;
      const rim = (1 - Math.abs(normal.dot(toCamera))) ** 2;
      const diffuse = Math.max(0, normal.dot(light));
      const specular = Math.max(0, normal.dot(highlight)) ** 24;
      const intensity = (.43 + .58 * diffuse + .84 * rim) * brightness;
      const tint = color.map(channel => Math.round(channel * intensity + 115 * specular));
      const opacity = ((front ? .54 : .3) + rim * .4) * (idle ? .35 : 1);
      ctx.fillStyle = `rgba(${tint},${opacity})`;
      ctx.fill(path);
      wire.addPath(path);
    }
    ctx.strokeStyle = `rgba(${color},${front ? .94 : .55})`;
    if (front) {
      ctx.shadowColor = `rgb(${color})`;
      ctx.shadowBlur = MathUtils.clamp(r * .075, 3, 12) * view.dpr;
    }
    ctx.stroke(wire);
  }
  ctx.restore();
}

export function drawStandby(view) {
  const { time } = view;
  const center = new Vector3(0, Math.sin(time * 1.3) * .08, 0);
  const rotation = new Euler(.12 + Math.sin(time * .3) * .1, time * .35 + .55, .06);
  paint(view, { center, state: 'neutral', size: 1, rotation });
}

export class BitVisualizer {
  constructor(id, invalidate) {
    this.sessionId = id;
    this.invalidate = invalidate;
    this.position = new Vector3();
    this.destination = new Vector3();
    this.rotation = new Euler(.08, hashCode(id) % TAU, 0);
    this.state = 'neutral';
    this.morph = 1;
    this.reformStart = null;
    this.satellites = new Map();
  }

  get radius() { return this.reformStart === null ? shape(this.state).radius : shapes.no.radius; }

  sync(row) {
    this.row = row;
    const state = { working: 'thinking', waiting: 'no', compacting: 'no', idle: 'neutral' }[row.state];
    if (state === 'no') {
      this.clearResponse();
      this.reformStart = null;
    }
    if (!this.responseTimer || row.state !== 'working') this.setState(state);
    const active = new Set();
    const add = (item, kind) => {
      const key = kind + item.id;
      active.add(key);
      if (!this.satellites.has(key)) {
        const seed = hashCode(key);
        this.satellites.set(key, { kind, angle: seed % TAU, tilt: .45 + seed % 12 * .15, size: 0 });
      }
    };
    for (const agent of row.agents || []) add(agent, 'agent');
    for (const tool of row.tools || []) add(tool, 'tool');
    for (const [key, item] of this.satellites) {
      item.active = active.has(key);
      if (!item.active && row.state === 'idle') this.satellites.delete(key);
    }
  }

  handleEvent(event) {
    const hook = event.hook_event_name;
    if (hook === 'SessionEnd') return this.shatter();
    if (hook === 'Interrupt' || hook === 'SessionStart' || hook === 'PreCompact') this.reformStart = null;
    if (this.row?.state === 'compacting' && (hook === 'PostToolUse' || hook === 'PostToolUseFailure')) return;
    if (hook === 'Stop' || hook === 'Interrupt' || (hook === 'Notification' && event.notification_type === 'idle_prompt')) {
      this.satellites.clear();
      return this.setState('neutral');
    }
    this.clearResponse();
    if (hook === 'PreCompact') return this.setState('no');
    if (hook === 'PostCompact' && this.row?.state === 'compacting') {
      // Stay on the grid. The next snapshot supplies the state to reform into.
      this.reformStart = performance.now();
      this.morph = 1;
      this.invalidate?.();
      return;
    }
    if (hook === 'PostToolUse' || hook === 'PostToolUseFailure') {
      this.setState(event.tool_use_blocked || hook === 'PostToolUseFailure' ? 'no' : 'yes');
      this.responseTimer = setTimeout(() => {
        this.responseTimer = null;
        if (this.row.state === 'working') this.setState('thinking');
      }, 850);
    }
  }

  clearResponse() {
    clearTimeout(this.responseTimer);
    this.responseTimer = null;
  }

  setState(state) {
    if (!state || state === this.state) return;
    // A turn can end mid-flash, including via a snapshot after reconnecting.
    // Show the complete idle solid on the very next frame.
    if (state === 'neutral') {
      this.clearResponse();
      this.morph = 1;
    } else if (this.reformStart === null && shape(state) !== shape(this.state)) {
      this.previousState = this.state;
      this.morph = 0;
    }
    this.state = state;
    this.invalidate?.();
  }

  shatter() {
    if (this.shatterParticles) return;
    this.dispose();
    const positions = [];
    const velocities = [];
    for (const vertex of shape(this.state).vertices) {
      for (let i = 0; i < 5; i++) {
        const point = vertex.clone().applyEuler(this.rotation);
        positions.push(point.clone().add(this.position));
        velocities.push(point.multiplyScalar(1 + Math.random() * 2).add(new Vector3().randomDirection().multiplyScalar(.7)));
      }
    }
    this.shatterParticles = { positions, userData: { velocities, startTime: Date.now() } };
    this.invalidate?.();
  }

  drawShatter({ ctx, project }, delta) {
    const { positions, userData } = this.shatterParticles;
    const age = (Date.now() - userData.startTime) / 1000;
    if (age > 1.25) return false;
    ctx.fillStyle = `rgba(${palette[this.state]},${1 - age / 1.25})`;
    positions.forEach((point, i) => {
      const velocity = userData.velocities[i];
      point.addScaledVector(velocity, delta);
      velocity.y -= delta * 2;
      const { x, y, scale } = project(point);
      dot(ctx, x, y, Math.max(1, scale * .025));
    });
    return true;
  }

  draw(view, delta) {
    if (this.shatterParticles) return this.drawShatter(view, delta);
    const { time } = view;
    this.position.lerp(this.destination, view.still ? 1 : 1 - Math.exp(-delta * 6));
    const center = this.position.clone();
    center.y += Math.sin(time * 1.55 + this.destination.x) * .065;
    this.rotation.x = .08 + Math.sin(time * .45) * .12;
    this.rotation.y += view.still ? 0 : speed[this.state] * delta;
    this.rotation.z = Math.sin(time * .31) * .06;
    this.morph = view.still ? 1 : Math.min(1, this.morph + delta * 4.5);
    const body = {
      center, size: Math.abs(this.morph * 2 - 1), idle: this.state === 'neutral',
      state: this.morph < .5 ? this.previousState : this.state, rotation: this.rotation
    };
    if (this.reformStart !== null) {
      const progress = (performance.now() - this.reformStart) / reformDuration;
      if (view.still || progress >= 1) this.reformStart = null;
      else {
        body.mesh = reform(progress);
        if (progress < .5) {
          body.state = 'no';
          body.idle = false;
        }
      }
    }
    const objects = [body];
    for (const [key, item] of this.satellites) {
      const agent = item.kind === 'agent';
      const size = item.active ? (agent ? .32 : .15) : 0;
      item.size = view.still ? size : MathUtils.damp(item.size, size, 11, delta);
      if (!item.active && item.size < .01) {
        this.satellites.delete(key);
        continue;
      }
      if (!view.still) item.angle += delta * (agent ? .92 : 1.85);
      const offset = new Vector3(Math.cos(item.angle), 0, Math.sin(item.angle))
        .multiplyScalar(agent ? 1.63 : 1.38).applyEuler(new Euler(.53, 0, item.tilt, 'ZXY'));
      objects.push({ center: offset.add(center), size: item.size, state: agent ? 'neutral' : 'tool', rotation: this.rotation });
    }
    objects.sort((a, b) => view.project(b.center).z - view.project(a.center).z);
    for (const item of objects) paint(view, item);
    return true;
  }

  dispose() {
    this.clearResponse();
    this.reformStart = null;
  }
}
