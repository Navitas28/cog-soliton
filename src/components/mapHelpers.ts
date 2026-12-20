/**
 * Pure functions for generating GeoJSON from the network model.
 * Extracted from MapCanvas for testability.
 */
import type { NetworkModel } from '../model/types';
import type { NodeResult, LinkResult } from '../engine/engine';

export interface NodeFeatureProps {
  id: string;
  type: 'junction' | 'reservoir' | 'tank';
  selected: boolean;
  highlighted: boolean;
  dragging: boolean;
  monitored: boolean; // has telemetry reading
  // Result-derived
  hasResult: boolean;
  pressure: number;
  passesPressure: boolean;
}

export interface LinkFeatureProps {
  id: string;
  type: 'pipe' | 'pump' | 'valve';
  selected: boolean;
  closed: boolean;
  diameter: number;
  // Result-derived
  hasResult: boolean;
  flow: number;
  velocity: number;
  velocityStatus: 'optimal' | 'ok' | 'fail' | 'none';
}

/** Generate GeoJSON FeatureCollection for all nodes (junctions, reservoirs, tanks) */
export function buildNodeFeatures(
  model: NetworkModel,
  getNodeResult: (id: string) => NodeResult | undefined,
  selectedId: string | null,
  highlightedId: string | null,
  draggingId: string | null,
  monitoredNodeIds?: Set<string>,
): GeoJSON.FeatureCollection<GeoJSON.Point, NodeFeatureProps> {
  const features: GeoJSON.Feature<GeoJSON.Point, NodeFeatureProps>[] = [];
  const pressureFloor = model.designCriteria.residualPressureFloor;

  const addNode = (id: string, x: number, y: number, type: NodeFeatureProps['type']) => {
    const nr = getNodeResult(id);
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [x, y] },
      properties: {
        id,
        type,
        selected: id === selectedId,
        highlighted: id === highlightedId,
        dragging: id === draggingId,
        monitored: monitoredNodeIds?.has(id) ?? false,
        hasResult: !!nr,
        pressure: nr?.pressure ?? 0,
        passesPressure: nr ? nr.pressure >= pressureFloor : false,
      },
    });
  };

  for (const j of model.junctions) addNode(j.id, j.x, j.y, 'junction');
  for (const r of model.reservoirs) addNode(r.id, r.x, r.y, 'reservoir');
  for (const t of model.tanks) addNode(t.id, t.x, t.y, 'tank');

  return { type: 'FeatureCollection', features };
}

/** Generate GeoJSON FeatureCollection for all links (pipes, pumps, valves) */
export function buildLinkFeatures(
  model: NetworkModel,
  getLinkResult: (id: string) => LinkResult | undefined,
  selectedId: string | null,
): GeoJSON.FeatureCollection<GeoJSON.LineString, LinkFeatureProps> {
  const features: GeoJSON.Feature<GeoJSON.LineString, LinkFeatureProps>[] = [];
  const dc = model.designCriteria;

  // Node lookup
  const nodeMap = new Map<string, { x: number; y: number }>();
  for (const j of model.junctions) nodeMap.set(j.id, j);
  for (const r of model.reservoirs) nodeMap.set(r.id, r);
  for (const t of model.tanks) nodeMap.set(t.id, t);

  const velStatus = (v: number): LinkFeatureProps['velocityStatus'] => {
    const absV = Math.abs(v);
    if (absV >= dc.velocityEconomicMin && absV <= dc.velocityEconomicMax) return 'optimal';
    if (absV >= dc.velocityMin && absV <= dc.velocityMax) return 'ok';
    return 'fail';
  };

  const addLink = (id: string, fromId: string, toId: string, type: LinkFeatureProps['type'], closed: boolean, diameter: number, vertices?: [number, number][]) => {
    const from = nodeMap.get(fromId);
    const to = nodeMap.get(toId);
    if (!from || !to) return;
    const lr = getLinkResult(id);
    const coords: [number, number][] = [[from.x, from.y], ...(vertices || []), [to.x, to.y]];
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: {
        id,
        type,
        selected: id === selectedId,
        closed,
        diameter,
        hasResult: !!lr,
        flow: lr?.flow ?? 0,
        velocity: lr?.velocity ?? 0,
        velocityStatus: lr ? velStatus(lr.velocity) : 'none',
      },
    });
  };

  for (const p of model.pipes) addLink(p.id, p.fromNode, p.toNode, 'pipe', p.status === 'Closed', p.diameter, p.vertices);
  for (const p of model.pumps) addLink(p.id, p.fromNode, p.toNode, 'pump', false, 0);
  for (const v of model.valves) addLink(v.id, v.fromNode, v.toNode, 'valve', false, v.diameter);

  return { type: 'FeatureCollection', features };
}

/** Build label features at midpoints of links */
export function buildLabelFeatures(
  model: NetworkModel,
  getLinkResult: (id: string) => LinkResult | undefined,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];

  const nodeMap = new Map<string, { x: number; y: number }>();
  for (const j of model.junctions) nodeMap.set(j.id, j);
  for (const r of model.reservoirs) nodeMap.set(r.id, r);
  for (const t of model.tanks) nodeMap.set(t.id, t);

  const allLinks = [
    ...model.pipes.map(p => ({ id: p.id, from: p.fromNode, to: p.toNode, linkType: 'pipe', diameter: p.diameter, length: p.length })),
    ...model.pumps.map(p => ({ id: p.id, from: p.fromNode, to: p.toNode, linkType: 'pump', diameter: 0, length: 0 })),
    ...model.valves.map(v => ({ id: v.id, from: v.fromNode, to: v.toNode, linkType: 'valve', diameter: v.diameter, length: 0 })),
  ];

  for (const link of allLinks) {
    const from = nodeMap.get(link.from);
    const to = nodeMap.get(link.to);
    if (!from || !to) continue;
    const mx = (from.x + to.x) / 2;
    const my = (from.y + to.y) / 2;
    const lr = getLinkResult(link.id);
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [mx, my] },
      properties: {
        id: link.id,
        label: link.id,
        linkType: link.linkType,
        flowLabel: lr ? `${lr.flow.toFixed(1)} LPS` : '',
        annotationLabel: link.linkType === 'pipe'
          ? `${link.id}\nL=${link.length.toFixed(0)}m, Ø${link.diameter}mm`
          : link.id,
      },
    });
  }

  return { type: 'FeatureCollection', features };
}

/** Build flow direction arrow features at 1/2 along each pipe */
export function buildFlowArrowFeatures(
  model: NetworkModel,
  getLinkResult: (id: string) => LinkResult | undefined,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];

  const nodeMap = new Map<string, { x: number; y: number }>();
  for (const j of model.junctions) nodeMap.set(j.id, j);
  for (const r of model.reservoirs) nodeMap.set(r.id, r);
  for (const t of model.tanks) nodeMap.set(t.id, t);

  for (const pipe of model.pipes) {
    const lr = getLinkResult(pipe.id);
    if (!lr || Math.abs(lr.flow) < 0.001) continue;

    const from = nodeMap.get(pipe.fromNode);
    const to = nodeMap.get(pipe.toNode);
    if (!from || !to) continue;

    // Arrow at midpoint
    const mx = (from.x + to.x) / 2;
    const my = (from.y + to.y) / 2;

    // Bearing from → to (degrees, 0 = north, clockwise)
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    let bearing = Math.atan2(dx, dy) * (180 / Math.PI); // atan2(dx,dy) gives bearing from north
    // Reverse if flow is negative
    if (lr.flow < 0) bearing += 180;

    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [mx, my] },
      properties: { rotation: bearing },
    });
  }

  return { type: 'FeatureCollection', features };
}

/** Count junctions passing pressure floor */
export function countPressurePassing(
  model: NetworkModel,
  getNodeResult: (id: string) => NodeResult | undefined,
): { passing: number; total: number } {
  let passing = 0;
  const total = model.junctions.length;
  for (const j of model.junctions) {
    const nr = getNodeResult(j.id);
    if (nr && nr.pressure >= model.designCriteria.residualPressureFloor) passing++;
  }
  return { passing, total };
}

/** Count pipes with velocity in permissible band */
export function countVelocityPassing(
  model: NetworkModel,
  getLinkResult: (id: string) => LinkResult | undefined,
): { passing: number; total: number } {
  let passing = 0;
  const total = model.pipes.length;
  const dc = model.designCriteria;
  for (const p of model.pipes) {
    const lr = getLinkResult(p.id);
    if (!lr) continue;
    const v = Math.abs(lr.velocity);
    if (v >= dc.velocityMin && v <= dc.velocityMax) passing++;
  }
  return { passing, total };
}

export type MapTheme = 'light' | 'dark';

/**
 * Theme-dependent paint for network overlay layers. Label halos and pipe casing
 * must contrast with the basemap underneath, so they flip with the app theme.
 */
export function overlayPaintForTheme(theme: MapTheme): Record<string, Record<string, unknown>> {
  const dark = theme === 'dark';
  const halo = dark ? '#1c1f24' : '#ffffff';
  return {
    'links-casing': { 'line-color': halo },
    'link-labels': { 'text-color': dark ? '#c9ccd6' : '#333333', 'text-halo-color': halo },
    'node-labels': { 'text-color': dark ? '#e8e9ef' : '#1a1a2e', 'text-halo-color': halo },
    'pressure-labels': {
      'text-color': ['case', ['boolean', ['get', 'passesPressure'], false],
        dark ? '#4ade80' : '#155724',
        dark ? '#f87171' : '#c0392b'],
      'text-halo-color': halo,
    },
    'flow-arrows': { 'text-color': dark ? 'rgba(232, 233, 239, 0.7)' : 'rgba(26, 26, 46, 0.6)', 'text-halo-color': halo },
  };
}
