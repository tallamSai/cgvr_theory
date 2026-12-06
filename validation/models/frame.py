"""Build the canonical RC moment frames in SI units."""
import openseespy.opensees as ops

CORNERS = [(-4, -4), (4, -4), (4, 4), (-4, 4)]


def fiber_section(tag, width, depth, ratio):
    cover = 0.045
    ops.section("Fiber", tag, "-GJ", 10e9 * 0.14 * min(width, depth) ** 3 * max(width, depth))
    ops.patch("rect", 1, 8, 8, -width / 2, -depth / 2, width / 2, depth / 2)
    bar = width * depth * ratio / 8
    for y in (-width / 2 + cover, width / 2 - cover):
        for z in (-depth / 2 + cover, 0, depth / 2 - cover):
            ops.fiber(y, z, bar, 2)
    for z in (-depth / 2 + cover, depth / 2 - cover):
        ops.fiber(0, z, bar, 2)
    ops.beamIntegration("Lobatto", tag, tag, 5)


def build(spec):
    """Returns diaphragm masters, base nodes and floor heights."""
    ops.wipe()
    ops.model("basic", "-ndm", 3, "-ndf", 6)
    ops.uniaxialMaterial("Concrete02", 1, -30e6, -0.002, -6e6, -0.006, 0.1, 2.2e6, 4e9)
    ops.uniaxialMaterial("Steel02", 2, 420e6, 200e9, 0.015, 18, 0.925, 0.15)
    fiber_section(1, 0.46, 0.46, 0.015)
    fiber_section(2, 0.36, 0.36, 0.015)
    fiber_section(3, 0.47, 0.33, 0.014)
    ops.geomTransf("PDelta", 1, 0, 1, 0)
    ops.geomTransf("Linear", 2, 0, 0, 1)
    base = list(range(1, 5))
    last = base
    masters = []
    heights = []
    elevation = 0
    element = 1
    for node, (x, y) in zip(base, CORNERS):
        ops.node(node, x, y, 0)
        ops.fix(node, 1, 1, 1, 1, 1, 1)
    for floor in range(spec["count"]):
        h = 4.5 if floor == 0 and spec["variant"] == "soft" else 3
        heights.append(h)
        elevation += h
        master = 1000 + floor
        nodes = [10 + 4 * floor + k for k in range(4)]
        ops.node(master, 0., 0., float(elevation))
        ops.fix(master, 0, 0, 1, 1, 1, 0)
        mass = 49000.
        ops.mass(master, mass, mass, 0., 0., 0., mass * 128 / 12)
        for k, (node, (x, y)) in enumerate(zip(nodes, CORNERS)):
            ops.node(node, float(x), float(y), float(elevation))
            section = 2 if x > 0 and spec["variant"] == "torsion" else 1
            ops.element("forceBeamColumn", element, last[k], node, 1, section, "-iter", 30, 1e-8)
            element += 1
        ops.rigidDiaphragm(3, master, *nodes)
        for k, node in enumerate(nodes):
            ops.element("forceBeamColumn", element, node, nodes[(k + 1) % 4], 2, 3, "-iter", 30, 1e-8)
            element += 1
        masters.append(master)
        last = nodes
    ops.timeSeries("Linear", 1)
    ops.pattern("Plain", 1, 1)
    for floor in range(spec["count"]):
        for node in range(10 + 4 * floor, 14 + 4 * floor):
            ops.load(node, 0., 0., -49000 * 9.81 / 4, 0., 0., 0.)
    ops.constraints("Transformation")
    ops.numberer("RCM")
    ops.system("BandGeneral")
    ops.test("NormDispIncr", 1e-7, 40)
    ops.algorithm("Newton")
    ops.integrator("LoadControl", 0.1)
    ops.analysis("Static")
    if ops.analyze(10) != 0:
        raise RuntimeError("Gravity analysis did not converge on " + spec["id"])
    ops.loadConst("-time", 0.)
    return masters, base, heights
