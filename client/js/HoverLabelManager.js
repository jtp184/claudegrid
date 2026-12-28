import { byId, element, providerName, stateName } from './utils.js';

export class HoverLabelManager {
  constructor(canvas, onClick) {
    this.labels = new Map();
    const hit = event => {
      const { offsetX: x, offsetY: y } = event;
      let nearest;
      for (const label of this.labels.values()) {
        const point = label.point;
        if (!label.hidden && point && Math.hypot(point.x - x, point.y - y) < point.radius &&
            (!nearest || point.z < nearest.point.z)) nearest = label;
      }
      return nearest;
    };
    const hover = label => {
      this.hovered?.classList.remove('hover');
      this.hovered = label;
      label?.classList.add('hover');
      canvas.style.cursor = label ? 'pointer' : '';
    };
    canvas.addEventListener('pointermove', event => hover(hit(event)));
    canvas.addEventListener('pointerleave', () => hover());
    canvas.addEventListener('pointerdown', event => {
      this.down = { label: hit(event), x: event.offsetX, y: event.offsetY };
    });
    canvas.addEventListener('click', event => {
      const label = hit(event);
      if (label && label === this.down?.label &&
          Math.hypot(this.down.x - event.offsetX, this.down.y - event.offsetY) < 5) label.click();
    });
    this.onClick = onClick;
  }

  sync(rows, selected) {
    for (const [id, label] of this.labels) {
      if (!rows.has(id)) {
        label.remove();
        this.labels.delete(id);
      }
    }
    for (const row of rows.values()) {
      let label = this.labels.get(row.id);
      if (!label) {
        label = element('button', 'bit-label');
        label.append(element('strong', ''), element('small', ''), element('em', ''));
        label.onclick = () => this.onClick(row.id);
        byId('hover-labels').append(label);
        this.labels.set(row.id, label);
      }
      const file = row.lastFile || row.directory || '';
      const detail = row.directory && row.lastFile?.startsWith(row.directory + '/')
        ? '.' + file.slice(row.directory.length) : file;
      label.className = 'bit-label state-' + row.state + (row.id === selected ? ' selected' : '') +
        (row.observed ? ' observed' : '') + (label === this.hovered ? ' hover' : '');
      label.children[0].textContent = row.name;
      const provider = providerName(row.provider);
      const shortName = provider.split(' ')[0];
      label.children[1].replaceChildren(shortName, element('span', '', provider.slice(shortName.length)),
        ' · ' + stateName[row.state]);
      label.children[2].textContent = detail.length > 36 ? '…' + detail.slice(-35) : detail;
      label.title = [row.name, file].filter(Boolean).join('\n');
      label.setAttribute('aria-label', row.name + ' · ' + label.children[1].textContent);
    }
  }

  position(id, point, radius, width, height, labelWidth) {
    const label = this.labels.get(id);
    if (!label) return;
    const { x, y, scale } = point;
    const extent = scale * radius;
    label.point = { x, y, z: point.z, radius: extent };
    label.hidden = x < 0 || x > width || y > height || y < 0 || point.z <= 0;
    if (label.hidden) return;
    const center = Math.max(labelWidth / 2 + 3, Math.min(width - labelWidth / 2 - 3, x));
    const gap = Math.ceil(extent + scale * .12 + 8);
    const top = Math.max(54, y - gap);
    const bottom = Math.min(height - 32, y + gap);
    label.style.maxWidth = labelWidth + 'px';
    label.style.setProperty('--detail-width', Math.floor(2 * Math.min(center, width - center) - 6) + 'px');
    label.style.setProperty('--span', Math.round(bottom - top) + 'px');
    label.style.transform = `translate(${Math.round(center)}px, ${Math.round(bottom)}px) translateX(-50%)`;
  }
}
