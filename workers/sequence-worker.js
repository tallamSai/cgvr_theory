import { mulberry32 } from "../engine/random.js";
import { GRAVITY } from "../engine/records.js";
import { IDA_SCALES, runSequence, sampleEnsembleCase, summarizeEnsemble } from "../engine/sequences.js";

self.onmessage = ({ data }) => {
  const started = performance.now();
  try {
    const { model, motions, sequence, options, count, seed } = data;
    const nominal = runSequence(model, sequence, options);
    self.postMessage({ kind: "nominal", nominal });
    if (!count) {
      self.postMessage({ kind: "done", ensemble: null, elapsed: performance.now() - started });
      return;
    }
    const random = mulberry32(seed);
    const runs = [];
    const limits = IDA_SCALES.map(scale => ({ scale, valid: 0, totals: [0, 0, 0, 0] }));
    for (let sample = 0; sample < count; sample++) {
      const { varied, sequence: variedSequence } = sampleEnsembleCase(model, motions, random() * 4294967296, options);
      for (const row of limits) {
        const nominalScale = row.scale === 1;
        const run = runSequence(varied, variedSequence, {
          ...options, mainScale: row.scale * options.mainScale, history: false,
          snapshots: nominalScale && sample < 30, reducedSnapshots: true,
        });
        if (nominalScale) runs.push(run);
        if (!run.state.nonconverged) {
          row.valid++;
          for (let threshold = 1; threshold <= run.bin; threshold++) row.totals[threshold - 1]++;
        }
      }
      self.postMessage({ kind: "progress", complete: sample + 1, total: count });
    }
    const fragility = limits.map(({ scale, valid, totals }) => ({
      pga: scale * options.mainScale * motions[0].pga / GRAVITY, valid,
      exceedance: totals.map(total => valid ? total / valid : null),
    }));
    const ensemble = summarizeEnsemble(runs, fragility);
    self.postMessage({ kind: "done", ensemble, elapsed: performance.now() - started });
  } catch (error) {
    self.postMessage({ kind: "error", message: error.message });
  }
};
