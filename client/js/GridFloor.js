import { Vector3 } from 'three';

// The floor shares the Bits' camera. It has its own canvas so idle animation
// doesn't redraw a few hundred lines every frame.
export function drawFloor(ctx, { width, height, camera, originX, originY, focal, fitDistance, ground }) {
  ctx.clearRect(0, 0, width, height);
  const step = fitDistance / 12;
  const extent = step * 64;
  const project = (x, z) => new Vector3(x, ground, z).applyMatrix4(camera.matrixWorldInverse);
  function segment(a, b) {
    // Clip in view space before perspective division, including when the
    // viewer orbits below the grid.
    const near = -camera.near;
    if (a.z >= near && b.z >= near) return;
    if (a.z > near) a.lerp(b, (near - a.z) / (b.z - a.z));
    if (b.z > near) b.lerp(a, (near - b.z) / (a.z - b.z));
    ctx.moveTo(originX - focal * a.x / a.z, originY + focal * a.y / a.z);
    ctx.lineTo(originX - focal * b.x / b.z, originY + focal * b.y / b.z);
  }

  ctx.save();
  for (const major of [false, true]) {
    ctx.beginPath();
    for (let i = -64; i <= 64; i++) {
      if ((i % 5 === 0) !== major) continue;
      const offset = i * step;
      segment(project(offset, -extent), project(offset, extent));
      segment(project(-extent, offset), project(extent, offset));
    }
    ctx.strokeStyle = major ? '#007798' : '#00567b';
    ctx.lineWidth = major ? 1 : .8;
    ctx.stroke();
  }

  // OrbitControls keeps the camera level. Fade toward the projected horizon
  // before lines converge to less than a pixel apart.
  const pitch = camera.position.y / Math.max(.001, Math.hypot(camera.position.x, camera.position.z));
  const horizon = originY - focal * pitch;
  const depth = focal * (camera.position.y - ground) / fitDistance;
  const fade = ctx.createLinearGradient(0, horizon, 0, horizon + depth);
  fade.addColorStop(0, 'transparent');
  fade.addColorStop(.23, 'transparent');
  fade.addColorStop(.55, '#0008');
  fade.addColorStop(1, '#000b');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}
