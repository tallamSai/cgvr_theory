"""Render aligned roof displacement from measured comparison output."""
import json
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parent
rows = json.loads((ROOT / "comparison.json").read_text(encoding="utf-8"))["rows"]
figure, axes = plt.subplots(3, 2, figsize=(11, 8), sharex=True, layout="constrained")
for panel, row in zip(axes.flat, rows):
    for key, name, color in [("referenceTrace", "OpenSees", "#172848"), ("trace", "AfterShock", "#b44716")]:
        trace = row[key]
        panel.plot([t[0] for t in trace], [100 * t[1] for t in trace], label=name, color=color, linewidth=1.05)
    panel.set_title(row["id"] + " · " + row["group"])
    panel.axvline(8, color="0.70", linewidth=0.8, linestyle="--")
    panel.axvline(11, color="0.70", linewidth=0.8, linestyle="--")
    panel.grid(alpha=0.2)
axes.flat[0].legend(frameon=False)
axes.flat[-1].set_visible(False)
figure.supxlabel("Time (s)")
figure.supylabel("Roof displacement along X (cm)")
figure.suptitle("Synthetic mainshock and aftershock · shared inputs")
figure.savefig(ROOT / "roof-response.png", dpi=145)
plt.close(figure)

held_out = [row for row in rows if row["group"] == "held-out"]
figure, axes = plt.subplots(1, len(held_out), figsize=(11, 4), sharex=True, layout="constrained")
maximum = max((100 * value for row in held_out for key in ("residual", "residualRef")
               for value in (row[key] or [])), default=0.01)
for panel, row in zip(axes, held_out):
    panel.set_title(row["id"])
    if row["residual"] is None:
        panel.text(0.5, 0.5, "Unavailable", transform=panel.transAxes, ha="center")
        continue
    floors = list(range(1, len(row["residual"]) + 1))
    panel.plot([100 * value for value in row["residualRef"]], floors, "o-", color="#172848", label="OpenSees")
    panel.plot([100 * value for value in row["residual"]], floors, "x--", color="#b44716", label="AfterShock")
    panel.set_yticks(floors)
    panel.grid(alpha=0.2)
axes[0].set_xlim(0, max(0.001, maximum * 1.08))
axes[0].legend(frameon=False)
figure.supxlabel("Residual interstory drift (%)")
figure.supylabel("Floor")
figure.suptitle("Held-out frames · after 8 seconds of settling")
figure.savefig(ROOT / "residual-drift.png", dpi=145)
