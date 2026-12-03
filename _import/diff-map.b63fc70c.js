import { tierOpacity } from "./map-layers.ce4b15c7.js";

export const DIFF_KINDS = [
  { id: "new", label: "Nuovi", color: "#0066ff" },
  { id: "changed", label: "Variati", color: "#15a34a" },
  { id: "missing", label: "Eliminati", color: "#e60026" }
];

const KIND_BY_ID = Object.fromEntries(DIFF_KINDS.map((k) => [k.id, k]));
const LAYER_ORDER = ["missing", "changed", "new"];

const DIFF_POLYGON_TIERS = [
  { src: "diff_t2", zmin: 2,   zmax: 8.5,  fadeIn: null,       fadeOut: [8, 8.5] },
  { src: "diff_t3", zmin: 7.5, zmax: 10.5, fadeIn: [7.5, 8],   fadeOut: [10, 10.5] },
  { src: "diff_t4", zmin: 9.5, zmax: 12.5, fadeIn: [9.5, 10],  fadeOut: [12, 12.5] },
  { src: "diff_t5", zmin: 11.5,zmax: 14.5, fadeIn: [11.5, 12], fadeOut: [14, 14.5] }
];

const KIND_COLOR_EXPRESSION = [
  "match", ["get", "kind"],
  "new", "#0066ff",
  "changed", "#15a34a",
  "missing", "#e60026",
  "#666666"
];

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sourceSafeName(name) {
  return name.replace(/\.pmtiles\.gz$/, "").replace(/[^a-zA-Z0-9_-]+/g, "_");
}

function radiusExpression() {
  // In MapLibre "zoom" può stare solo nell'input di una interpolate/step di primo livello.
  return [
    "interpolate", ["linear"], ["zoom"],
    14, 4,
    16, 5,
    18, 6
  ];
}

function visibleKindFilter(visibleKinds) {
  const visible = new Set(visibleKinds);
  const conditions = DIFF_KINDS
    .filter((kind) => visible.has(kind.id))
    .map((kind) => ["==", ["get", "kind"], kind.id]);
  if (!conditions.length) return ["==", ["get", "kind"], "__none__"];
  if (conditions.length === 1) return conditions[0];
  return ["any", ...conditions];
}

export function createDiffMapController({
  map,
  manifest,
  resolveUrl,
  popupClass,
  comuniByIstat = new Map()
}) {
  let generation = 0;
  let active = { sourceIds: [], layerIds: [], pointLayerIds: [], polygonLayerIds: [], date: null };
  let popup = null;

  function removeActive() {
    for (const layerId of active.layerIds) {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
    }
    for (const sourceId of active.sourceIds) {
      if (map.getSource(sourceId)) map.removeSource(sourceId);
    }
    active = { sourceIds: [], layerIds: [], pointLayerIds: [], polygonLayerIds: [], date: null };
  }

  function setKindVisibility(visibleKinds) {
    const visible = new Set(visibleKinds);
    for (const layerId of active.pointLayerIds) {
      const kind = layerId.split("_").pop();
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", visible.has(kind) ? "visible" : "none");
      }
    }
    const filter = visibleKindFilter(visibleKinds);
    for (const layerId of active.polygonLayerIds) {
      if (map.getLayer(layerId)) map.setFilter(layerId, filter);
    }
  }

  async function setDate(date, visibleKinds) {
    if (active.date === date) {
      setKindVisibility(visibleKinds);
      return;
    }
    const myGeneration = ++generation;
    removeActive();

    const entries = manifest?.files_by_date?.[date] ?? [];
    const resolved = await Promise.all(entries.map(async (entry) => ({
      ...entry,
      url: await resolveUrl(entry.file)
    })));
    if (myGeneration !== generation) return;

    const added = { sourceIds: [], layerIds: [], pointLayerIds: [], polygonLayerIds: [], date };
    for (const entry of resolved) {
      if (!entry.url) continue;
      const sourceId = `diff_${date.replaceAll("-", "")}_${sourceSafeName(entry.file)}`;
      if (!map.getSource(sourceId)) {
        map.addSource(sourceId, { type: "vector", url: `pmtiles://${entry.url}` });
      }
      added.sourceIds.push(sourceId);

      const availableTiers = new Set(entry.tiers ?? []);
      for (const tier of DIFF_POLYGON_TIERS) {
        if (!availableTiers.has(tier.src)) continue;
        const layerId = `${sourceId}_${tier.src}_fill`;
        if (!map.getLayer(layerId)) {
          map.addLayer({
            id: layerId,
            type: "fill",
            source: sourceId,
            "source-layer": tier.src,
            minzoom: tier.zmin,
            maxzoom: tier.zmax,
            filter: visibleKindFilter(visibleKinds),
            paint: {
              "fill-color": KIND_COLOR_EXPRESSION,
              "fill-opacity": tierOpacity(tier, 0.65)
            }
          });
        }
        added.layerIds.push(layerId);
        added.polygonLayerIds.push(layerId);
      }

      const availableKinds = new Set(entry.kinds ?? LAYER_ORDER);
      for (const kind of LAYER_ORDER) {
        if (!availableKinds.has(kind)) continue;
        const spec = KIND_BY_ID[kind];
        const layerId = `${sourceId}_${kind}`;
        if (!map.getLayer(layerId)) {
          map.addLayer({
            id: layerId,
            type: "circle",
            source: sourceId,
            "source-layer": kind,
            minzoom: 13,
            maxzoom: 22,
            paint: {
              "circle-color": spec.color,
              "circle-radius": radiusExpression(),
              "circle-opacity": ["interpolate", ["linear"], ["zoom"], 13.2, 0, 14, 0.82],
              "circle-stroke-color": "#ffffff",
              "circle-stroke-opacity": 0.45,
              "circle-stroke-width": [
                "interpolate", ["linear"], ["zoom"],
                14, 0.4,
                16, 0.8
              ]
            }
          });
        }
        added.layerIds.push(layerId);
        added.pointLayerIds.push(layerId);
      }
    }
    active = added;
    setKindVisibility(visibleKinds);
  }

  function attachPopup() {
    map.on("click", (event) => {
      const layers = active.pointLayerIds.filter((id) => map.getLayer(id));
      if (!layers.length) return;
      const features = map.queryRenderedFeatures(event.point, { layers });
      if (!features.length) return;
      const feature = features[0];
      const kind = feature.layer.id.split("_").pop();
      const spec = KIND_BY_ID[kind] ?? { label: kind, color: "#666" };
      const props = feature.properties ?? {};
      const clusterCount = Number(props.point_count ?? 0);
      const istat = props.c == null ? null : String(props.c).padStart(6, "0");
      const comune = istat ? comuniByIstat.get(istat) : null;
      const civic = props.n == null ? "" : String(props.n);
      const exponent = props.e == null ? "" : String(props.e);
      const rows = [
        `<strong style="color:${spec.color}">${escapeHtml(spec.label)}</strong>`,
        `<div><b>Diff:</b> ${escapeHtml(active.date ?? "")}</div>`
      ];
      if (clusterCount > 1) {
        rows.push(`<div><b>Civici nel cluster:</b> ${clusterCount.toLocaleString("it-IT")}</div>`);
      } else {
        if (comune) rows.push(`<div><b>Comune:</b> ${escapeHtml(comune.comune ?? "")} (${escapeHtml(istat)})</div>`);
        else if (istat) rows.push(`<div><b>Codice ISTAT:</b> ${escapeHtml(istat)}</div>`);
        if (civic || exponent) rows.push(`<div><b>Civico:</b> ${escapeHtml(civic + exponent)}</div>`);
      }
      if (popup) popup.remove();
      popup = new popupClass({ closeButton: true, maxWidth: "320px" })
        .setLngLat(event.lngLat)
        .setHTML(rows.join(""))
        .addTo(map);
    });

    map.on("mousemove", (event) => {
      const layers = active.pointLayerIds.filter((id) => map.getLayer(id));
      if (!layers.length) return;
      const features = map.queryRenderedFeatures(event.point, { layers });
      map.getCanvas().style.cursor = features.length ? "pointer" : "";
    });
  }

  return { setDate, setKindVisibility, attachPopup, removeActive };
}
