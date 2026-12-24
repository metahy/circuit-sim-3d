import { Vector3 } from 'three';
import { findNearestBoardHole, getBoardHoleDef, getHoleWorldPos, HOLE_SNAP_RADIUS } from './breadboard';
import { getCatalogItem, getPinWorldXZ } from './catalog';
import { getTerminalConnections } from './circuitTrace';
import type { CircuitMNASolver } from './mnaSolver';
import type { SimulatorScene3D } from './simScene';
import type { SimFrameResult, SimProjectSnapshot, WireEndpoint } from './types';
import { formatCurrent, MIN_DISPLAY_CURRENT } from './uiPanels';

type MeterMode = 'current' | 'voltage';
type PickSlot = 'branch' | 'positive' | 'reference';
type Point = WireEndpoint | { type: 'wire-end'; uid: string; end: 'from' | 'to' };
type Branch = { kind: 'wire' | 'component'; uid: string };
type Hit = ReturnType<SimulatorScene3D['raycastWorkbench']>;

const twoTerminalBranches = new Set([
  'battery', 'resistor', 'led', 'diode', 'capacitor', 'motor', 'switch', 'button', 'ldr', 'buzzer', 'piezo'
]);

function getBranchPins(modelId: string) {
  const { kind, pins } = getCatalogItem(modelId);
  if (!twoTerminalBranches.has(kind) || (pins.length !== 2 && kind !== 'button')) return null;
  return kind === 'battery' ? [pins[1], pins[0]] : [pins[0], pins[1]];
}

function formatVoltage(volts: number): string {
  if (volts !== 0 && Math.abs(volts) < 0.01) return `${(volts * 1000).toFixed(1)} mV`;
  return `${volts.toFixed(2)} V`;
}

export class MeasurementTools {
  private mode: MeterMode | null = null;
  private picking: PickSlot | null = null;
  private active = false;
  private points: Record<'positive' | 'reference', Point | null> = { positive: null, reference: null };
  private branch: Branch | null = null;
  private current: number | undefined;
  private voltage: number | null | undefined;
  private readonly controls: HTMLButtonElement[];
  private readonly rows: Record<PickSlot, HTMLButtonElement>;
  private readonly readout: HTMLElement;
  private readonly status: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly choices: HTMLElement;
  private readonly swap: HTMLButtonElement;
  private readonly card: HTMLElement;
  private readonly tip = new Vector3();
  private readonly directionPoint = new Vector3();

  constructor(
    private readonly panel: HTMLElement,
    private readonly markers: HTMLCollectionOf<HTMLElement>,
    private readonly scene: SimulatorScene3D,
    private readonly solver: CircuitMNASolver,
    private readonly getProject: () => SimProjectSnapshot,
    private readonly getFrame: () => SimFrameResult
  ) {
    panel.innerHTML = `
      <div class="measure-modes">
        <button type="button" data-meter="current" aria-pressed="false">电流表 <b>A</b></button>
        <button type="button" data-meter="voltage" aria-pressed="false">电压表 <b>V</b></button>
      </div>
      <div class="measure-card" hidden>
        <header class="measure-display">
          <output class="measure-value">—</output>
          <span class="measure-status"></span>
        </header>
        <button class="measure-row" type="button" data-pick="branch"><b>A</b><span></span></button>
        <button class="measure-row" type="button" data-pick="positive"><b>V+</b><span></span></button>
        <button class="measure-row" type="button" data-pick="reference"><b>COM</b><span></span></button>
        <p class="measure-hint"></p>
        <div class="measure-choices" hidden></div>
        <footer class="measure-actions">
          <button type="button" data-swap>交换表笔</button>
          <button type="button" data-clear>清空测点</button>
        </footer>
      </div>`;
    this.controls = Array.from(panel.querySelectorAll<HTMLButtonElement>('[data-meter]'));
    this.rows = {
      branch: panel.querySelector('[data-pick="branch"]')!,
      positive: panel.querySelector('[data-pick="positive"]')!,
      reference: panel.querySelector('[data-pick="reference"]')!
    };
    this.card = panel.querySelector('.measure-card')!;
    this.readout = panel.querySelector('.measure-value')!;
    this.status = panel.querySelector('.measure-status')!;
    this.hint = panel.querySelector('.measure-hint')!;
    this.choices = panel.querySelector('.measure-choices')!;
    this.swap = panel.querySelector('[data-swap]')!;
    for (const control of this.controls) control.addEventListener('click', () => this.selectMode(control.dataset.meter as MeterMode));
    for (const [slot, button] of Object.entries(this.rows)) {
      button.addEventListener('click', () => this.arm(slot as PickSlot));
    }
    this.swap.addEventListener('click', () => {
      [this.points.positive, this.points.reference] = [this.points.reference, this.points.positive];
      if (typeof this.voltage === 'number') this.voltage = -this.voltage;
      this.finishPick();
    });
    panel.querySelector('[data-clear]')!.addEventListener('click', () => {
      if (this.mode === 'current') {
        this.branch = null;
        this.current = undefined;
      } else {
        this.points = { positive: null, reference: null };
        this.voltage = undefined;
      }
      this.arm(this.mode === 'current' ? 'branch' : 'positive');
    });
  }

  get isPicking(): boolean { return this.active && this.picking !== null; }
  get wireUid(): string | null {
    return this.active && this.mode === 'current' && this.branch?.kind === 'wire' ? this.branch.uid : null;
  }

  setInspect(active: boolean) {
    if (this.active === active) return;
    this.active = active;
    this.panel.hidden = !active;
    this.finishPick();
    if (!active) for (const marker of this.markers) marker.hidden = true;
  }

  cancel(): boolean {
    if (!this.active || !this.mode) return false;
    if (!this.picking && this.choices.hidden) this.mode = null;
    this.finishPick();
    return true;
  }

  invalidate() {
    this.current = this.voltage = undefined;
    const project = this.getProject();
    for (const slot of ['positive', 'reference'] as const) {
      const point = this.points[slot];
      if (point && !this.resolvePoint(point, project)) this.points[slot] = null;
    }
    if (this.branch && !this.branchEnds(this.branch, project)) this.branch = null;
    this.finishPick();
  }

  reset() {
    this.points = { positive: null, reference: null };
    this.branch = null;
    this.current = this.voltage = undefined;
    this.mode = null;
    this.finishPick();
  }

  pick(hit: Hit, xray: boolean): boolean {
    if (!this.isPicking || !this.picking) return false;
    const project = this.getProject();
    const bodyDist = hit.compHits[0]?.distance ?? Infinity;
    const boardDist = hit.boardHits[0]?.distance ?? Infinity;
    const front = xray ? Infinity : Math.min(bodyDist, boardDist);
    const wireHit = hit.wireHits[0];
    const wire = wireHit && wireHit.distance <= front + 0.08
      ? project.wires.find((item) => item.uid === wireHit.object.userData.wireUid)
      : undefined;
    const pinHit = hit.pinHits[0];
    const endpoint: WireEndpoint | null = pinHit && pinHit.distance <= front + 0.08
      ? { type: 'pin', compUid: pinHit.object.userData.compUid, pinId: pinHit.object.userData.pinId }
      : hit.holeHit && (xray || boardDist <= bodyDist + 0.02)
        ? { type: 'hole', boardUid: hit.holeHit.boardUid, holeId: hit.holeHit.holeId }
        : null;

    if (this.picking === 'branch') {
      if (wire) this.selectBranch({ kind: 'wire', uid: wire.uid });
      else if (endpoint) this.pickBranchAt(endpoint, project);
      else this.hint.textContent = '点一根导线、插孔或引脚来选支路。';
    } else {
      let point: Point | null = endpoint;
      if (wire && wireHit) {
        const from = this.scene.resolveEndpointWorldPos(wire.from, project.components);
        const to = this.scene.resolveEndpointWorldPos(wire.to, project.components);
        const end = from && to && wireHit.point.distanceToSquared(to) < wireHit.point.distanceToSquared(from) ? 'to' : 'from';
        point = { type: 'wire-end', uid: wire.uid, end };
      }
      if (point) {
        const slot = this.picking;
        this.points[slot] = point;
        this.voltage = undefined;
        if (slot === 'positive' && !this.points.reference) this.arm('reference');
        else this.finishPick();
      } else this.hint.textContent = '点插孔、引脚或导线，放置当前表笔。';
    }
    return true;
  }

  private captureCurrent(frame: SimFrameResult) {
    if (!this.branch) return;
    const telemetry = this.branch.kind === 'wire' ? frame.wires : frame.components;
    this.current = telemetry[this.branch.uid]?.current;
  }

  private captureVoltage() {
    if (!this.points.positive || !this.points.reference) return;
    const project = this.getProject();
    const positive = this.resolvePoint(this.points.positive, project);
    const reference = this.resolvePoint(this.points.reference, project);
    this.voltage = positive && reference ? this.solver.measureVoltage(positive, reference) : undefined;
  }

  freeze() {
    this.captureCurrent(this.getFrame());
    this.captureVoltage();
  }

  update() {
    if (!this.active || !this.mode) return;
    const frame = this.getFrame();
    const isCurrent = this.mode === 'current';
    if (frame.running) {
      if (isCurrent) this.captureCurrent(frame);
      else this.captureVoltage();
    }
    const value = isCurrent ? this.current : this.voltage;
    const display = typeof value === 'number' ? (isCurrent ? formatCurrent(value) : formatVoltage(value)) : '—';
    const status = value === null ? '无共同参考' : value === undefined
      ? (!frame.running ? '等待运行' : '等待测点')
      : frame.running ? '实时' : '已暂停';
    if (this.readout.textContent !== display) this.readout.textContent = display;
    if (this.status.textContent !== status) this.status.textContent = status;
  }

  syncMarkers(width: number, height: number) {
    if (!this.active || !this.mode) return;
    const [positive, reference, flow] = this.markers;
    if (this.mode === 'voltage') {
      flow.hidden = true;
      const project = this.getProject();
      const a = this.points.positive && this.resolvePoint(this.points.positive, project);
      const b = this.points.reference && this.resolvePoint(this.points.reference, project);
      const p = this.placeMarker(positive, a ? this.anchor(a, project) : null, width, height);
      const r = this.placeMarker(reference, b ? this.anchor(b, project) : null, width, height);
      const offset = p && r && Math.abs(p.x - r.x) < 37 && Math.abs(p.y - r.y) < 24
        ? (p.x <= r.x ? -20 : 20)
        : 0;
      positive.style.setProperty('--measure-offset', `${offset}px`);
      reference.style.setProperty('--measure-offset', `${-offset}px`);
      return;
    }
    positive.hidden = reference.hidden = true;
    if (!this.branch) {
      flow.hidden = true;
      return;
    }
    const path = this.branch.kind === 'wire' ? this.scene.getMeasurementWireCurve(this.branch.uid) : undefined;
    if (path) {
      path.getPointAt(0.5, this.tip);
      path.getPointAt(0.53, this.directionPoint);
    } else {
      const project = this.getProject();
      const ends = this.branchEnds(this.branch, project);
      const a = ends ? this.anchor(ends[0], project) : null;
      const b = ends ? this.anchor(ends[1], project) : null;
      if (!a || !b) {
        flow.hidden = true;
        return;
      }
      this.tip.copy(a).lerp(b, 0.5);
      this.directionPoint.copy(b);
    }
    const center = this.placeMarker(flow, this.tip, width, height);
    const moving = Math.abs(this.current ?? 0) >= MIN_DISPLAY_CURRENT;
    const symbol = moving ? '➜' : 'A';
    if (flow.textContent !== symbol) flow.textContent = symbol;
    if (center && moving) {
      const next = this.scene.projectToCanvas(this.directionPoint, width, height);
      const angle = Math.atan2(next.y - center.y, next.x - center.x) + ((this.current ?? 0) < 0 ? Math.PI : 0);
      flow.style.rotate = `${angle}rad`;
    } else flow.style.rotate = '';
  }

  private selectMode(mode: MeterMode) {
    if (this.mode === mode) {
      this.mode = null;
      this.finishPick();
      return;
    }
    this.mode = mode;
    if (mode === 'current' && !this.branch) this.arm('branch');
    else if (mode === 'voltage' && !this.points.positive) this.arm('positive');
    else if (mode === 'voltage' && !this.points.reference) this.arm('reference');
    else this.finishPick();
  }

  private arm(slot: PickSlot) {
    this.clearChoices();
    this.picking = slot;
    this.renderControls();
    this.refreshMarkers();
  }

  private finishPick() {
    this.clearChoices();
    this.picking = null;
    if (!this.mode) for (const marker of this.markers) marker.hidden = true;
    this.renderControls();
    this.refreshMarkers();
  }

  private refreshMarkers() {
    const canvas = this.scene.renderer.domElement;
    this.syncMarkers(canvas.clientWidth, canvas.clientHeight);
  }

  private clearChoices() {
    this.choices.hidden = true;
    this.choices.replaceChildren();
  }

  private selectBranch(branch: Branch) {
    this.branch = branch;
    this.current = undefined;
    this.finishPick();
  }

  private pickBranchAt(endpoint: WireEndpoint, project: SimProjectSnapshot) {
    const connections = getTerminalConnections(endpoint, project.components, project.wires);
    const branches: Branch[] = Array.from(connections.wires, ({ uid }) => ({ kind: 'wire', uid }));
    const connectedComponents = new Set(connections.pins.map(({ compUid }) => compUid));
    for (const part of project.components) {
      if (connectedComponents.has(part.uid) && getBranchPins(part.modelId)) {
        branches.push({ kind: 'component', uid: part.uid });
      }
    }
    this.clearChoices();
    if (branches.length === 1) this.selectBranch(branches[0]);
    else if (branches.length === 0) this.hint.textContent = '该位置没有可测支路，请另选一个孔位或导线。';
    else {
      this.hint.textContent = '这里连接了多条支路，请选择要测的一条。';
      this.choices.hidden = false;
      const labels = branches.map((branch) => this.branchLabel(branch, project));
      const counts = new Map<string, number>();
      for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
      for (const [index, branch] of branches.entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        const label = labels[index];
        button.textContent = counts.get(label) === 1 ? label : `${label} · ${branch.uid}`;
        button.addEventListener('click', () => this.selectBranch(branch));
        this.choices.append(button);
      }
    }
  }

  private renderControls() {
    this.card.hidden = !this.mode;
    this.panel.classList.toggle('is-measuring', this.mode !== null);
    for (const control of this.controls) control.setAttribute('aria-pressed', String(control.dataset.meter === this.mode));
    if (!this.mode) return;
    const project = this.getProject();
    this.rows.branch.hidden = this.mode !== 'current';
    this.rows.positive.hidden = this.rows.reference.hidden = this.mode !== 'voltage';
    this.rows.branch.lastElementChild!.textContent = this.branch ? this.branchLabel(this.branch, project) : '选择支路';
    for (const slot of ['positive', 'reference'] as const) {
      const point = this.points[slot];
      const endpoint = point && this.resolvePoint(point, project);
      const suffix = point?.type === 'wire-end' ? ` · 导线${point.end === 'from' ? '起端' : '末端'}` : '';
      this.rows[slot].lastElementChild!.textContent = endpoint ? this.endpointLabel(endpoint, project) + suffix : '选择测点';
    }
    for (const [slot, row] of Object.entries(this.rows)) row.classList.toggle('is-picking', slot === this.picking);
    this.swap.hidden = this.mode !== 'voltage';
    this.swap.disabled = !this.points.positive || !this.points.reference;
    this.hint.textContent = this.picking === 'branch' ? '在场景中点导线、插孔或引脚。'
      : this.picking === 'positive' ? '在场景中放置红表笔 V+。'
      : this.picking === 'reference' ? '在场景中放置黑表笔 COM。'
      : this.mode === 'voltage' ? '读数为 V+ 与 COM 的电位差。'
      : this.branch ? '正值沿上方所列方向流动。' : '点击「选择支路」开始。';
    this.update();
  }

  private resolvePoint(point: Point, project: SimProjectSnapshot): WireEndpoint | null {
    if (point.type === 'wire-end') return project.wires.find(({ uid }) => uid === point.uid)?.[point.end] ?? null;
    const part = project.components.find(({ uid }) => uid === (point.type === 'pin' ? point.compUid : point.boardUid));
    if (!part) return null;
    if (point.type === 'pin') return getCatalogItem(part.modelId).pins.some(({ id }) => id === point.pinId) ? point : null;
    return getCatalogItem(part.modelId).kind === 'breadboard' && getBoardHoleDef(part.modelId, point.holeId) ? point : null;
  }

  private endpointLabel(endpoint: WireEndpoint, project: SimProjectSnapshot): string {
    const boards = project.components.filter(({ modelId }) => getCatalogItem(modelId).kind === 'breadboard');
    const holeLabel = (boardUid: string, holeId: string) => boards.length > 1 ? `面包板 ${boardUid} · ${holeId}` : `面包板 ${holeId}`;
    if (endpoint.type === 'hole') {
      return holeLabel(endpoint.boardUid, endpoint.holeId);
    }
    const part = project.components.find(({ uid }) => uid === endpoint.compUid);
    if (!part) return endpoint.pinId;
    const spec = getCatalogItem(part.modelId);
    const pin = spec.pins.find(({ id }) => id === endpoint.pinId);
    if (!pin) return `${spec.shortName} · ${endpoint.pinId}`;
    const { x, z } = getPinWorldXZ(part.x, part.z, part.rotQuarter, pin.gx, pin.gz);
    const dock = findNearestBoardHole(boards, x, z, HOLE_SNAP_RADIUS, part.y ?? 0);
    return `${spec.shortName} · ${pin.name}${dock ? ` (${holeLabel(dock.boardUid, dock.hole.holeId)})` : ''}`;
  }

  private branchEnds(branch: Branch, project: SimProjectSnapshot): [WireEndpoint, WireEndpoint] | null {
    if (branch.kind === 'wire') {
      const wire = project.wires.find(({ uid }) => uid === branch.uid);
      return wire ? [wire.from, wire.to] : null;
    }
    const part = project.components.find(({ uid }) => uid === branch.uid);
    const pins = part && getBranchPins(part.modelId);
    if (!pins) return null;
    return [
      { type: 'pin', compUid: branch.uid, pinId: pins[0].id },
      { type: 'pin', compUid: branch.uid, pinId: pins[1].id }
    ];
  }

  private branchLabel(branch: Branch, project: SimProjectSnapshot): string {
    const ends = this.branchEnds(branch, project);
    if (!ends) return '选择支路';
    return `${this.endpointLabel(ends[0], project)} → ${this.endpointLabel(ends[1], project)}`;
  }

  private anchor(endpoint: WireEndpoint, project: SimProjectSnapshot): Vector3 | null {
    if (endpoint.type === 'pin') return this.scene.getComponentPinWorldPos(endpoint.compUid, endpoint.pinId);
    const board = project.components.find(({ uid }) => uid === endpoint.boardUid);
    const point = board && getHoleWorldPos(board, endpoint.holeId);
    return point ? new Vector3(point.x, point.y, point.z) : null;
  }

  private placeMarker(marker: HTMLElement, point: Vector3 | null, width: number, height: number) {
    const screen = point && this.scene.projectToCanvas(point, width, height);
    marker.hidden = !screen || !screen.visible || screen.x < 0 || screen.x > width || screen.y < 0 || screen.y > height;
    if (!marker.hidden && screen) {
      marker.style.left = `${screen.x}px`;
      marker.style.top = `${screen.y}px`;
      return screen;
    }
    return null;
  }
}
