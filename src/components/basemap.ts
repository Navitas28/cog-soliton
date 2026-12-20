/**
 * Vector street basemap from OpenFreeMap (https://openfreemap.org).
 * Free, no API key, no registration, commercial use allowed.
 *
 * The basemap style is fetched at runtime and its sources/layers are injected
 * beneath the network layers with namespaced ids. The map itself is never
 * re-styled with setStyle(), so network sources, layers and programmatic
 * icons survive theme switches untouched.
 *
 * If the style cannot be fetched (offline), the map keeps a plain background
 * and the network overlay still renders.
 *
 * Attribution (OpenFreeMap, OpenMapTiles, OpenStreetMap) comes from the
 * vector source TileJSON and shows in the map's AttributionControl.
 */
import type maplibregl from 'maplibre-gl';
import type { LayerSpecification, SourceSpecification, StyleSpecification } from 'maplibre-gl';

export type BasemapTheme = 'light' | 'dark';

export const BASEMAP_STYLE_URLS: Record<BasemapTheme, string> = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

/** Glyph server shared by the basemap and the network label layers. */
export const BASEMAP_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

/** Font for network labels. Must exist on BASEMAP_GLYPHS. */
export const LABEL_FONT = 'Noto Sans Bold';

export const FALLBACK_BACKGROUND_ID = 'fallback-background';

const FALLBACK_BACKGROUND_COLOR: Record<BasemapTheme, string> = {
  light: '#f2f3f0',
  dark: '#1c1f24',
};

const BASEMAP_PREFIX = 'basemap-';

export function basemapPrefix(theme: BasemapTheme): string {
  return `${BASEMAP_PREFIX}${theme}-`;
}

export function isBasemapLayer(id: string): boolean {
  return id.startsWith(BASEMAP_PREFIX);
}

/** Initial map style: plain background only. Basemap layers are added later by BasemapController. */
export function baseMapStyle(): StyleSpecification {
  return {
    version: 8,
    glyphs: BASEMAP_GLYPHS,
    sources: {},
    layers: [
      {
        id: FALLBACK_BACKGROUND_ID,
        type: 'background',
        paint: { 'background-color': FALLBACK_BACKGROUND_COLOR.light },
      },
    ],
  };
}

export interface NamespacedBasemap {
  sources: Record<string, SourceSpecification>;
  layers: LayerSpecification[];
  /** Ids of layers that are visible by default in the source style. */
  visibleLayerIds: string[];
}

/** Rename every source and layer of a basemap style with a theme prefix so it cannot collide with app layers. */
export function namespaceBasemapStyle(style: StyleSpecification, theme: BasemapTheme): NamespacedBasemap {
  const prefix = basemapPrefix(theme);
  const sources: Record<string, SourceSpecification> = {};
  for (const [id, source] of Object.entries(style.sources)) {
    sources[prefix + id] = source;
  }
  const layers = style.layers.map((layer) => {
    const renamed = { ...layer, id: prefix + layer.id } as LayerSpecification;
    if ('source' in layer && typeof layer.source === 'string') {
      (renamed as { source: string }).source = prefix + layer.source;
    }
    return renamed;
  });
  const visibleLayerIds = layers
    .filter((l) => (l.layout as { visibility?: string } | undefined)?.visibility !== 'none')
    .map((l) => l.id);
  return { sources, layers, visibleLayerIds };
}

/**
 * Basemap layers go above the fallback background and below everything else
 * (satellite imagery, Ayodhya outline, network layers).
 */
export function findBasemapInsertionPoint(layerIds: string[]): string | undefined {
  return layerIds.find((id) => id !== FALLBACK_BACKGROUND_ID && !isBasemapLayer(id));
}

type FetchStyle = (url: string) => Promise<StyleSpecification>;

const defaultFetchStyle: FetchStyle = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Basemap style request failed: HTTP ${res.status}`);
  return (await res.json()) as StyleSpecification;
};

export class BasemapController {
  private theme: BasemapTheme = 'light';
  private hidden = false;
  private disposed = false;
  private readonly loading = new Map<BasemapTheme, Promise<void>>();
  private readonly visibleIds = new Map<BasemapTheme, Set<string>>();

  constructor(
    private readonly map: maplibregl.Map,
    private readonly fetchStyle: FetchStyle = defaultFetchStyle,
  ) {}

  /** Switch to a theme, fetching its style on first use. */
  setTheme(theme: BasemapTheme): Promise<void> {
    this.theme = theme;
    this.applyVisibility();
    return this.ensureLoaded(theme);
  }

  /** Hide all basemap layers (e.g. while satellite imagery is shown). */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.applyVisibility();
  }

  dispose(): void {
    this.disposed = true;
  }

  private ensureLoaded(theme: BasemapTheme): Promise<void> {
    const existing = this.loading.get(theme);
    if (existing) return existing;
    const promise = this.load(theme).catch((err) => {
      // Allow a retry on the next theme switch.
      this.loading.delete(theme);
      console.warn(`Basemap (${theme}) unavailable, showing plain background.`, err);
    });
    this.loading.set(theme, promise);
    return promise;
  }

  private async load(theme: BasemapTheme): Promise<void> {
    const style = await this.fetchStyle(BASEMAP_STYLE_URLS[theme]);
    if (this.disposed) return;

    if (typeof style.sprite === 'string' && this.map.getStyle().sprite !== style.sprite) {
      this.map.setSprite(style.sprite);
    }

    const { sources, layers, visibleLayerIds } = namespaceBasemapStyle(style, theme);
    for (const [id, source] of Object.entries(sources)) {
      if (!this.map.getSource(id)) this.map.addSource(id, source);
    }
    const beforeId = findBasemapInsertionPoint(this.map.getStyle().layers.map((l) => l.id));
    for (const layer of layers) {
      if (!this.map.getLayer(layer.id)) this.map.addLayer(layer, beforeId);
    }
    this.visibleIds.set(theme, new Set(visibleLayerIds));
    this.applyVisibility();
  }

  private applyVisibility(): void {
    if (this.disposed) return;
    if (this.map.getLayer(FALLBACK_BACKGROUND_ID)) {
      this.map.setPaintProperty(FALLBACK_BACKGROUND_ID, 'background-color', FALLBACK_BACKGROUND_COLOR[this.theme]);
    }
    for (const [theme, ids] of this.visibleIds) {
      const show = !this.hidden && theme === this.theme;
      for (const id of ids) {
        if (this.map.getLayer(id)) {
          this.map.setLayoutProperty(id, 'visibility', show ? 'visible' : 'none');
        }
      }
    }
  }
}
