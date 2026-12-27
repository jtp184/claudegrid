import { Vector3, Euler, IcosahedronGeometry, OctahedronGeometry, MathUtils } from 'three';
import { hashCode } from './utils.js';

const TAU = Math.PI * 2;
const palette = {
  neutral: [181, 221], idle: [181, 221], thinking: [275, 214],
  yes: [46, 22], no: [24, 1], tool: [184, 205]
};
const speed = { neutral: .37, idle: .16, thinking: 2.7, yes: .85, no: .6 };

// Extract each immutable solid once. The software renderer projects the same
// triangles at every size, including on machines without WebGL.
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

function star({ vertices, faces }) {
  const spikes = vertices.map(point => point.clone().multiplyScalar(.53));
  const triangles = [];
  for (const [a, b, c] of faces) {
    const tip = vertices[a].clone().add(vertices[b]).add(vertices[c]).setLength(1.23);
    const i = spikes.push(tip) - 1;
    triangles.push([a, b, i], [b, c, i], [c, a, i]);
  }
  return { vertices: spikes, faces: triangles };
}

const gem = solid(new IcosahedronGeometry(1));
const shapes = { yes: solid(new OctahedronGeometry(1.1)), no: star(gem) };
const shape = state => shapes[state] || gem;

function glow(ctx, { x, y }, radius, color) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, 'transparent');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function dot(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

function paint(view, center, state, size, rotation) {
  const { ctx, project } = view;
  const mesh = shape(state);
  const [hue, shade] = palette[state];
  const origin = project(center);
  const r = origin.scale * size;
  if (r < 1 || origin.z < 0) return;
  glow(ctx, origin, r * 2, `hsla(${hue},100%,58%,.37)`);

  const vertices = mesh.vertices.map(p => project(p.clone().applyEuler(rotation).multiplyScalar(size).add(center)));
  const faces = mesh.faces.map(([a, b, c]) => [vertices[a], vertices[b], vertices[c]]);
  faces.sort(([a, b, c], [d, e, f]) => (d.z + e.z + f.z) - (a.z + b.z + c.z));
  ctx.lineJoin = 'round';
  for (const [a, b, c] of faces) {
    const front = (b.x - a.x) * (c.y - a.y) < (b.y - a.y) * (c.x - a.x);
    const dx = ((a.x + b.x + c.x) / 3 - origin.x) / r;
    const dy = ((a.y + b.y + c.y) / 3 - origin.y) / r;
    const light = MathUtils.clamp(.48 - dy * .49 - dx * .3, 0, 1);
    const tint = MathUtils.lerp(shade, hue, light);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.closePath();
    if (front) {
      const fill = ctx.createLinearGradient(a.x, a.y, c.x, c.y);
      fill.addColorStop(0, `hsla(${tint},95%,${25 + light * 47}%,.84)`);
      fill.addColorStop(1, `hsla(${tint + 7},100%,${21 + light * 37}%,.62)`);
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = `hsla(${hue},100%,${front ? 80 : 62}%,${front ? .8 : .45})`;
    ctx.lineWidth = MathUtils.clamp(r / 90, .6, 1.6);
    ctx.stroke();
  }
  if (r < 12) return;
  ctx.fillStyle = 'white';
  for (const vertex of vertices) {
    if (vertex.z > origin.z) continue;
    glow(ctx, vertex, r * .12, `hsla(${hue},100%,80%,.98)`);
    ctx.fillStyle = '#ecfcff';
    dot(ctx, vertex.x, vertex.y, Math.max(1.25, r * .019));
  }
}

function orbit(view, time, angle, tilt, radius, front) {
  const { ctx, project } = view;
  const begin = front ? 0 : Math.PI;
  const at = t => project(new Vector3(Math.cos(t) * radius, 0, Math.sin(t) * radius)
    .applyEuler(new Euler(tilt, 0, angle, 'ZXY')));
  ctx.strokeStyle = front ? '#7feaff80' : '#5899e05e';
  ctx.lineWidth = .85;
  ctx.beginPath();
  for (let i = 0; i <= 90; i++) {
    const point = at(begin + Math.PI * i / 90);
    ctx.lineTo(point.x, point.y);
  }
  ctx.stroke();
  for (const offset of [0, Math.PI]) {
    const t = (time + offset) % TAU;
    if ((t < Math.PI) !== front) continue;
    const point = at(t);
    glow(ctx, point, 15, '#36cfffad');
    ctx.fillStyle = '#ddfcff';
    dot(ctx, point.x, point.y, 2.2);
  }
}

export function drawStandby(view, time) {
  const center = new Vector3(0, Math.sin(time) * .06, 0);
  for (const front of [false, true]) {
    orbit(view, time * .33 + .6, .32, .33, 2.18, front);
    orbit(view, time * .48 + 2.65, -.28, .24, 1.88, front);
    if (!front) paint(view, center, 'neutral', .96, new Euler(.43, time * .18 + .55, .16));
  }
}

export class BitVisualizer {
  constructor(id, invalidate) {
    this.sessionId = id;
    this.invalidate = invalidate;
    this.position = new Vector3();
    this.destination = new Vector3();
    this.rotation = new Euler(.3, hashCode(id) % 6, .12);
    this.state = 'neutral';
    this.morph = 1;
    this.satellites = new Map();
  }

  sync(row) {
    this.row = row;
    const state = { working: 'thinking', waiting: 'no', idle: 'neutral' }[row.state];
    if (!this.yesRevertTimer || row.state !== 'working') this.setState(state);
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
    for (const [key, item] of this.satellites) item.active = active.has(key);
  }

  handleEvent(event) {
    if (event.hook_event_name === 'SessionEnd') return this.shatter();
    clearTimeout(this.yesRevertTimer);
    this.yesRevertTimer = null;
    if (['PostToolUse', 'PostToolUseFailure'].includes(event.hook_event_name)) {
      this.setState(event.tool_use_blocked ? 'no' : 'yes');
      this.yesRevertTimer = setTimeout(() => {
        this.yesRevertTimer = null;
        if (this.row.state === 'working') this.setState('thinking');
      }, 850);
    }
  }

  setState(state) {
    if (!state || state === this.state) return;
    if (shape(state) !== shape(this.state)) {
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
  }

  drawShatter({ ctx, project }, delta) {
    const { positions, userData } = this.shatterParticles;
    const age = (Date.now() - userData.startTime) / 1000;
    if (age > 1.25) return false;
    ctx.fillStyle = `hsla(${palette[this.state][0]},100%,69%,${1 - age / 1.25})`;
    positions.forEach((point, i) => {
      const velocity = userData.velocities[i];
      point.addScaledVector(velocity, delta);
      velocity.y -= delta * 2;
      const { x, y, scale } = project(point);
      dot(ctx, x, y, Math.max(1, scale * .025));
    });
    return true;
  }

  draw(view, delta, time) {
    if (this.shatterParticles) return this.drawShatter(view, delta);
    this.position.lerp(this.destination, view.still ? 1 : 1 - Math.exp(-delta * 6));
    const center = this.position.clone();
    center.y += Math.sin(time * 1.55 + this.destination.x) * .065;
    this.rotation.y += view.still ? 0 : speed[this.state] * delta;
    this.morph = view.still ? 1 : Math.min(1, this.morph + delta * 4.5);
    const body = {
      center, size: .25 + .75 * Math.abs(this.morph * 2 - 1),
      state: this.morph < .5 ? this.previousState : this.state, rotation: this.rotation
    };
    const objects = [body];
    for (const [key, item] of this.satellites) {
      const agent = item.kind === 'agent';
      const size = item.active ? (agent ? .3 : .115) : 0;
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
    for (const item of objects) paint(view, item.center, item.state, item.size, item.rotation);
    return true;
  }

  dispose() { clearTimeout(this.yesRevertTimer); }
}
