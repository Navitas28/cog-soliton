import { describe, it, expect, vi } from 'vitest';
import type maplibregl from 'maplibre-gl';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import {
  BasemapController,
  BASEMAP_STYLE_URLS,
  FALLBACK_BACKGROUND_ID,
  baseMapStyle,
  findBasemapInsertionPoint,
  namespaceBasemapStyle,
} from './basemap';

const SPRITE = 'https://tiles.openfreemap.org/sprites/test/ofm';

function remoteStyle(): StyleSpecification {
  return {
    version: 8,
    sprite: SPRITE,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
    },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#fff' } },
      { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' },
      { id: 'hidden', type: 'line', source: 'openmaptiles', 'source-layer': 'road', layout: { visibility: 'none' } },
    ],
  };
}

/** Minimal in-memory stand-in for the parts of maplibregl.Map the controller touches. */
function fakeMap() {
  const style = baseMapStyle();
  style.layers.push({ id: 'outline-fill', type: 'fill', source: 'ayodhya-outline' } as LayerSpecification);
  const sources: Record<string, unknown> = {};
  const map = {
    style,
    getStyle: () => style,
    getSource: (id: string) => sources[id],
    addSource: (id: string, src: unknown) => { sources[id] = src; },
    getLayer: (id: string) => style.layers.find((l) => l.id === id),
    addLayer: (layer: LayerSpecification, beforeId?: string) => {
      const idx = beforeId ? style.layers.findIndex((l) => l.id === beforeId) : -1;
      if (idx < 0) style.layers.push(layer);
      else style.layers.splice(idx, 0, layer);
    },
    setLayoutProperty: (id: string, prop: string, value: unknown) => {
      const layer = style.layers.find((l) => l.id === id)!;
      layer.layout = { ...(layer.layout ?? {}), [prop]: value } as never;
    },
    setPaintProperty: (id: string, prop: string, value: unknown) => {
      const layer = style.layers.find((l) => l.id === id)!;
      layer.paint = { ...(layer.paint ?? {}), [prop]: value } as never;
    },
    setSprite: vi.fn((url: string) => { style.sprite = url; }),
  };
  return map;
}

const visibility = (map: ReturnType<typeof fakeMap>, id: string) =>
  (map.getLayer(id)?.layout as { visibility?: string } | undefined)?.visibility;

describe('basemap', () => {
  it('base style has no remote tile sources so the map loads offline', () => {
    const style = baseMapStyle();
    expect(style.version).toBe(8);
    expect(style.sources).toEqual({});
    expect(style.layers.map((l) => l.id)).toEqual([FALLBACK_BACKGROUND_ID]);
    expect(JSON.stringify(style)).not.toContain('cartocdn');
  });

  it('uses OpenFreeMap styles that need no API key', () => {
    expect(BASEMAP_STYLE_URLS.light).toMatch(/^https:\/\/tiles\.openfreemap\.org\/styles\//);
    expect(BASEMAP_STYLE_URLS.dark).toMatch(/^https:\/\/tiles\.openfreemap\.org\/styles\//);
  });

  it('namespaces source and layer ids per theme', () => {
    const ns = namespaceBasemapStyle(remoteStyle(), 'dark');
    expect(Object.keys(ns.sources)).toEqual(['basemap-dark-openmaptiles']);
    expect(ns.layers.map((l) => l.id)).toEqual(['basemap-dark-background', 'basemap-dark-water', 'basemap-dark-hidden']);
    expect((ns.layers[1] as { source: string }).source).toBe('basemap-dark-openmaptiles');
    expect(ns.visibleLayerIds).toEqual(['basemap-dark-background', 'basemap-dark-water']);
  });

  it('inserts basemap above fallback background and below app layers', () => {
    expect(findBasemapInsertionPoint([FALLBACK_BACKGROUND_ID, 'outline-fill'])).toBe('outline-fill');
    expect(findBasemapInsertionPoint([FALLBACK_BACKGROUND_ID, 'basemap-light-water', 'satellite-tiles', 'outline-fill']))
      .toBe('satellite-tiles');
  });

  it('loads theme layers beneath network layers and switches themes by visibility', async () => {
    const map = fakeMap();
    const fetchStyle = vi.fn(async () => remoteStyle());
    const ctl = new BasemapController(map as unknown as maplibregl.Map, fetchStyle);

    await ctl.setTheme('light');
    expect(map.setSprite).toHaveBeenCalledWith(SPRITE);
    expect(map.style.layers.map((l) => l.id)).toEqual([
      FALLBACK_BACKGROUND_ID,
      'basemap-light-background',
      'basemap-light-water',
      'basemap-light-hidden',
      'outline-fill',
    ]);
    expect(visibility(map, 'basemap-light-water')).toBe('visible');
    expect(visibility(map, 'basemap-light-hidden')).toBe('none');

    await ctl.setTheme('dark');
    expect(visibility(map, 'basemap-light-water')).toBe('none');
    expect(visibility(map, 'basemap-dark-water')).toBe('visible');
    expect(map.style.layers[map.style.layers.length - 1].id).toBe('outline-fill');

    await ctl.setTheme('light');
    expect(fetchStyle).toHaveBeenCalledTimes(2); // cached per theme
    expect(visibility(map, 'basemap-light-water')).toBe('visible');
    expect(visibility(map, 'basemap-dark-water')).toBe('none');
  });

  it('hides all basemap layers while satellite is on', async () => {
    const map = fakeMap();
    const ctl = new BasemapController(map as unknown as maplibregl.Map, async () => remoteStyle());
    await ctl.setTheme('light');
    ctl.setHidden(true);
    expect(visibility(map, 'basemap-light-water')).toBe('none');
    ctl.setHidden(false);
    expect(visibility(map, 'basemap-light-water')).toBe('visible');
  });

  it('keeps plain background when offline and retries on next switch', async () => {
    const map = fakeMap();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchStyle = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(remoteStyle());
    const ctl = new BasemapController(map as unknown as maplibregl.Map, fetchStyle);

    await ctl.setTheme('light');
    expect(map.style.layers.map((l) => l.id)).toEqual([FALLBACK_BACKGROUND_ID, 'outline-fill']);
    expect(warn).toHaveBeenCalled();

    await ctl.setTheme('light');
    expect(map.getLayer('basemap-light-water')).toBeDefined();
    warn.mockRestore();
  });

  it('does nothing after dispose', async () => {
    const map = fakeMap();
    const ctl = new BasemapController(map as unknown as maplibregl.Map, async () => remoteStyle());
    const pending = ctl.setTheme('light');
    ctl.dispose();
    await pending;
    expect(map.getLayer('basemap-light-water')).toBeUndefined();
  });
});
