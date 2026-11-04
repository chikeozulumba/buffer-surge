import { geoBounds } from "d3-geo";
import { describe, expect, it } from "vitest";
import world from "world-atlas/countries-110m.json";
import { features, NUMERIC_ID, type Topology } from "./topojson";

describe("topojson", () => {
  const countries = features(world as unknown as Topology, "countries");

  it("decodes every country in world-atlas", () => {
    expect(countries.length).toBeGreaterThan(170);
    for (const code of Object.keys(NUMERIC_ID)) {
      expect(countries.some((c) => c.id === NUMERIC_ID[code])).toBe(true);
    }
  });

  it("puts countries where they are", () => {
    const gb = countries.find((c) => c.id === NUMERIC_ID.GB);
    if (!gb) throw new Error("no GB");
    const [[west, south], [east, north]] = geoBounds(gb);
    expect(west).toBeGreaterThan(-9);
    expect(east).toBeLessThan(2.5);
    expect(south).toBeGreaterThan(49);
    expect(north).toBeLessThan(61);
    expect(gb.properties.name).toBe("United Kingdom");
  });

  it("stitches shared arc end points once", () => {
    const topo: Topology = {
      type: "Topology",
      arcs: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        [
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
      objects: {
        x: { type: "GeometryCollection", geometries: [{ type: "Polygon", arcs: [[0, 1]] }] },
      },
    };
    const [square] = features(topo, "x");
    expect(square?.geometry.coordinates[0]).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ]);
  });
});
