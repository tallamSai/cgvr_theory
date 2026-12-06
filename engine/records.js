export const GRAVITY = 9.81;
const unitsToSI = { g: GRAVITY, "m/s²": 1, "m/s2": 1, "cm/s²": 0.01, "cm/s2": 0.01 };

export function recordPeak(values) {
  let peak = 0;
  for (const value of values) peak = Math.max(peak, Math.abs(value));
  return peak;
}

export function baselineCorrect(values) {
  // Subtract the least-squares linear acceleration trend before rescaling.
  const centre = (values.length - 1) / 2;
  let mean = 0;
  let covariance = 0;
  let variance = 0;
  for (let i = 0; i < values.length; i++) {
    const x = i - centre;
    mean += values[i];
    covariance += x * values[i];
    variance += x * x;
  }
  const slope = covariance / variance;
  return values.map((value, i) => value - mean / values.length - slope * (i - centre));
}

export function parseRecord(text, { name = "Local ground motion", dt, units = "g", correct = false } = {}) {
  let values;
  const at2 = /NPTS\s*=\s*(\d+)\s*,?\s*DT\s*=\s*([\d.DE+\-]+)[^\n]*/i.exec(text);
  const type = at2 ? "AT2" : "CSV";
  const number = word => {
    const value = Number(word.trim().replace(/d/i, "e"));
    if (!word.trim() || !Number.isFinite(value)) throw new Error("Ground motion contains a non-numeric or missing sample.");
    return value;
  };
  if (at2) {
    dt = number(at2[2]);
    if (!/UNITS\s+OF\s+G\b/i.test(text.slice(0, at2.index))) {
      throw new Error("AT2 input must declare acceleration in units of g.");
    }
    units = "g";
    const samples = text.slice(at2.index + at2[0].length).trim();
    values = samples ? samples.split(/\s+/).map(number) : [];
    if (values.length !== Number(at2[1])) throw new Error("AT2 sample count does not match NPTS.");
  } else {
    const lines = text.replace(/^\ufeff/, "").split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
    if (/^(?:t|time)(?:\s*\([^)]*\))?\s*[,;\t]|^(?:a|acceleration)(?:\s*\([^)]*\))?$/i.test(lines[0] || "")) lines.shift();
    const rows = lines.map(line => line.split(/[,;\t]/).map(number));
    const width = rows[0]?.length;
    if (![1, 2].includes(width) || rows.some(row => row.length !== width)) {
      throw new Error("Use one acceleration column or two columns with time and acceleration.");
    }
    if (width === 2 && rows.length >= 2) {
      dt = rows[1][0] - rows[0][0];
      const tolerance = Math.max(dt * 1e-4, 1e-8);
      if (rows.some((row, i) => i > 0 && Math.abs(row[0] - rows[i - 1][0] - dt) > tolerance)) {
        throw new Error("CSV time samples must be uniformly spaced.");
      }
    }
    values = rows.map(row => row[width - 1]);
  }
  if (!(dt > 0) || !Number.isFinite(dt) || values.length < 2) {
    throw new Error("Provide at least two acceleration samples and a positive sampling interval in seconds.");
  }
  if (!Object.hasOwn(unitsToSI, units)) throw new Error("Choose a supported acceleration unit.");
  let acceleration = Float64Array.from(values, value => value * unitsToSI[units]);
  if (correct) acceleration = baselineCorrect(acceleration);
  return { name, type, dt, acceleration, pga: recordPeak(acceleration), corrected: correct };
}

export function motionAt(record, time) {
  if (time < 0) return 0;
  const index = time / record.dt;
  const last = record.acceleration.length - 1;
  if (index > last + 1e-8) return 0;
  if (index >= last) return record.acceleration[last];
  const lo = Math.floor(index);
  return record.acceleration[lo] + (index - lo) * (record.acceleration[lo + 1] - record.acceleration[lo]);
}
