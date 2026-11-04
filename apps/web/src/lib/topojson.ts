/**
 * Just enough TopoJSON to draw world-atlas countries: quantized, delta-
 * encoded arcs stitched into polygons. Saves a dependency on topojson-client.
 */
type Transform = { scale: [number, number]; translate: [number, number] };
type TopoGeometry =
  | { type: "Polygon"; arcs: number[][]; id?: string; properties?: { name?: string } }
  | { type: "MultiPolygon"; arcs: number[][][]; id?: string; properties?: { name?: string } }
  | { type: null; id?: string; properties?: { name?: string } };

export type Topology = {
  type: "Topology";
  transform?: Transform;
  arcs: number[][][];
  objects: Record<string, { type: "GeometryCollection"; geometries: TopoGeometry[] }>;
};

type Position = [number, number];
type Polygon = { type: "Polygon"; coordinates: Position[][] };
type MultiPolygon = { type: "MultiPolygon"; coordinates: Position[][][] };

export type CountryFeature = {
  type: "Feature";
  id: string;
  properties: { name: string };
  geometry: Polygon | MultiPolygon;
};

function decodeArcs(topology: Topology): Position[][] {
  const t = topology.transform;
  return topology.arcs.map((arc) => {
    if (!t) return arc.map(([x = 0, y = 0]) => [x, y]);
    let x = 0;
    let y = 0;
    return arc.map(([dx = 0, dy = 0]) => {
      x += dx;
      y += dy;
      return [x * t.scale[0] + t.translate[0], y * t.scale[1] + t.translate[1]];
    });
  });
}

function ring(indexes: number[], arcs: Position[][]): Position[] {
  const points: Position[] = [];
  for (const i of indexes) {
    const arc = i < 0 ? [...(arcs[~i] ?? [])].reverse() : (arcs[i] ?? []);
    // Consecutive arcs share an end point.
    if (points.length) points.pop();
    points.push(...arc);
  }
  return points;
}

/** Every polygon geometry in `objects[name]` as a GeoJSON feature, keyed by its id. */
export function features(topology: Topology, name: string): CountryFeature[] {
  const arcs = decodeArcs(topology);
  const collection = topology.objects[name];
  if (!collection) return [];
  const out: CountryFeature[] = [];
  for (const g of collection.geometries) {
    if (g.type === null) continue;
    const geometry: Polygon | MultiPolygon =
      g.type === "Polygon"
        ? { type: "Polygon", coordinates: g.arcs.map((r) => ring(r, arcs)) }
        : {
            type: "MultiPolygon",
            coordinates: g.arcs.map((p) => p.map((r) => ring(r, arcs))),
          };
    out.push({
      type: "Feature",
      id: g.id ?? "",
      properties: { name: g.properties?.name ?? "" },
      geometry,
    });
  }
  return out;
}

/** ISO 3166 numeric ids (world-atlas) for the countries Surge polls. */
export const NUMERIC_ID: Record<string, string> = {
  US: "840",
  GB: "826",
  CA: "124",
  AU: "036",
  IN: "356",
  NG: "566",
  ZA: "710",
  DE: "276",
  FR: "250",
  BR: "076",
};
