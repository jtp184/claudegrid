import { PerspectiveCamera, Vector3, MathUtils, MOUSE } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BitVisualizer, drawStandby } from './BitVisualizer.js';
import { HoverLabelManager } from './HoverLabelManager.js';
import { byId } from './utils.js';

export class SessionGrid {
  constructor(canvas, { onBitClick }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sessions = new Map();
    this.labels = new HoverLabelManager(canvas, onBitClick);
    this.camera = new PerspectiveCamera(36);
    this.camera.position.z = 5;
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.enabled = false;
    this.controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE };
    this.controls.minPolarAngle = .45;
    this.controls.maxPolarAngle = Math.PI - .45;
    this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.view = { ctx: this.ctx, project: point => this.project(point) };
    this.resize = new ResizeObserver(() => this.onResize());
    this.resize.observe(canvas);
    this.resize.observe(byId('standby'));
    this.onResize();
    this.time = 0;
    this.update = this.update.bind(this);
    this.frame = requestAnimationFrame(this.update);
  }

  onResize() {
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio);
    this.canvas.width = this.width * dpr;
    this.canvas.height = this.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.layout();
  }

  layout() {
    const count = this.rows?.length;
    const width = this.width;
    const height = Math.max(1, this.height - 70);
    if (!width || !count) return;
    // Maximize radius while reserving space for labels in each grid cell.
    let columns = 1;
    let radius = -Infinity;
    for (let i = 1; i <= count; i++) {
      const candidate = Math.min(width / i / 4.05, (height / Math.ceil(count / i) - 62) / 3.5);
      if (candidate > radius) { columns = i; radius = candidate; }
    }
    radius = MathUtils.clamp(radius, 10, 145);
    const lines = Math.ceil(count / columns);
    this.labelWidth = Math.min(225, width / columns - 8);
    this.focal = .5 * height / Math.tan(MathUtils.degToRad(this.camera.fov / 2));
    this.fitDistance = Math.max(3.85, this.focal / radius);
    this.controls.minDistance = 3;
    this.controls.maxDistance = Math.max(50, this.fitDistance * 3);
    this.originX = width / 2;
    this.originY = height / 2 - 23;
    this.rows.forEach((row, index) => {
      const line = Math.floor(index / columns);
      const itemsInLine = Math.min(columns, count - line * columns);
      const x = (index % columns - (itemsInLine - 1) / 2) * Math.min(width / columns / radius, 5.25);
      const y = ((lines - 1) / 2 - line) * (3.5 + 62 / radius);
      const bit = this.sessions.get(row.id);
      bit.destination.set(x, y, 0);
      if (!bit.placed || this.motion.matches) bit.position.copy(bit.destination);
      bit.placed = true;
    });
    this.reset();
  }

  zoom(multiplier) {
    this.camera.position.multiplyScalar(multiplier);
    this.controls.update();
  }

  reset() {
    this.camera.position.set(0, 0, this.fitDistance || 5);
    this.controls.update();
  }

  getBit(id) {
    return this.sessions.get(id) || [...this.sessions.values()].find(bit => bit.row?.providerSessionId === id);
  }

  handleEvent(event) {
    this.getBit(event.gridSessionId || event.session_id)?.handleEvent(event);
  }

  sync(sessions, selected) {
    const live = sessions.filter(row => row.state !== 'offline');
    const roots = live.filter(row => !row.parentId || !live.some(parent => parent.id === row.parentId));
    const relayout = roots.length !== this.rows?.length || roots.some((row, i) => row.id !== this.rows[i].id);
    this.rows = roots;
    this.controls.enabled = roots.length > 0;
    this.labels.sync(roots, selected);
    for (const [id, bit] of this.sessions) {
      if (!roots.some(row => row.id === id)) bit.shatter();
    }
    for (const row of roots) {
      let bit = this.sessions.get(row.id);
      if (!bit || bit.shatterParticles) {
        bit = new BitVisualizer(row.id);
        this.sessions.set(row.id, bit);
      }
      const children = live.filter(child => child.parentId === row.id);
      bit.sync(children.length ? { ...row, agents: [...(row.agents || []), ...children] } : row);
    }
    if (relayout) this.layout();
  }

  project(point) {
    const { x, y, z } = point.clone().applyMatrix4(this.camera.matrixWorldInverse);
    const scale = this.focal / Math.max(.2, -z);
    return { x: this.originX + x * scale, y: this.originY - y * scale, z: -z, scale };
  }

  update(timestamp) {
    this.frame = requestAnimationFrame(this.update);
    const still = this.view.still = this.motion.matches;
    if (!this.width || !this.height || timestamp - this.last < (still ? 100 : 24)) return;
    const delta = Math.min(.1, (timestamp - this.last) / 1000 || .016);
    this.last = timestamp;
    if (!still) this.time += delta;
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.controls.update();
    this.camera.updateMatrixWorld();
    if (!this.sessions.size) {
      const box = byId('standby').getBoundingClientRect();
      const canvas = this.canvas.getBoundingClientRect();
      this.originX = box.left - canvas.left + box.width / 2;
      this.originY = box.top - canvas.top + box.height / 2 - 4;
      this.focal = Math.min(box.height * 1.57, Math.min(this.width, box.width) * .93);
      this.camera.position.set(0, 0, 5);
      this.camera.lookAt(0, 0, 0);
      this.camera.updateMatrixWorld();
      drawStandby(this.view, this.time);
      return;
    }
    for (const [id, bit] of this.sessions) {
      if ((still && bit.shatterParticles) || !bit.draw(this.view, delta, this.time)) {
        this.sessions.delete(id);
        continue;
      }
      this.labels.position(id, this.project(bit.position), this.width, this.height, this.labelWidth);
    }
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    for (const bit of this.sessions.values()) bit.dispose();
  }
}
