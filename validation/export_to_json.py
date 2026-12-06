"""Run the canonical frames under the same synthetic inputs used in JavaScript."""
import json
import math
from pathlib import Path
import subprocess
import openseespy.opensees as ops

from models.frame import build, CORNERS

ROOT = Path(__file__).resolve().parent


def record_frame(masters, base, heights):
    floors = [[float(ops.nodeDisp(node, d)) for d in (1, 2, 6)] for node in masters]
    drifts = []
    lower = (0., 0., 0.)
    for (x, y, theta), h in zip(floors, heights):
        dx, dy, rotation = x - lower[0], y - lower[1], theta - lower[2]
        drifts.append(max(math.hypot(dx - cz * rotation, dy + cx * rotation) / h for cx, cz in CORNERS))
        lower = x, y, theta
    ops.reactions()
    shear = math.hypot(*(sum(ops.nodeReaction(node, d) for node in base) for d in (1, 2)))
    return [ops.getTime(), *floors[-1], shear, drifts]


def analyze(spec):
    masters, base, heights = build(spec)
    eigenvalue = ops.eigen("-fullGenLapack", 1)[0]
    omega = math.sqrt(eigenvalue)
    period = math.tau / omega
    ops.rayleigh(2 * 0.05 * omega, 0., 0., 0.)
    dt = spec["dt"]
    ops.timeSeries("Path", 2, "-dt", dt, "-values", *spec["ag"])
    for direction, factor in [(1, math.cos(spec["angle"])), (2, math.sin(spec["angle"]))]:
        ops.pattern("UniformExcitation", 2 + direction, direction, "-accel", 2, "-fact", factor)
    ops.wipeAnalysis()
    ops.constraints("Transformation")
    ops.numberer("RCM")
    ops.system("BandGeneral")
    ops.test("NormDispIncr", 1e-7, 30)
    ops.algorithm("Newton")
    ops.integrator("Newmark", 0.5, 0.25)
    ops.analysis("Transient")
    trace = [record_frame(masters, base, heights)]
    status = "complete"
    collapse = False
    for _ in range(1, len(spec["ag"])):
        if ops.analyze(1, dt) != 0:
            ops.algorithm("NewtonLineSearch")
            failure = ops.analyze(2, dt / 2)
            ops.algorithm("Newton")
            if failure != 0:
                status = "nonconverged"
                break
        trace.append(record_frame(masters, base, heights))
        if max(trace[-1][-1]) >= 0.08:
            collapse = True
            status = "drift-limit reached"
            break
    print(spec["id"], status, "T1 =", round(period, 3), "s", flush=True)
    return {"id": spec["id"], "period": period, "status": status, "collapse": collapse,
            "mainEnd": spec["mainEnd"], "trace": trace}


if __name__ == "__main__":
    subprocess.run(["node", str(ROOT / "motions.mjs"), "--write"], check=True)
    motions = json.loads((ROOT / "motions.json").read_text(encoding="utf-8"))
    results = [analyze(spec) for spec in motions]
    (ROOT / "reference.json").write_text(json.dumps(results, separators=(",", ":")), encoding="utf-8")
