const sum = values => values.reduce((total, value) => total + value, 0);

export function canonicalFrame(stories, variant = "regular", calibration = {}) {
  const width = 8, depth = 8, floorMass = 49000, height = 3;
  const concrete = 30e6, steel = 420e6;
  const dimension = 0.46;
  const modulus = 4700e6 * Math.sqrt(concrete / 1e6);
  const nodes = [[-4, -4], [4, -4], [4, 4], [-4, 4]];
  const k = modulus * dimension ** 4 / height ** 3 * 0.70 * (calibration.stiffness ?? 0.56);
  const fy = (calibration.yield ?? 1) * 2 * 0.015 * dimension ** 2 * steel * (dimension - 0.08) / height;
  return {
    width, depth, gridX: [-4, 4], gridY: [-4, 4], damping: calibration.damping ?? 0.05, variant,
    section: { dimension, concrete, steel }, stories: Array.from({ length: stories }, (_, i) => {
      const h = i === 0 && variant === "soft" ? 4.5 : height;
      return {
        height: h, mass: floorMass, inertia: floorMass * (width ** 2 + depth ** 2) / 12,
        members: nodes.map(([x, y], j) => {
          const b = variant === "torsion" && x > 0 ? 0.36 : dimension;
          const stiffness = k * (b / dimension) ** 4 * (height / h) ** 3;
          const force = fy * (b / dimension) ** 3 * height / h;
          return { id: "Column " + (i + 1) + "." + (j + 1), x, y, width: b, depth: b,
            k: [stiffness, stiffness], yield: [force, force], kind: "Column" };
        }),
      };
    }),
  };
}

export const CASES = [
  { id: "regular-3", count: 3, variant: "regular", pga: 0.30, group: "calibration" },
  { id: "regular-5", count: 5, variant: "regular", pga: 0.48, group: "calibration" },
  { id: "regular-8", count: 8, variant: "regular", pga: 0.62, group: "held-out" },
  { id: "soft-5", count: 5, variant: "soft", pga: 0.88, group: "held-out" },
  { id: "torsion-5", count: 5, variant: "torsion", pga: 0.72, group: "held-out" },
];

export function modelFromApp(app) {
  const p = app.params, sim = app.sim;
  const width = sum(p.spansX), depth = sum(p.spansY);
  const stories = sim.mass.map((mass, i) => {
    const height = app.levelToY(i + 1) - app.levelToY(i);
    const columns = app.storyColumns[i].map(column => {
      const { x, z } = app.getColumnPlanPosition(column.n1.ix, column.n1.iy, p.xCoords, p.yCoords);
      const cx = column.E * column.h * column.b ** 3 * 0.70 / column.len ** 3;
      const cy = column.E * column.b * column.h ** 3 * 0.70 / column.len ** 3;
      const fy = Math.min(column.capacity.V, column.capacity.M * 2 / column.len);
      const angle = (column.theta || 0) * Math.PI / 180;
      const diagonal = Math.cos(angle) ** 2;
      return { id: column.id, x, y: z, width: column.b, depth: column.h, angle, kind: "Column",
        k: [cx * diagonal + cy * (1 - diagonal), cy * diagonal + cx * (1 - diagonal)], yield: [fy, fy] };
    });
    const walls = app.storyWalls[i].map(wall => {
      const shearFlex = 1 / (1 + 3.6 * (height / Math.max(wall.length, 0.3)) ** 2);
      const k = wall.E * wall.thickness * wall.length ** 3 * 0.50 * shearFlex / height ** 3;
      const fy = Math.min(wall.capacity.V, k * height * wall.capacity.driftYield);
      const xAxis = wall.orientation === "x";
      return { id: wall.id, x: wall.centerX, y: wall.centerZ, kind: "Shear wall",
        width: xAxis ? wall.length : wall.thickness, depth: xAxis ? wall.thickness : wall.length,
        k: xAxis ? [k, k * 0.25] : [k * 0.25, k], yield: xAxis ? [fy, fy * 0.25] : [fy * 0.25, fy] };
    });
    for (const [members, targets] of [[columns, [sim.baseColKX[i], sim.baseColKY[i]]], [walls, [sim.baseWallKX[i], sim.baseWallKY[i]]]]) {
      for (let axis = 0; axis < 2; axis++) {
        const stiffness = sum(members.map(member => member.k[axis]));
        if (stiffness > 0) for (const member of members) member.k[axis] *= Math.max(1e-9, targets[axis] / stiffness);
      }
    }
    const members = [...columns, ...walls];
    if (!members.length) throw new Error("Each floor needs at least one column or shear wall in Sequence Lab.");
    const beams = app.storyBeams[i].map(beam => {
      const { n1, n2 } = beam;
      return { x: (n1.x + n2.x) * 0.5, y: (n1.z + n2.z) * 0.5, width: beam.len,
        depth: beam.b, height: beam.h, angle: -Math.atan2(n2.z - n1.z, n2.x - n1.x) };
    });
    return { height, mass, inertia: mass * (width ** 2 + depth ** 2) / 12, members, beams };
  });
  const floorLabel = index => index < p.basements ? "B" + (p.basements - index) : String(index - p.basements + 1);
  return { width, depth, stories, damping: p.damping, gridX: p.xCoords, gridY: p.yCoords,
    floorLabels: stories.map((_, i) => floorLabel(i)), basements: p.basements, motionFactor: sim.isolationPgaFactor };
}
