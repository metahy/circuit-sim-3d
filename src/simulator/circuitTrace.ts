import { findNearestBoardHole, getBoardHoleDef, HOLE_SNAP_RADIUS } from './breadboard';
import { getCatalogItem, getPinWorldXZ } from './catalog';
import { SimComponentInstance, SimWireInstance, WireEndpoint } from './types';

export interface TraceBusHighlight {
  boardUid: string;
  busId: string;
  /** Active holes participating in the conductive path on this copper strip */
  holeIds: string[];
  /** Highlight color matching the pin or net */
  color: number;
  pinId?: string;
}

export interface TraceConnectionItem {
  pinId: string;
  pinName: string;
  pinColorHex: string;
  holeId: string | null;
  via: 'direct-wire' | 'breadboard-wire' | 'breadboard-strip' | 'internal' | 'unconnected';
  wireUid?: string;
  targetCompUid?: string;
  targetCompName: string;
  targetPinName?: string;
  targetHoleId?: string;
}

export interface WireNetPinSummary {
  compUid: string;
  compName: string;
  pinId: string;
  pinName: string;
  holeId: string | null;
}

export interface InspectTraceResult {
  mode: 'component' | 'wire-single' | 'wire-net';
  /** 100% solid focus components (e.g. the clicked component itself) */
  primaryCompUids: Set<string>;
  /** ~65% gently dimmed 1-hop / net-connected neighbor components */
  neighborCompUids: Set<string>;
  /** 100% solid highlighted wires */
  highlightedWireUids: Set<string>;
  /** Glowing copper strips rendered on breadboard surfaces */
  busHighlights: TraceBusHighlight[];
  /** Per-pin outgoing connections for the right-side Inspector */
  compConnections: TraceConnectionItem[];
  /** Per-pin color hex strings (so 3D copper strip color matches Inspector dot) */
  pinColorMap: Record<string, string>;
  /** Full electrical net stats when inspecting a wire */
  wireNetStats?: {
    wireCount: number;
    pinCount: number;
    busCount: number;
    connectedPins: WireNetPinSummary[];
  };
}

interface PinPlacement {
  compUid: string;
  compName: string;
  pinId: string;
  pinName: string;
  boardUid: string | null;
  holeId: string | null;
  busId: string | null;
}

const NEUTRAL_PIN_COLORS = [0xf59e0b, 0x22d3ee, 0x4ade80, 0xc084fc, 0xfb7185, 0x60a5fa];
const WIRE_SINGLE_BUS_COLOR = 0x38bdf8;
const WIRE_NET_BUS_COLOR = 0x22d3ee;

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function getPinColor(polarity: '+' | '-' | undefined, neutralIdx: number): number {
  if (polarity === '+') return 0xf97316;
  if (polarity === '-') return 0x38bdf8;
  return NEUTRAL_PIN_COLORS[neutralIdx % NEUTRAL_PIN_COLORS.length];
}

function busKey(boardUid: string, busId: string): string {
  return `${boardUid}:${busId}`;
}

function pinKey(compUid: string, pinId: string): string {
  return `${compUid}:${pinId}`;
}

function buildTopologyIndex(components: SimComponentInstance[], wires: SimWireInstance[]) {
  const boards = components.filter((c) => getCatalogItem(c.modelId).kind === 'breadboard');
  const boardModelMap = new Map<string, string>(boards.map((b) => [b.uid, b.modelId]));
  const compMap = new Map<string, SimComponentInstance>(components.map((c) => [c.uid, c]));
  const wireMap = new Map<string, SimWireInstance>(wires.map((w) => [w.uid, w]));

  const pinPlacements = new Map<string, PinPlacement>();
  const busPins = new Map<string, PinPlacement[]>();
  const busWires = new Map<string, { wire: SimWireInstance; end: 'from' | 'to'; holeId: string }[]>();
  const pinWires = new Map<string, { wire: SimWireInstance; end: 'from' | 'to' }[]>();
  const pinLinks = new Map<string, string[]>();

  for (const comp of components) {
    const spec = getCatalogItem(comp.modelId);
    if (spec.kind === 'breadboard' || spec.pins.length === 0) continue;
    const cy = comp.y ?? 0;
    for (const p of spec.pins) {
      const key = pinKey(comp.uid, p.id);
      if (p.connectedTo) {
        const otherKey = pinKey(comp.uid, p.connectedTo);
        pinLinks.set(key, [...(pinLinks.get(key) ?? []), p.connectedTo]);
        pinLinks.set(otherKey, [...(pinLinks.get(otherKey) ?? []), p.id]);
      }
      const wp = getPinWorldXZ(comp.x, comp.z, comp.rotQuarter, p.gx, p.gz);
      const hit = findNearestBoardHole(boards, wp.x, wp.z, HOLE_SNAP_RADIUS, cy);
      const pl: PinPlacement = {
        compUid: comp.uid,
        compName: spec.shortName,
        pinId: p.id,
        pinName: p.name.split(' ')[0],
        boardUid: hit ? hit.boardUid : null,
        holeId: hit ? hit.hole.holeId : null,
        busId: hit ? hit.hole.busId : null
      };
      pinPlacements.set(key, pl);
      if (pl.boardUid && pl.busId) {
        const bk = busKey(pl.boardUid, pl.busId);
        const list = busPins.get(bk) ?? [];
        list.push(pl);
        busPins.set(bk, list);
      }
    }
  }

  for (const wire of wires) {
    for (const end of ['from', 'to'] as const) {
      const ep = wire[end];
      if (ep.type === 'hole') {
        const bModel = boardModelMap.get(ep.boardUid);
        if (!bModel) continue;
        const holeDef = getBoardHoleDef(bModel, ep.holeId);
        if (!holeDef) continue;
        const bk = busKey(ep.boardUid, holeDef.busId);
        const list = busWires.get(bk) ?? [];
        list.push({ wire, end, holeId: ep.holeId });
        busWires.set(bk, list);
      } else {
        if (!compMap.has(ep.compUid)) continue;
        const pk = pinKey(ep.compUid, ep.pinId);
        const list = pinWires.get(pk) ?? [];
        list.push({ wire, end });
        pinWires.set(pk, list);
      }
    }
  }

  return { compMap, boardModelMap, wireMap, pinPlacements, busPins, busWires, pinWires, pinLinks };
}

/** Find the terminals tied by copper strips or permanent pin links, stopping at wire and device branches. */
export function getTerminalConnections(endpoint: WireEndpoint, components: SimComponentInstance[], wires: SimWireInstance[]) {
  const index = buildTopologyIndex(components, wires);
  const pins: PinPlacement[] = [];
  const adjacentWires = new Map<string, SimWireInstance>();
  const visitedPins = new Set<string>();
  const visitedBuses = new Set<string>();

  const visitPin = (key: string) => {
    if (visitedPins.has(key)) return;
    visitedPins.add(key);
    const pin = index.pinPlacements.get(key);
    if (pin) pins.push(pin);
    for (const { wire } of index.pinWires.get(key) ?? []) adjacentWires.set(wire.uid, wire);
  };
  const visitBus = (key: string) => {
    if (visitedBuses.has(key)) return;
    visitedBuses.add(key);
    for (const pin of index.busPins.get(key) ?? []) visitPin(pinKey(pin.compUid, pin.pinId));
    for (const { wire } of index.busWires.get(key) ?? []) adjacentWires.set(wire.uid, wire);
  };

  if (endpoint.type === 'pin') visitPin(pinKey(endpoint.compUid, endpoint.pinId));
  else {
    const model = index.boardModelMap.get(endpoint.boardUid);
    const hole = model && getBoardHoleDef(model, endpoint.holeId);
    if (hole) visitBus(busKey(endpoint.boardUid, hole.busId));
  }
  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i];
    if (pin.boardUid && pin.busId) visitBus(busKey(pin.boardUid, pin.busId));
    const links = index.pinLinks.get(pinKey(pin.compUid, pin.pinId));
    for (const otherPinId of links ?? []) visitPin(pinKey(pin.compUid, otherPinId));
  }
  return { pins, wires: adjacentWires.values() };
}

function addBusHighlightHoles(
  map: Map<string, TraceBusHighlight>,
  boardUid: string,
  busId: string,
  holeIds: string[],
  color: number,
  pinId?: string
) {
  const key = `${boardUid}:${busId}:${pinId ?? ''}`;
  let entry = map.get(key);
  if (!entry) {
    entry = { boardUid, busId, holeIds: [], color, pinId };
    map.set(key, entry);
  }
  for (const h of holeIds) {
    if (!entry.holeIds.includes(h)) entry.holeIds.push(h);
  }
}

/**
 * Observation-mode electrical 1-hop trace for a clicked component:
 * - Primary (100% solid): the component itself
 * - Highlighted (100% solid): for each pin, the ENTIRE conductive path (breadboard strips, power rails &
 *   bridging jumper wires) reaching directly connected neighbor pins WITHOUT crossing through any component
 * - Neighbors (~66% gently dimmed): every adjacent component directly reached on those conductive paths
 * - Rest (~20% dimmed): all components & wires beyond those neighbors
 */
export function computeComponentInspectTrace(
  compUid: string,
  components: SimComponentInstance[],
  wires: SimWireInstance[]
): InspectTraceResult | null {
  const comp = components.find((c) => c.uid === compUid);
  if (!comp) return null;
  const spec = getCatalogItem(comp.modelId);
  if (spec.kind === 'breadboard' || spec.pins.length === 0) return null;

  const idx = buildTopologyIndex(components, wires);
  const primaryCompUids = new Set<string>([comp.uid]);
  const neighborCompUids = new Set<string>();
  const highlightedWireUids = new Set<string>();
  const busHighlightMap = new Map<string, TraceBusHighlight>();
  const compConnections: TraceConnectionItem[] = [];
  const pinColorMap: Record<string, string> = {};

  let neutralCursor = 0;

  for (const p of spec.pins) {
    const color = getPinColor(p.polarity, p.polarity ? neutralCursor : neutralCursor++);
    const colorHex = hexToCss(color);
    pinColorMap[p.id] = colorHex;

    const startPl = idx.pinPlacements.get(pinKey(comp.uid, p.id));
    const pinShortName = startPl?.pinName ?? p.name.split(' ')[0];
    const startHoleId = startPl?.holeId ?? null;

    // BFS strictly across pure conductors (wires + breadboard strips/rails), never crossing through components
    const visitedWires = new Set<string>();
    const visitedBuses = new Set<string>();
    const visitedPins = new Set<string>([pinKey(comp.uid, p.id)]);
    const pinBusHoles = new Map<string, { boardUid: string; busId: string; holes: Set<string> }>();
    const wireQueue: { wire: SimWireInstance; usedBoard: boolean; firstWireUid: string }[] = [];
    const foundTargets: {
      compUid: string;
      compName: string;
      pinId: string;
      pinName: string;
      holeId: string | null;
      via: Exclude<TraceConnectionItem['via'], 'unconnected'>;
      wireUid?: string;
    }[] = [];
    const seenTargetKeys = new Set<string>();

    const recordBusHole = (boardUid: string, busId: string, holeId: string) => {
      const bk = busKey(boardUid, busId);
      let rec = pinBusHoles.get(bk);
      if (!rec) {
        rec = { boardUid, busId, holes: new Set<string>() };
        pinBusHoles.set(bk, rec);
      }
      rec.holes.add(holeId);
    };

    const enqueueWire = (w: SimWireInstance, usedBoard: boolean, parentFirstWireUid?: string) => {
      if (visitedWires.has(w.uid)) return;
      visitedWires.add(w.uid);
      highlightedWireUids.add(w.uid);
      wireQueue.push({ wire: w, usedBoard, firstWireUid: parentFirstWireUid ?? w.uid });
    };

    const visitOtherPin = (
      targetCompUid: string,
      targetPinId: string,
      viaWire: SimWireInstance | undefined,
      pathUsedBoard: boolean,
      pathFirstWireUid?: string
    ) => {
      if (!idx.compMap.has(targetCompUid)) return;
      const pk = pinKey(targetCompUid, targetPinId);
      const isSelfPin = targetCompUid === comp.uid && targetPinId === p.id;
      if (isSelfPin) return;

      const tpl = idx.pinPlacements.get(pk);
      const targetComp = idx.compMap.get(targetCompUid);
      const targetSpec = targetComp ? getCatalogItem(targetComp.modelId) : null;
      if (targetCompUid !== comp.uid) {
        neighborCompUids.add(targetCompUid);
      }
      if (!seenTargetKeys.has(pk)) {
        seenTargetKeys.add(pk);
        const via: Exclude<TraceConnectionItem['via'], 'unconnected'> = viaWire
          ? pathUsedBoard || Boolean(tpl?.boardUid)
            ? 'breadboard-wire'
            : 'direct-wire'
          : pathUsedBoard ? 'breadboard-strip' : 'internal';
        foundTargets.push({
          compUid: targetCompUid,
          compName: tpl?.compName ?? targetSpec?.shortName ?? targetCompUid,
          pinId: targetPinId,
          pinName: tpl?.pinName ?? targetPinId,
          holeId: tpl?.holeId ?? null,
          via,
          wireUid: viaWire ? (viaWire.uid ?? pathFirstWireUid) : undefined
        });
      }

      // Also traverse any further wires or shared copper strip attached to THIS same electrical node!
      if (!visitedPins.has(pk)) {
        visitedPins.add(pk);
        if (tpl?.boardUid && tpl.busId) {
          visitBus(tpl.boardUid, tpl.busId, tpl.holeId ?? undefined, viaWire, pathFirstWireUid);
        }
        for (const pw of idx.pinWires.get(pk) ?? []) {
          enqueueWire(pw.wire, pathUsedBoard || Boolean(tpl?.boardUid), pathFirstWireUid);
        }
        for (const linkedId of idx.pinLinks.get(pk) ?? []) {
          visitOtherPin(targetCompUid, linkedId, viaWire, pathUsedBoard, pathFirstWireUid);
        }
      }
    };

    const visitBus = (
      boardUid: string,
      busId: string,
      triggerHoleId?: string,
      viaWire?: SimWireInstance,
      pathFirstWireUid?: string
    ) => {
      if (!idx.boardModelMap.has(boardUid)) return;
      if (triggerHoleId) recordBusHole(boardUid, busId, triggerHoleId);
      const bk = busKey(boardUid, busId);
      if (visitedBuses.has(bk)) return;
      visitedBuses.add(bk);

      for (const pl of idx.busPins.get(bk) ?? []) {
        if (pl.holeId) recordBusHole(boardUid, busId, pl.holeId);
        visitOtherPin(pl.compUid, pl.pinId, viaWire, true, pathFirstWireUid);
      }
      for (const bw of idx.busWires.get(bk) ?? []) {
        recordBusHole(boardUid, busId, bw.holeId);
        enqueueWire(bw.wire, true, pathFirstWireUid);
      }
    };

    // Seed BFS from this pin's direct solder wires and/or breadboard copper strip
    for (const dw of idx.pinWires.get(pinKey(comp.uid, p.id)) ?? []) {
      enqueueWire(dw.wire, false, dw.wire.uid);
    }
    for (const linkedId of idx.pinLinks.get(pinKey(comp.uid, p.id)) ?? []) {
      visitOtherPin(comp.uid, linkedId, undefined, false);
    }
    if (startPl?.boardUid && startPl.busId) {
      visitBus(startPl.boardUid, startPl.busId, startPl.holeId ?? undefined, undefined, undefined);
    }

    let qHead = 0;
    while (qHead < wireQueue.length) {
      const entry = wireQueue[qHead++];
      const w = entry.wire;
      for (const ep of [w.from, w.to]) {
        if (ep.type === 'pin') {
          visitOtherPin(ep.compUid, ep.pinId, w, entry.usedBoard, entry.firstWireUid);
        } else {
          const bModel = idx.boardModelMap.get(ep.boardUid);
          const holeDef = bModel ? getBoardHoleDef(bModel, ep.holeId) : undefined;
          if (holeDef) visitBus(ep.boardUid, holeDef.busId, ep.holeId, w, entry.firstWireUid);
        }
      }
    }

    // Light up copper strips that actually bridge >= 2 active holes (or any destination strip reached by a wire)
    const startBk = startPl?.boardUid && startPl.busId ? busKey(startPl.boardUid, startPl.busId) : null;
    pinBusHoles.forEach((rec, bk) => {
      const isStartStripOnlySelf = bk === startBk && rec.holes.size <= 1;
      if (!isStartStripOnlySelf && rec.holes.size > 0) {
        addBusHighlightHoles(busHighlightMap, rec.boardUid, rec.busId, Array.from(rec.holes), color, p.id);
      }
    });

    if (foundTargets.length > 0) {
      for (const t of foundTargets) {
        compConnections.push({
          pinId: p.id,
          pinName: pinShortName,
          pinColorHex: colorHex,
          holeId: startHoleId,
          via: t.via,
          wireUid: t.wireUid,
          targetCompUid: t.compUid,
          targetCompName: t.compName,
          targetPinName: t.pinName,
          targetHoleId: t.holeId ?? undefined
        });
      }
    } else if (visitedWires.size > 0) {
      // Pin connects to jumper wire(s) whose far end is currently open / not touching any other component pin
      const firstEntry = wireQueue[0];
      compConnections.push({
        pinId: p.id,
        pinName: pinShortName,
        pinColorHex: colorHex,
        holeId: startHoleId,
        via: firstEntry?.usedBoard || visitedBuses.size > 0 ? 'breadboard-wire' : 'direct-wire',
        wireUid: firstEntry?.firstWireUid,
        targetCompName: `悬空导线（共 ${visitedWires.size} 根，未接其他元件）`
      });
    } else {
      compConnections.push({
        pinId: p.id,
        pinName: pinShortName,
        pinColorHex: colorHex,
        holeId: startHoleId,
        via: 'unconnected',
        targetCompName: '未连接（悬空）'
      });
    }
  }

  return {
    mode: 'component',
    primaryCompUids,
    neighborCompUids,
    highlightedWireUids,
    busHighlights: Array.from(busHighlightMap.values()),
    compConnections,
    pinColorMap
  };
}

/**
 * Observation-mode trace for a clicked wire:
 * - `'single'`: highlights this single wire (100%), its two end copper strips (100%), and directly attached parts (~65%)
 * - `'net'`: highlights the ENTIRE equipotential electrical net (all bridged wires & copper strips 100%, all touched parts ~65%)
 */
export function computeWireInspectTrace(
  wireUid: string,
  traceMode: 'single' | 'net',
  components: SimComponentInstance[],
  wires: SimWireInstance[]
): InspectTraceResult | null {
  const startWire = wires.find((w) => w.uid === wireUid);
  if (!startWire) return null;

  const idx = buildTopologyIndex(components, wires);

  // Always compute full electrical net stats via BFS so the Inspector can show exact net size & pin list
  const netWireUids = new Set<string>([startWire.uid]);
  const netCompUids = new Set<string>();
  const netPinMap = new Map<string, WireNetPinSummary>();
  const netBusHoles = new Map<string, { boardUid: string; busId: string; holes: Set<string> }>();

  const visitedBuses = new Set<string>();
  const visitedPins = new Set<string>();
  const wireQueue: SimWireInstance[] = [startWire];

  const recordNetBusHole = (boardUid: string, busId: string, holeId: string) => {
    const bk = busKey(boardUid, busId);
    let rec = netBusHoles.get(bk);
    if (!rec) {
      rec = { boardUid, busId, holes: new Set<string>() };
      netBusHoles.set(bk, rec);
    }
    rec.holes.add(holeId);
  };

  const enqueueBus = (boardUid: string, busId: string, triggerHoleId?: string) => {
    if (triggerHoleId) recordNetBusHole(boardUid, busId, triggerHoleId);
    const bk = busKey(boardUid, busId);
    if (visitedBuses.has(bk)) return;
    visitedBuses.add(bk);

    for (const pl of idx.busPins.get(bk) ?? []) {
      netCompUids.add(pl.compUid);
      const pk = pinKey(pl.compUid, pl.pinId);
      if (!netPinMap.has(pk)) {
        netPinMap.set(pk, {
          compUid: pl.compUid,
          compName: pl.compName,
          pinId: pl.pinId,
          pinName: pl.pinName,
          holeId: pl.holeId
        });
      }
      if (pl.holeId) recordNetBusHole(boardUid, busId, pl.holeId);
      enqueuePin(pl.compUid, pl.pinId);
    }

    for (const bw of idx.busWires.get(bk) ?? []) {
      recordNetBusHole(boardUid, busId, bw.holeId);
      if (!netWireUids.has(bw.wire.uid)) {
        netWireUids.add(bw.wire.uid);
        wireQueue.push(bw.wire);
      }
    }
  };

  const enqueuePin = (compUid: string, pinId: string) => {
    if (!idx.compMap.has(compUid)) return;
    const pk = pinKey(compUid, pinId);
    if (visitedPins.has(pk)) return;
    visitedPins.add(pk);

    const pl = idx.pinPlacements.get(pk);
    if (pl) {
      netCompUids.add(pl.compUid);
      if (!netPinMap.has(pk)) {
        netPinMap.set(pk, {
          compUid: pl.compUid,
          compName: pl.compName,
          pinId: pl.pinId,
          pinName: pl.pinName,
          holeId: pl.holeId
        });
      }
      if (pl.boardUid && pl.busId) {
        enqueueBus(pl.boardUid, pl.busId, pl.holeId ?? undefined);
      }
    } else {
      netCompUids.add(compUid);
    }

    for (const pw of idx.pinWires.get(pk) ?? []) {
      if (!netWireUids.has(pw.wire.uid)) {
        netWireUids.add(pw.wire.uid);
        wireQueue.push(pw.wire);
      }
    }
    for (const linkedId of idx.pinLinks.get(pk) ?? []) enqueuePin(compUid, linkedId);
  };

  let netQHead = 0;
  while (netQHead < wireQueue.length) {
    const w = wireQueue[netQHead++];
    for (const ep of [w.from, w.to]) {
      if (ep.type === 'pin') {
        enqueuePin(ep.compUid, ep.pinId);
      } else {
        const bModel = idx.boardModelMap.get(ep.boardUid);
        if (!bModel) continue;
        const holeDef = getBoardHoleDef(bModel, ep.holeId);
        if (holeDef) enqueueBus(ep.boardUid, holeDef.busId, ep.holeId);
      }
    }
  }

  const wireNetStats = {
    wireCount: netWireUids.size,
    pinCount: netPinMap.size,
    busCount: netBusHoles.size,
    connectedPins: Array.from(netPinMap.values())
  };

  if (traceMode === 'net') {
    const busHighlights: TraceBusHighlight[] = [];
    netBusHoles.forEach((rec) => {
      if (rec.holes.size > 0) {
        busHighlights.push({
          boardUid: rec.boardUid,
          busId: rec.busId,
          holeIds: Array.from(rec.holes),
          color: WIRE_NET_BUS_COLOR
        });
      }
    });
    return {
      mode: 'wire-net',
      primaryCompUids: new Set<string>(),
      neighborCompUids: netCompUids,
      highlightedWireUids: netWireUids,
      busHighlights,
      compConnections: [],
      pinColorMap: {},
      wireNetStats
    };
  }

  // Single-wire mode: highlight ONLY this wire, its two end copper strips, and directly touching neighbor components
  const singleNeighbors = new Set<string>();
  const busHighlightMap = new Map<string, TraceBusHighlight>();

  const addPinAndLinkedStrips = (compUid: string, pinId: string) => {
    const seen = new Set<string>();
    const stack = [pinKey(compUid, pinId)];
    while (stack.length > 0) {
      const pk = stack.pop()!;
      if (seen.has(pk)) continue;
      seen.add(pk);
      const pl = idx.pinPlacements.get(pk);
      if (pl?.boardUid && pl.busId && pl.holeId) {
        const bk = busKey(pl.boardUid, pl.busId);
        const stripHoles: string[] = [pl.holeId];
        for (const bp of idx.busPins.get(bk) ?? []) {
          singleNeighbors.add(bp.compUid);
          if (bp.holeId) stripHoles.push(bp.holeId);
        }
        addBusHighlightHoles(busHighlightMap, pl.boardUid, pl.busId, stripHoles, WIRE_SINGLE_BUS_COLOR);
      }
      for (const linked of idx.pinLinks.get(pk) ?? []) {
        if (!seen.has(linked)) stack.push(linked);
      }
    }
  };

  for (const ep of [startWire.from, startWire.to]) {
    if (ep.type === 'pin') {
      if (!idx.compMap.has(ep.compUid)) continue;
      singleNeighbors.add(ep.compUid);
      addPinAndLinkedStrips(ep.compUid, ep.pinId);
    } else {
      const bModel = idx.boardModelMap.get(ep.boardUid);
      if (!bModel) continue;
      const holeDef = getBoardHoleDef(bModel, ep.holeId);
      if (!holeDef) continue;
      const bk = busKey(ep.boardUid, holeDef.busId);
      const stripHoles: string[] = [ep.holeId];
      for (const pl of idx.busPins.get(bk) ?? []) {
        singleNeighbors.add(pl.compUid);
        if (pl.holeId) stripHoles.push(pl.holeId);
      }
      addBusHighlightHoles(busHighlightMap, ep.boardUid, holeDef.busId, stripHoles, WIRE_SINGLE_BUS_COLOR);
    }
  }

  return {
    mode: 'wire-single',
    primaryCompUids: new Set<string>(),
    neighborCompUids: singleNeighbors,
    highlightedWireUids: new Set<string>([startWire.uid]),
    busHighlights: Array.from(busHighlightMap.values()),
    compConnections: [],
    pinColorMap: {},
    wireNetStats
  };
}
