"""Summarize local study exports without third-party Python dependencies."""
import argparse
import csv
from itertools import combinations, product
import json
from pathlib import Path
import random
from statistics import mean, median

CONDITIONS = ("A", "B", "C")


def parse_file(path):
    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as file:
            return list(csv.DictReader(file))
    else:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        rows = [dict(row, participant=data["participant"], sus=(data.get("sus") or {}).get("score"))
                for row in data["responses"]]
    return rows


def true(value):
    return value is True or str(value).lower() == "true"


def sign_flip(differences):
    if len(differences) < 2:
        return None
    observed = abs(mean(differences))
    rng = random.Random(141)
    if len(differences) <= 15:
        signs = product((-1, 1), repeat=len(differences))
        correction = 0
    else:
        signs = (tuple(rng.choice((-1, 1)) for _ in differences) for _ in range(20000))
        correction = 1
    total = hits = correction
    for choice in signs:
        total += 1
        hits += abs(mean(sign * value for sign, value in zip(choice, differences))) >= observed - 1e-12
    return hits / total


def summarize(rows):
    if not rows:
        return {"n": 0}
    confidence_probability = lambda row: 0.5 + (int(row["confidence"]) - 1) * 0.125
    correct = lambda row: true(row["answer"]) == true(row["modelAnswer"])
    bins = []
    for level in range(1, 6):
        items = [row for row in rows if int(row["confidence"]) == level]
        if items:
            bins.append({"confidence": level, "n": len(items), "accuracy": mean(map(correct, items))})
    return {
        "n": len(rows), "judgmentAccuracy": mean(map(correct, rows)),
        "floorAccuracy": mean(int(row["floor"]) == int(row["modelFloor"]) for row in rows),
        "medianTimeSeconds": median(int(row["timeMs"]) / 1000 for row in rows),
        "meanConfidence": mean(int(row["confidence"]) for row in rows),
        "brier": mean((confidence_probability(row) - correct(row)) ** 2 for row in rows),
        "calibration": bins,
    }


def analyze(files):
    items = {}
    sus = {}
    for path in files:
        for row in parse_file(path):
            items[row["participant"], row["case"]] = row
            if row.get("sus") not in (None, ""):
                sus[row["participant"]] = float(row["sus"])
    scored = [row for row in items.values() if true(row["scored"])]
    participants = sorted({row["participant"] for row in items.values()})
    groups = {key: [row for row in scored if row["condition"] == key] for key in CONDITIONS}
    tests = []
    for first, second in combinations(CONDITIONS, 2):
        by_metric = {metric: [] for metric in ("judgmentAccuracy", "medianTimeSeconds", "brier")}
        for participant in participants:
            values = [summarize([row for row in groups[key] if row["participant"] == participant])
                      for key in (first, second)]
            if all(value["n"] for value in values):
                for metric, differences in by_metric.items():
                    differences.append(values[1][metric] - values[0][metric])
        tests.append({"contrast": second + " minus " + first, "metrics": {
            metric: {"pairs": len(diff), "meanDifference": mean(diff) if diff else None, "twoSidedP": sign_flip(diff)}
            for metric, diff in by_metric.items()
        }})
    return {
        "participants": len(participants), "excludedNumericalCases": len(items) - len(scored),
        "conditions": {key: summarize(rows) for key, rows in groups.items()},
        "pairedExploratorySignFlipTests": tests,
        "susParaphrased": {"n": len(sus), "mean": mean(sus.values()) if sus else None},
        "note": "Scoring uses simulated labels. P-values are exploratory and unadjusted for multiple comparisons.",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", type=Path, nargs="+")
    args = parser.parse_args()
    print(json.dumps(analyze(args.files), indent=2))
