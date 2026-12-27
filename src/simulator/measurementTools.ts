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
type VoltageProbe = { point: Point; endpoint: WireEndpoint; anchor: Vector3 | null };
type Branch = { kind: 'wire' | 'component'; uid: string };
type Hit = ReturnType<SimulatorScene3D['raycastWorkbench']>;

const meterNames: Record<MeterMode, string> = { current: '电流', voltage: '电压' };

const twoTerminalBranches = new Set([
  'battery', 'resistor', 'led', 'diode', 'capacitor', 'motor', 'switch', 'button', 'ldr', 'buzzer', 'piezo'
]);

function getBranchPins(modelId: string) {
  const { kind, pins } = getCatalogItem(modelId);
  if (!twoTerminalBranches.has(kind) || (pins.length !== 2 && kind !== 'button')) return null;
  return kind === 'battery' ? [pins[1], pins[0]] : [pins[0], pins[1]];
}

function formatVoltage(volts: number): string {
  const magnitude = Math.abs(volts);
  if (magnitude < 0.00005) return '0.00 V';
  if (magnitude < 0.01) return `${(volts * 1000).toFixed(1)} mV`;
  return `${volts.toFixed(2)} V`;
}

export class MeasurementTools {
  private mode: MeterMode | null = null;
  private picking: PickSlot | null = null;
  private pickRevision = 0;
  private points: Record<'positive' | 'reference', VoltageProbe | null> = { positive: null, reference: null };
  private branch: Branch | null = null;
  private current: number | undefined;
  private voltage: number | null | undefined;
  private readonly controls: Record<MeterMode, HTMLButtonElement>;
  private readonly readouts: Record<MeterMode, { value: HTMLElement; status: HTMLElement }>;
  private readonly rows: Record<PickSlot, HTMLButtonElement>;
  private readonly heading: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly choices: HTMLElement;
  private readonly swap: HTMLButtonElement;
  private readonly clear: HTMLButtonElement;
  private readonly card: HTMLElement;
  private readonly tip = new Vector3();
  private readonly directionPoint = new Vector3();
  private flowReady = false;

  constructor(
    private readonly panel: HTMLElement,
    private readonly markers: HTMLCollectionOf<HTMLElement>,
    private readonly scene: SimulatorScene3D,
    private readonly solver: CircuitMNASolver,
    private readonly getProject: () => SimProjectSnapshot,
    private readonly getFrame: () => SimFrameResult,
    private readonly canPick: () => boolean
  ) {
    panel.innerHTML = `
      <div class="measure-dock">
        <button type="button" data-meter="current" aria-expanded="false" aria-controls="measure-settings" aria-keyshortcuts="A" title="测电流 (A)">
          <span class="measure-caption"><b>电流</b><span class="measure-status"></span></span>
          <span class="measure-value">—</span>
        </button>
        <button type="button" data-meter="voltage" aria-expanded="false" aria-controls="measure-settings" aria-keyshortcuts="V" title="测电压 (V)">
          <span class="measure-caption"><b>电压</b><span class="measure-status"></span></span>
          <span class="measure-value">—</span>
        </button>
      </div>
      <div class="measure-card" id="measure-settings" hidden>
        <header class="measure-header">
          <strong></strong>
          <button type="button" data-close aria-label="收起测量设置" title="收起 (Esc)">×</button>
        </header>
        <button class="measure-row" type="button" data-pick="branch" aria-pressed="false"><b>A</b><span></span></button>
        <button class="measure-row" type="button" data-pick="positive" aria-pressed="false"><b>V+</b><span></span></button>
        <button class="measure-row" type="button" data-pick="reference" aria-pressed="false"><b>COM</b><span></span></button>
        <p class="measure-hint" role="status"></p>
        <div class="measure-choices" role="group" aria-label="可测支路" hidden></div>
        <footer class="measure-actions">
          <button type="button" data-swap>⇄ 交换表笔</button>
          <button type="button" data-clear>清空测点</button>
        </footer>
      </div>`;
    this.controls = {
      current: panel.querySelector('[data-meter="current"]')!,
      voltage: panel.querySelector('[data-meter="voltage"]')!
    };
    const getReadout = (button: HTMLButtonElement) => ({
      value: button.querySelector<HTMLElement>('.measure-value')!,
      status: button.querySelector<HTMLElement>('.measure-status')!
    });
    this.readouts = { current: getReadout(this.controls.current), voltage: getReadout(this.controls.voltage) };
    this.rows = {
      branch: panel.querySelector('[data-pick="branch"]')!,
      positive: panel.querySelector('[data-pick="positive"]')!,
      reference: panel.querySelector('[data-pick="reference"]')!
    };
    this.card = panel.querySelector('.measure-card')!;
    this.heading = panel.querySelector('.measure-header strong')!;
    this.hint = panel.querySelector('.measure-hint')!;
    this.choices = panel.querySelector('.measure-choices')!;
    this.swap = panel.querySelector('[data-swap]')!;
    this.clear = panel.querySelector('[data-clear]')!;
    this.controls.current.addEventListener('click', () => this.toggle('current'));
    this.controls.voltage.addEventListener('click', () => this.toggle('voltage'));
    for (const [slot, button] of Object.entries(this.rows)) {
      button.addEventListener('click', () => this.arm(slot as PickSlot));
    }
    this.swap.addEventListener('click', () => {
      [this.points.positive, this.points.reference] = [this.points.reference, this.points.positive];
      if (typeof this.voltage === 'number') this.voltage = -this.voltage;
      this.close(true);
    });
    this.clear.addEventListener('click', () => {
      if (this.mode === 'current') {
        this.branch = null;
        this.current = undefined;
      } else {
        this.points = { positive: null, reference: null };
        this.voltage = undefined;
      }
      this.close(true);
    });
    panel.querySelector('[data-close]')!.addEventListener('click', () => this.close(true));
    this.update();
  }

  get isPicking(): boolean { return this.picking !== null; }
  get pickSession(): number | null { return this.isPicking ? this.pickRevision : null; }
  get wireUid(): string | null {
    return this.canPick() && this.branch?.kind === 'wire' ? this.branch.uid : null;
  }

  close(restoreFocus = false): boolean {
    if (!this.mode) return false;
    const button = this.controls[this.mode];
    if (restoreFocus && this.card.contains(document.activeElement)) button.focus({ preventScroll: true });
    this.mode = null;
    this.renderSelection(null);
    return true;
  }

  closeSettingsOnOutsideClick(target: EventTarget | null) {
    if (this.mode && !this.isPicking && target instanceof Node && !this.panel.contains(target)) this.close();
  }

  invalidate() {
    const project = this.getProject();
    for (const slot of ['positive', 'reference'] as const) {
      const probe = this.points[slot];
      if (probe) this.points[slot] = this.bindProbe(probe.point, project);
    }
    if (this.branch && !this.branchEnds(this.branch, project)) this.branch = null;
    // Keep the last readings through continuous editing while their targets still exist.
    const refreshNow = this.canPick();
    if (refreshNow || !this.branch) this.current = undefined;
    if (refreshNow || !this.points.positive || !this.points.reference) this.voltage = undefined;
    this.updateFlowAnchor(project);
    if (!this.close()) this.renderSelection(null);
  }

  reset() {
    this.points = { positive: null, reference: null };
    this.branch = null;
    this.current = this.voltage = undefined;
    if (!this.close()) this.renderSelection(null);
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
    const validPinHit = pinHit && pinHit.distance <= front + 0.08 ? pinHit : undefined;
    const endpoint: WireEndpoint | null = validPinHit
      ? { type: 'pin', compUid: validPinHit.object.userData.compUid, pinId: validPinHit.object.userData.pinId }
      : hit.holeHit && (xray || boardDist <= bodyDist + 0.02)
        ? { type: 'hole', boardUid: hit.holeHit.boardUid, holeId: hit.holeHit.holeId }
        : null;
    // Prefer whichever of wire vs pin is actually closer to the camera so a background wire never steals a closer pin click!
    const wireWins = Boolean(wire && wireHit && (!validPinHit || wireHit.distance <= validPinHit.distance + 0.02));

    if (this.picking === 'branch') {
      if (wireWins && wire) this.selectBranch({ kind: 'wire', uid: wire.uid });
      else if (endpoint) this.pickBranchAt(endpoint, project);
      else {
        this.clearChoices();
        this.hint.textContent = '此处没有测点。请点导线、插孔或引脚。';
      }
    } else {
      let point: Point | null = endpoint;
      if (wireWins && wire && wireHit) {
        const from = this.scene.resolveEndpointWorldPos(wire.from, project.components);
        const to = this.scene.resolveEndpointWorldPos(wire.to, project.components);
        const end = from && to && wireHit.point.distanceToSquared(to) < wireHit.point.distanceToSquared(from) ? 'to' : 'from';
        point = { type: 'wire-end', uid: wire.uid, end };
      }
      const probe = point && this.bindProbe(point, project);
      if (probe) {
        const slot = this.picking;
        this.points[slot] = probe;
        this.voltage = undefined;
        if (slot === 'positive' && !this.points.reference) this.arm('reference');
        else this.close(true);
      } else this.hint.textContent = '此处没有测点。请点导线、插孔或引脚。';
    }
    return true;
  }

  private captureCurrent(frame: SimFrameResult) {
    if (!this.branch) return;
    const telemetry = this.branch.kind === 'wire' ? frame.wires : frame.components;
    this.current = telemetry[this.branch.uid]?.current;
  }

  private captureVoltage() {
    const { positive, reference } = this.points;
    if (positive && reference) this.voltage = this.solver.measureVoltage(positive.endpoint, reference.endpoint);
  }

  freeze() {
    if (!this.canPick()) return;
    this.captureCurrent(this.getFrame());
    this.captureVoltage();
  }

  update() {
    const frame = this.getFrame();
    const hasVoltagePoints = this.points.positive !== null && this.points.reference !== null;
    const available = this.canPick();
    const disabled = !available;
    if (this.controls.current.disabled !== disabled) {
      this.controls.current.disabled = this.controls.voltage.disabled = disabled;
    }
    if (frame.running && available) {
      this.captureCurrent(frame);
      this.captureVoltage();
    }
    const state = frame.running ? available ? '实时' : '保持' : '暂停';
    const waiting = available ? '待运行' : '编辑中';
    const branchPrompt = available ? '选支路' : '编辑中';
    const voltagePrompt = available ? this.points.positive ? '选 COM' : '选测点' : '编辑中';
    this.renderReadout('current', this.current === undefined ? '—' : formatCurrent(this.current),
      this.branch ? this.current === undefined ? waiting : state : branchPrompt);
    this.renderReadout('voltage', typeof this.voltage === 'number' ? formatVoltage(this.voltage) : '—',
      !hasVoltagePoints ? voltagePrompt : this.voltage === null ? '无参考' : this.voltage === undefined ? waiting : state);
  }

  private renderReadout(mode: MeterMode, value: string, status: string) {
    const readout = this.readouts[mode];
    if (readout.value.textContent !== value) {
      readout.value.textContent = value;
      readout.value.title = value;
    }
    if (readout.status.textContent !== status) {
      readout.status.textContent = status;
      this.controls[mode].classList.toggle('is-live', status === '实时');
    }
  }

  syncMarkers(width: number, height: number) {
    if (!this.branch && !this.points.positive && !this.points.reference) return;
    const [positive, reference, flow] = this.markers;
    if (!this.canPick()) {
      for (const marker of this.markers) if (!marker.hidden) marker.hidden = true;
      return;
    }
    if (this.points.positive || this.points.reference) {
      const p = this.placeMarker(positive, this.points.positive?.anchor ?? null, width, height);
      const r = this.placeMarker(reference, this.points.reference?.anchor ?? null, width, height);
      const offset = p && r && Math.abs(p.x - r.x) < 37 && Math.abs(p.y - r.y) < 24
        ? (p.x <= r.x ? -20 : 20)
        : 0;
      this.setMarkerOffset(positive, offset);
      this.setMarkerOffset(reference, -offset);
    }
    if (!this.branch || !this.flowReady) return;
    const center = this.placeMarker(flow, this.tip, width, height);
    const moving = Math.abs(this.current ?? 0) >= MIN_DISPLAY_CURRENT;
    const symbol = moving ? '➜' : 'A';
    const glyph = flow.firstElementChild as HTMLElement;
    if (glyph.textContent !== symbol) glyph.textContent = symbol;
    if (center && moving) {
      const next = this.scene.projectToCanvas(this.directionPoint, width, height);
      if (next.visible) {
        const angle = Math.atan2(next.y - center.y, next.x - center.x) + ((this.current ?? 0) < 0 ? Math.PI : 0);
        const rotation = `${angle.toFixed(3)}rad`;
        if (glyph.style.rotate !== rotation) glyph.style.rotate = rotation;
      }
    } else if (glyph.style.rotate) glyph.style.rotate = '';
  }

  toggle(mode: MeterMode, focusControl = false) {
    if (!this.canPick()) return;
    if (focusControl) this.controls[mode].focus({ preventScroll: true });
    if (this.mode === mode) {
      this.close();
      return;
    }
    this.mode = mode;
    if (mode === 'current') this.arm('branch');
    else if (!this.points.positive) this.arm('positive');
    else if (!this.points.reference) this.arm('reference');
    else this.renderSelection(null);
  }

  private arm(slot: PickSlot) {
    if (this.canPick()) this.renderSelection(slot);
  }

  private renderSelection(slot: PickSlot | null) {
    this.clearChoices();
    this.picking = slot;
    this.pickRevision++;
    this.renderControls();
    this.refreshMarkers();
  }

  private refreshMarkers() {
    const [positive, reference, flow] = this.markers;
    if (!this.points.positive) positive.hidden = true;
    if (!this.points.reference) reference.hidden = true;
    if (!this.branch || !this.flowReady) flow.hidden = true;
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
    this.updateFlowAnchor(this.getProject());
    this.close(true);
  }

  private updateFlowAnchor(project: SimProjectSnapshot) {
    this.flowReady = false;
    if (!this.branch) return;
    const path = this.branch.kind === 'wire' ? this.scene.getMeasurementWireCurve(this.branch.uid) : undefined;
    if (path) {
      path.getPointAt(0.5, this.tip);
      path.getPointAt(0.53, this.directionPoint);
    } else {
      const ends = this.branchEnds(this.branch, project);
      if (!ends) return;
      const from = this.anchor(ends[0], project);
      const to = this.anchor(ends[1], project);
      if (!from || !to) return;
      this.tip.copy(from).lerp(to, 0.5);
      this.directionPoint.copy(to);
    }
    this.flowReady = true;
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
    this.controls.current.setAttribute('aria-expanded', String(this.mode === 'current'));
    this.controls.voltage.setAttribute('aria-expanded', String(this.mode === 'voltage'));
    this.card.dataset.kind = this.mode ?? '';
    this.update();
    if (!this.mode) return;
    this.heading.textContent = `${meterNames[this.mode]}表`;
    const project = this.getProject();
    this.rows.branch.hidden = this.mode !== 'current';
    this.rows.positive.hidden = this.rows.reference.hidden = this.mode !== 'voltage';
    if (this.mode === 'current') {
      this.rows.branch.lastElementChild!.textContent = this.branch ? this.branchLabel(this.branch, project) : '选择支路';
    } else {
      for (const slot of ['positive', 'reference'] as const) {
        const probe = this.points[slot];
        const point = probe?.point;
        const suffix = point?.type === 'wire-end' ? ` · 导线${point.end === 'from' ? '起端' : '末端'}` : '';
        this.rows[slot].lastElementChild!.textContent = probe ? this.endpointLabel(probe.endpoint, project) + suffix : '选择测点';
      }
    }
    for (const [slot, row] of Object.entries(this.rows)) row.setAttribute('aria-pressed', String(slot === this.picking));
    this.swap.hidden = this.mode !== 'voltage';
    this.swap.disabled = !this.points.positive || !this.points.reference;
    this.clear.disabled = this.mode === 'current' ? !this.branch : !this.points.positive && !this.points.reference;
    this.hint.textContent = this.picking === 'branch' ? '点导线、插孔或引脚选支路。'
      : this.picking === 'positive' ? '点导线、插孔或引脚放置红表笔。'
      : this.picking === 'reference' ? '点导线、插孔或引脚放置黑表笔。'
      : this.voltage === null ? '两个测点没有共同参考。' : '点任一表笔更换测点。';
  }

  private bindProbe(point: Point, project: SimProjectSnapshot): VoltageProbe | null {
    const endpoint = this.resolvePoint(point, project);
    return endpoint && { point, endpoint, anchor: this.anchor(endpoint, project) };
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
    const visible = !!screen && screen.visible && screen.x >= 0 && screen.x <= width && screen.y >= 0 && screen.y <= height;
    if (marker.hidden === visible) marker.hidden = !visible;
    if (!visible || !screen) return null;
    const position = `${Math.round(screen.x)}px ${Math.round(screen.y)}px`;
    if (marker.style.translate !== position) marker.style.translate = position;
    return screen;
  }

  private setMarkerOffset(marker: HTMLElement, offset: number) {
    const value = `${offset}px`;
    if (marker.style.getPropertyValue('--measure-offset') !== value) marker.style.setProperty('--measure-offset', value);
  }
}
