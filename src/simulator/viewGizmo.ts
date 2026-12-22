import * as THREE from 'three';
import { StudioTheme } from './types';

type AxisId = 'top' | 'bottom' | 'right' | 'left' | 'front' | 'back';

interface AxisDef {
  id: AxisId;
  opposite: AxisId;
  label: string;
  dir: THREE.Vector3;
  color: string;
  stroke: string;
  alwaysSolid: boolean;
}

const AXES: AxisDef[] = [
  { id: 'top', opposite: 'bottom', label: '顶', dir: new THREE.Vector3(0, 1, 0), color: '#0ea5e9', stroke: '#38bdf8', alwaysSolid: true },
  { id: 'bottom', opposite: 'top', label: '底', dir: new THREE.Vector3(0, -1, 0), color: '#f59e0b', stroke: '#fbbf24', alwaysSolid: true },
  { id: 'right', opposite: 'left', label: '右', dir: new THREE.Vector3(1, 0, 0), color: '#ef4444', stroke: '#f87171', alwaysSolid: true },
  { id: 'left', opposite: 'right', label: '左', dir: new THREE.Vector3(-1, 0, 0), color: '#ef4444', stroke: '#f87171', alwaysSolid: false },
  { id: 'front', opposite: 'back', label: '前', dir: new THREE.Vector3(0, 0, 1), color: '#3b82f6', stroke: '#60a5fa', alwaysSolid: true },
  { id: 'back', opposite: 'front', label: '后', dir: new THREE.Vector3(0, 0, -1), color: '#3b82f6', stroke: '#60a5fa', alwaysSolid: false }
];

const AXIS_MAP = new Map<AxisId, AxisDef>(AXES.map((a) => [a.id, a]));

export interface ViewGizmoCallbacks {
  onSelectDirection: (dir: THREE.Vector3) => void;
  onHome: () => void;
  onFitCircuit: () => void;
  onOrbitDelta: (dAzimuth: number, dPolar: number) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Blender-inspired minimalist semantic 3-axis orientation gizmo (pure SVG, 0 WebGL draw calls).
 * - Syncs 1:1 with Three.js camera quaternion (skips DOM writes when stationary)
 * - Click any handle (`顶/底/前/后/左/右`) for smooth camera transition (clicking front-facing handle flips opposite!)
 * - Drag anywhere on the gizmo to orbit the 3D scene smoothly
 * - Click `⌂` or double-click to reset to default 3D isometric view
 */
export class ViewOrientationGizmo {
  private root: HTMLElement;
  private svg: SVGSVGElement;
  private depthGroup: SVGGElement;
  private underTag: HTMLDivElement;

  private items: {
    def: AxisDef;
    line: SVGLineElement;
    group: SVGGElement;
    circle: SVGCircleElement;
    text: SVGTextElement;
    vx: number;
    vy: number;
    vz: number;
  }[];

  private sortedItems: ViewOrientationGizmo['items'];
  private prevOrderIds: AxisId[] = [];
  private invQuat = new THREE.Quaternion();
  private lastQuat = new THREE.Quaternion(99, 99, 99, 99);
  private lastUnder = false;
  private isOrthographicTop = false;
  private scratchVec = new THREE.Vector3();

  private readonly cx = 48;
  private readonly cy = 48;
  private readonly armR = 31;

  constructor(container: HTMLElement, cb: ViewGizmoCallbacks) {
    this.root = container;
    this.root.innerHTML = '';
    this.root.classList.add('view-gizmo');

    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('viewBox', '0 0 96 96');
    this.svg.setAttribute('width', '96');
    this.svg.setAttribute('height', '96');
    this.svg.classList.add('vg-svg');

    // Subtle center pivot dot
    const hub = document.createElementNS(SVG_NS, 'circle');
    hub.setAttribute('cx', String(this.cx));
    hub.setAttribute('cy', String(this.cy));
    hub.setAttribute('r', '2.5');
    hub.classList.add('vg-hub');
    this.svg.appendChild(hub);

    this.depthGroup = document.createElementNS(SVG_NS, 'g');
    this.svg.appendChild(this.depthGroup);

    this.items = AXES.map((def) => {
      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', String(this.cx));
      line.setAttribute('y1', String(this.cy));
      line.setAttribute('stroke', def.stroke);
      line.setAttribute('stroke-linecap', 'round');
      line.classList.add('vg-stem');

      const group = document.createElementNS(SVG_NS, 'g');
      group.classList.add('vg-node');
      group.dataset.axis = def.id;
      if (def.id === 'top') {
        const title = document.createElementNS(SVG_NS, 'title');
        title.textContent = '正交俯视';
        group.appendChild(title);
      }

      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('stroke', def.stroke);
      circle.setAttribute('stroke-width', '1.6');
      circle.classList.add('vg-dot');

      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('dominant-baseline', 'central');
      text.classList.add('vg-label');
      text.textContent = def.label;

      group.appendChild(circle);
      group.appendChild(text);
      this.depthGroup.appendChild(line);
      this.depthGroup.appendChild(group);

      return { def, line, group, circle, text, vx: 0, vy: 0, vz: 0 };
    });
    this.sortedItems = [...this.items];

    this.root.appendChild(this.svg);

    const addAction = (className: string, label: string, title: string, icon: string, activate: () => void) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `vg-action-btn ${className}`;
      button.title = title;
      button.setAttribute('aria-label', label);
      button.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="${icon}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        activate();
      });
      this.root.appendChild(button);
      return button;
    };
    addAction('vg-home-btn', '回到桌面中心', '回到桌面中心并复位 3D 视角（也可双击导航球）',
      'M2.5 7.6 8 3l5.5 4.6M4.2 6.5V13h7.6V6.5', cb.onHome);
    const fitButton = addAction('vg-fit-btn', '适应电路', '适应电路（F）',
      'M6 2.5H2.5V6M10 2.5h3.5V6M2.5 10v3.5H6m7.5-3.5v3.5H10', cb.onFitCircuit);
    fitButton.setAttribute('aria-keyshortcuts', 'F');

    this.underTag = document.createElement('div');
    this.underTag.className = 'vg-under-tag hidden';
    this.underTag.textContent = '底面仰视';
    this.root.appendChild(this.underTag);

    // Drag-to-orbit & click-handle-to-snap
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let downAxis: AxisId | null = null;

    this.svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      dragging = true;
      moved = false;
      startX = lastX = e.clientX;
      startY = lastY = e.clientY;
      const nodeEl = (e.target as Element | null)?.closest('.vg-node') as SVGGElement | null;
      downAxis = (nodeEl?.dataset.axis as AxisId | undefined) ?? null;
      this.svg.classList.add('is-dragging');
      try {
        this.svg.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });

    this.svg.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      e.stopPropagation();
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) {
        moved = true;
      }
      if (moved) {
        cb.onOrbitDelta(dx * 0.012, dy * 0.012);
      }
    });

    const finishPointer = (e: PointerEvent, commitClick: boolean) => {
      if (!dragging) return;
      e.stopPropagation();
      dragging = false;
      this.svg.classList.remove('is-dragging');
      try {
        if (this.svg.hasPointerCapture(e.pointerId)) this.svg.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (commitClick && !moved && downAxis) {
        const item = this.items.find((it) => it.def.id === downAxis);
        if (item) {
          // A near-top perspective view can still snap to exact orthographic top.
          const canFlip = item.def.id !== 'top' || this.isOrthographicTop;
          const targetDef = canFlip && item.vz > 0.96 ? AXIS_MAP.get(item.def.opposite)! : item.def;
          cb.onSelectDirection(targetDef.dir);
        }
      }
      downAxis = null;
    };

    this.svg.addEventListener('pointerup', (e) => finishPointer(e, true));
    this.svg.addEventListener('pointercancel', (e) => finishPointer(e, false));
    this.svg.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      cb.onHome();
    });
  }

  setTheme(theme: StudioTheme) {
    this.root.classList.toggle('is-light', theme === 'light');
  }

  /** Sync 3D orientation from main Three.js camera (no-op when camera is stationary!) */
  syncFromCamera(camera: THREE.Camera) {
    this.isOrthographicTop = camera instanceof THREE.OrthographicCamera;
    const isUnder = camera.position.y < -0.15;
    if (isUnder !== this.lastUnder) {
      this.lastUnder = isUnder;
      this.underTag.classList.toggle('hidden', !isUnder);
    }

    const q = camera.quaternion;
    if (
      Math.abs(q.x - this.lastQuat.x) < 1e-4 &&
      Math.abs(q.y - this.lastQuat.y) < 1e-4 &&
      Math.abs(q.z - this.lastQuat.z) < 1e-4 &&
      Math.abs(q.w - this.lastQuat.w) < 1e-4
    ) {
      return;
    }
    this.lastQuat.copy(q);
    this.invQuat.copy(q).invert();

    for (const it of this.items) {
      this.scratchVec.copy(it.def.dir).applyQuaternion(this.invQuat);
      it.vx = this.scratchVec.x;
      it.vy = this.scratchVec.y;
      it.vz = this.scratchVec.z;
    }

    // Painter's depth order (in-place sort on preallocated array, exact full AxisId comparison -> 0 allocs & no 'b' collision!)
    this.sortedItems.sort((a, b) => a.vz - b.vz);
    let orderChanged = this.prevOrderIds.length !== this.sortedItems.length;
    if (!orderChanged) {
      for (let i = 0; i < this.sortedItems.length; i++) {
        if (this.prevOrderIds[i] !== this.sortedItems[i].def.id) {
          orderChanged = true;
          break;
        }
      }
    }
    if (orderChanged) {
      this.prevOrderIds.length = this.sortedItems.length;
      for (let i = 0; i < this.sortedItems.length; i++) {
        const it = this.sortedItems[i];
        this.prevOrderIds[i] = it.def.id;
        this.depthGroup.appendChild(it.line);
        this.depthGroup.appendChild(it.group);
      }
    }

    for (const it of this.items) {
      const sx = this.cx + it.vx * this.armR;
      const sy = this.cy - it.vy * this.armR;
      const isFront = it.vz >= -0.05;
      const depth01 = (it.vz + 1) * 0.5; // 0 (back) .. 1 (front)

      // Radius scales subtly with depth for crisp 3D parallax feel
      const r = isFront ? 9.6 + depth01 * 2.2 : 7.2 + depth01 * 1.8;

      // Stem line from center to handle edge (avoid crossing inside translucent ring)
      const len = Math.hypot(sx - this.cx, sy - this.cy);
      const trimEnd = len > r ? (len - r) / len : 0;
      const lx2 = this.cx + (sx - this.cx) * trimEnd;
      const ly2 = this.cy + (sy - this.cy) * trimEnd;
      it.line.setAttribute('x2', lx2.toFixed(1));
      it.line.setAttribute('y2', ly2.toFixed(1));
      it.line.setAttribute('stroke-width', it.def.alwaysSolid ? (isFront ? '2.2' : '1.5') : '1.2');
      it.line.setAttribute(
        'stroke-opacity',
        it.def.alwaysSolid ? (isFront ? '0.9' : '0.35') : isFront ? '0.62' : '0.18'
      );

      it.circle.setAttribute('cx', sx.toFixed(1));
      it.circle.setAttribute('cy', sy.toFixed(1));
      it.circle.setAttribute('r', r.toFixed(1));

      const showSolid = it.def.alwaysSolid ? isFront || it.def.id === 'bottom' : it.vz > 0.28;
      if (showSolid) {
        it.circle.setAttribute('fill', it.def.color);
        it.circle.setAttribute('fill-opacity', isFront ? '0.96' : '0.45');
        it.circle.setAttribute('stroke-opacity', isFront ? '1' : '0.5');
      } else {
        it.circle.setAttribute('fill', it.def.color);
        it.circle.setAttribute('fill-opacity', isFront ? '0.26' : '0.14');
        it.circle.setAttribute('stroke-opacity', isFront ? '0.88' : '0.42');
      }

      it.text.setAttribute('x', sx.toFixed(1));
      it.text.setAttribute('y', sy.toFixed(1));
      const showLabel = isFront || it.def.id === 'top' || it.def.id === 'bottom';
      it.text.setAttribute('opacity', showLabel ? (isFront ? '1' : '0.55') : '0');
      it.text.setAttribute('font-size', isFront ? '9.5' : '8');
    }
  }
}
