const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const EARTHQUAKE_RECORDS = {
  // --- Türkiye Depremleri ---
  kmaras_2023: {
    name: "Synthetic (record-inspired) — Feb 6, 2023 Kahramanmaras (Mw 7.7)",
    shortName: "Kahramanmaras 2023",
    defaultPga: 0.74,
    defaultT: 1.05,
    defaultDuration: 58,
    defaultDamping: 0.06,
    style: "kmaras",
    group: "turkey",
  },
  izmit_1999: {
    name: "Synthetic (record-inspired) — Aug 17, 1999 Izmit (Mw 7.6)",
    shortName: "Izmit 1999",
    defaultPga: 0.47,
    defaultT: 0.82,
    defaultDuration: 42,
    defaultDamping: 0.05,
    style: "izmit",
    group: "turkey",
  },
  erzincan_1939: {
    name: "Synthetic (record-inspired) — Dec 26, 1939 Erzincan (Mw 7.8)",
    shortName: "Erzincan 1939",
    defaultPga: 0.50,
    defaultT: 0.90,
    defaultDuration: 45,
    defaultDamping: 0.05,
    style: "erzincan",
    group: "turkey",
  },
  bingol_2003: {
    name: "Synthetic (record-inspired) — May 1, 2003 Bingol (Mw 6.4)",
    shortName: "Bingol 2003",
    defaultPga: 0.55,
    defaultT: 0.52,
    defaultDuration: 18,
    defaultDamping: 0.05,
    style: "bingol",
    group: "turkey",
  },
  van_2011: {
    name: "Synthetic (record-inspired) — Oct 23, 2011 Van (Mw 7.1)",
    shortName: "Van 2011",
    defaultPga: 0.38,
    defaultT: 0.78,
    defaultDuration: 35,
    defaultDamping: 0.05,
    style: "van",
    group: "turkey",
  },
  elazig_2020: {
    name: "Synthetic (record-inspired) — Jan 24, 2020 Elazig (Mw 6.8)",
    shortName: "Elazig 2020",
    defaultPga: 0.42,
    defaultT: 0.65,
    defaultDuration: 28,
    defaultDamping: 0.05,
    style: "elazig",
    group: "turkey",
  },
  // --- Dünya Depremleri ---
  northridge_1994: {
    name: "Synthetic (record-inspired) — Jan 17, 1994 Northridge (Mw 6.7)",
    shortName: "Northridge 1994",
    defaultPga: 0.84,
    defaultT: 0.55,
    defaultDuration: 20,
    defaultDamping: 0.05,
    style: "northridge",
    group: "world",
  },
  kobe_1995: {
    name: "Synthetic (record-inspired) — Jan 17, 1995 Kobe (Mw 6.9)",
    shortName: "Kobe 1995",
    defaultPga: 0.82,
    defaultT: 0.62,
    defaultDuration: 25,
    defaultDamping: 0.05,
    style: "kobe",
    group: "world",
  },
  chile_2010: {
    name: "Synthetic (record-inspired) — Feb 27, 2010 Chile/Maule (Mw 8.8)",
    shortName: "Chile 2010",
    defaultPga: 0.65,
    defaultT: 1.20,
    defaultDuration: 90,
    defaultDamping: 0.05,
    style: "chile",
    group: "world",
  },
  nepal_2015: {
    name: "Synthetic (record-inspired) — Apr 25, 2015 Nepal (Mw 7.8)",
    shortName: "Nepal 2015",
    defaultPga: 0.35,
    defaultT: 1.00,
    defaultDuration: 55,
    defaultDamping: 0.05,
    style: "nepal",
    group: "world",
  },
  // --- Sentetik ---
  synthetic: {
    name: "Synthetic spectrum wave",
    shortName: "Synthetic",
    defaultPga: 0.30,
    defaultT: 0.70,
    defaultDuration: 30,
    defaultDamping: 0.05,
    style: "synthetic",
    group: "synthetic",
  },
};

export function sampleRecordWave(style, t, w, duration, isoFactor) {
  const jitter = 1 + 0.09 * Math.sin(0.73 * t + 1.7) + 0.06 * Math.sin(1.91 * t + 0.3) + 0.04 * Math.sin(3.37 * t + 2.1);
  const freqWarp = 1 + 0.05 * Math.sin(0.52 * t + 1.2) + 0.03 * Math.cos(1.22 * t + 0.4);
  const tw = t * freqWarp;

  if (style === "kmaras") {
    const rise = clamp(t / 3.6, 0, 1);
    const decay = Math.exp(-t / Math.max(0.52 * duration + 7.0, 1));
    const env = rise * decay;
    const pulseA = Math.exp(-((t - duration * 0.24) ** 2) / 1.5) * Math.sin(1.02 * w * tw + 0.3);
    const pulseB = Math.exp(-((t - duration * 0.39) ** 2) / 2.4) * Math.sin(1.35 * w * tw + 1.2);
    const longTail = Math.exp(-((t - duration * 0.66) ** 2) / 7.6) * Math.sin(0.64 * w * tw + 0.4);
    const hf = clamp(0.42 + 0.58 * isoFactor, 0.42, 1.0);
    const x =
      env *
      jitter *
      (0.54 * Math.sin(0.86 * w * tw) +
        0.31 * hf * Math.sin(1.95 * w * tw + 0.8) +
        0.18 * hf * Math.sin(3.2 * w * tw + 0.1) +
        0.58 * pulseA +
        0.34 * pulseB +
        0.20 * longTail);
    const y =
      env *
      jitter *
      (0.46 * Math.sin(0.94 * w * tw + 0.7) +
        0.33 * hf * Math.sin(2.08 * w * tw + 0.2) +
        0.17 * hf * Math.sin(3.5 * w * tw + 1.4) +
        0.52 * pulseA +
        0.38 * pulseB +
        0.16 * longTail);
    return { x: clamp(x, -1.8, 1.8), y: clamp(y, -1.8, 1.8) };
  }

  if (style === "izmit") {
    const rise = clamp(t / 2.6, 0, 1);
    const decay = Math.exp(-t / Math.max(0.42 * duration + 5.4, 1));
    const env = rise * decay;
    const pulseA = Math.exp(-((t - duration * 0.30) ** 2) / 1.2) * Math.sin(1.20 * w * tw + 0.5);
    const pulseB = Math.exp(-((t - duration * 0.48) ** 2) / 2.0) * Math.sin(1.65 * w * tw + 1.1);
    const hf = clamp(0.44 + 0.56 * isoFactor, 0.44, 1.0);
    const x =
      env *
      jitter *
      (0.60 * Math.sin(0.96 * w * tw) +
        0.27 * hf * Math.sin(2.25 * w * tw + 0.7) +
        0.15 * hf * Math.sin(3.7 * w * tw + 1.0) +
        0.46 * pulseA +
        0.24 * pulseB);
    const y =
      env *
      jitter *
      (0.56 * Math.sin(1.03 * w * tw + 0.8) +
        0.24 * hf * Math.sin(2.55 * w * tw + 0.1) +
        0.16 * hf * Math.sin(3.9 * w * tw + 1.4) +
        0.42 * pulseA +
        0.22 * pulseB);
    return { x: clamp(x, -1.7, 1.7), y: clamp(y, -1.7, 1.7) };
  }

  // --- Faz 6: Erzincan 1939 — Uzun süreli, orta frekanslı doğrultu atımlı ---
  if (style === "erzincan") {
    const rise = clamp(t / 4.2, 0, 1);
    const decay = Math.exp(-t / Math.max(0.55 * duration + 8.0, 1));
    const env = rise * decay;
    const pulse = Math.exp(-((t - duration * 0.35) ** 2) / 3.5) * Math.sin(0.85 * w * tw + 0.4);
    const hf = clamp(0.38 + 0.62 * isoFactor, 0.38, 1.0);
    const x = env * jitter * (0.52 * Math.sin(0.78 * w * tw) + 0.28 * hf * Math.sin(1.85 * w * tw + 0.6) + 0.45 * pulse);
    const y = env * jitter * (0.48 * Math.sin(0.88 * w * tw + 0.9) + 0.25 * hf * Math.sin(2.0 * w * tw + 0.3) + 0.40 * pulse);
    return { x: clamp(x, -1.7, 1.7), y: clamp(y, -1.7, 1.7) };
  }

  // Bingol 2003 — Kısa, şiddetli, yüksek frekanslı
  if (style === "bingol") {
    const rise = clamp(t / 1.4, 0, 1);
    const decay = Math.exp(-t / Math.max(0.30 * duration + 3.0, 1));
    const env = rise * decay;
    const hf = clamp(0.48 + 0.52 * isoFactor, 0.48, 1.0);
    const x = env * jitter * (0.65 * Math.sin(1.15 * w * tw) + 0.35 * hf * Math.sin(2.8 * w * tw + 0.5) + 0.20 * hf * Math.sin(4.2 * w * tw + 1.1));
    const y = env * jitter * (0.60 * Math.sin(1.25 * w * tw + 0.6) + 0.30 * hf * Math.sin(3.0 * w * tw + 0.2) + 0.18 * hf * Math.sin(4.5 * w * tw + 1.5));
    return { x: clamp(x, -1.8, 1.8), y: clamp(y, -1.8, 1.8) };
  }

  // Van 2011 — Orta süreli, düşük-orta frekanslı
  if (style === "van") {
    const rise = clamp(t / 3.0, 0, 1);
    const decay = Math.exp(-t / Math.max(0.48 * duration + 6.0, 1));
    const env = rise * decay;
    const pulse = Math.exp(-((t - duration * 0.28) ** 2) / 2.0) * Math.sin(0.95 * w * tw + 0.7);
    const hf = clamp(0.42 + 0.58 * isoFactor, 0.42, 1.0);
    const x = env * jitter * (0.55 * Math.sin(0.88 * w * tw) + 0.28 * hf * Math.sin(2.1 * w * tw + 0.4) + 0.38 * pulse);
    const y = env * jitter * (0.50 * Math.sin(0.98 * w * tw + 0.8) + 0.26 * hf * Math.sin(2.3 * w * tw + 0.1) + 0.35 * pulse);
    return { x: clamp(x, -1.6, 1.6), y: clamp(y, -1.6, 1.6) };
  }

  // Elazig 2020 — Orta süreli, orta frekanslı
  if (style === "elazig") {
    const rise = clamp(t / 2.2, 0, 1);
    const decay = Math.exp(-t / Math.max(0.40 * duration + 5.0, 1));
    const env = rise * decay;
    const pulse = Math.exp(-((t - duration * 0.32) ** 2) / 1.8) * Math.sin(1.08 * w * tw + 0.3);
    const hf = clamp(0.44 + 0.56 * isoFactor, 0.44, 1.0);
    const x = env * jitter * (0.58 * Math.sin(0.95 * w * tw) + 0.30 * hf * Math.sin(2.2 * w * tw + 0.5) + 0.42 * pulse);
    const y = env * jitter * (0.54 * Math.sin(1.05 * w * tw + 0.7) + 0.28 * hf * Math.sin(2.4 * w * tw + 0.2) + 0.38 * pulse);
    return { x: clamp(x, -1.7, 1.7), y: clamp(y, -1.7, 1.7) };
  }

  // Northridge 1994 — Kısa, impulsif, yüksek frekanslı (ters faylanma)
  if (style === "northridge") {
    const rise = clamp(t / 1.2, 0, 1);
    const decay = Math.exp(-t / Math.max(0.28 * duration + 3.5, 1));
    const env = rise * decay;
    const impulse = Math.exp(-((t - duration * 0.18) ** 2) / 0.8) * Math.sin(1.6 * w * tw + 0.2);
    const hf = clamp(0.50 + 0.50 * isoFactor, 0.50, 1.0);
    const x = env * jitter * (0.55 * Math.sin(1.2 * w * tw) + 0.38 * hf * Math.sin(3.0 * w * tw + 0.6) + 0.22 * hf * Math.sin(4.8 * w * tw + 1.0) + 0.55 * impulse);
    const y = env * jitter * (0.50 * Math.sin(1.3 * w * tw + 0.5) + 0.35 * hf * Math.sin(3.2 * w * tw + 0.3) + 0.20 * hf * Math.sin(5.0 * w * tw + 1.3) + 0.48 * impulse);
    return { x: clamp(x, -1.9, 1.9), y: clamp(y, -1.9, 1.9) };
  }

  // Kobe 1995 — Güçlü yakın fay yönelim darbesi
  if (style === "kobe") {
    const rise = clamp(t / 1.6, 0, 1);
    const decay = Math.exp(-t / Math.max(0.32 * duration + 4.0, 1));
    const env = rise * decay;
    const directivity = Math.exp(-((t - duration * 0.22) ** 2) / 1.2) * Math.sin(0.9 * w * tw + 0.8);
    const hf = clamp(0.46 + 0.54 * isoFactor, 0.46, 1.0);
    const x = env * jitter * (0.50 * Math.sin(1.05 * w * tw) + 0.32 * hf * Math.sin(2.6 * w * tw + 0.4) + 0.62 * directivity);
    const y = env * jitter * (0.48 * Math.sin(1.15 * w * tw + 0.6) + 0.30 * hf * Math.sin(2.8 * w * tw + 0.1) + 0.56 * directivity);
    return { x: clamp(x, -1.9, 1.9), y: clamp(y, -1.9, 1.9) };
  }

  // Chile 2010 — Çok uzun süreli, düşük frekanslı, çok fazlı (Mw 8.8)
  if (style === "chile") {
    const rise = clamp(t / 6.0, 0, 1);
    const decay = Math.exp(-t / Math.max(0.65 * duration + 12.0, 1));
    const env = rise * decay;
    const phaseA = Math.exp(-((t - duration * 0.15) ** 2) / 5.0) * Math.sin(0.65 * w * tw + 0.2);
    const phaseB = Math.exp(-((t - duration * 0.40) ** 2) / 8.0) * Math.sin(0.80 * w * tw + 1.0);
    const phaseC = Math.exp(-((t - duration * 0.70) ** 2) / 10.0) * Math.sin(0.55 * w * tw + 0.6);
    const hf = clamp(0.35 + 0.65 * isoFactor, 0.35, 1.0);
    const x = env * jitter * (0.42 * Math.sin(0.70 * w * tw) + 0.22 * hf * Math.sin(1.6 * w * tw + 0.5) + 0.35 * phaseA + 0.40 * phaseB + 0.25 * phaseC);
    const y = env * jitter * (0.40 * Math.sin(0.78 * w * tw + 0.8) + 0.20 * hf * Math.sin(1.8 * w * tw + 0.2) + 0.32 * phaseA + 0.38 * phaseB + 0.22 * phaseC);
    return { x: clamp(x, -1.7, 1.7), y: clamp(y, -1.7, 1.7) };
  }

  // Nepal 2015 — Uzun süreli, düşük frekanslı
  if (style === "nepal") {
    const rise = clamp(t / 4.5, 0, 1);
    const decay = Math.exp(-t / Math.max(0.58 * duration + 9.0, 1));
    const env = rise * decay;
    const pulse = Math.exp(-((t - duration * 0.30) ** 2) / 4.0) * Math.sin(0.75 * w * tw + 0.5);
    const hf = clamp(0.36 + 0.64 * isoFactor, 0.36, 1.0);
    const x = env * jitter * (0.48 * Math.sin(0.72 * w * tw) + 0.24 * hf * Math.sin(1.7 * w * tw + 0.4) + 0.42 * pulse);
    const y = env * jitter * (0.45 * Math.sin(0.82 * w * tw + 0.7) + 0.22 * hf * Math.sin(1.9 * w * tw + 0.1) + 0.38 * pulse);
    return { x: clamp(x, -1.6, 1.6), y: clamp(y, -1.6, 1.6) };
  }

  // Default: Sentetik
  const rise = clamp(t / 2.0, 0, 1);
  const decay = Math.exp(-t / Math.max(0.24 * duration + 5.0, 1));
  const env = rise * decay;
  const pulse1 = Math.exp(-((t - duration * 0.36) ** 2) / 2.2) * Math.sin(2.2 * w * tw + 0.2);
  const pulse2 = Math.exp(-((t - duration * 0.66) ** 2) / 2.6) * Math.sin(1.7 * w * tw + 1.0);
  const n1 = Math.sin(13.4 * t + 0.9) * Math.cos(7.8 * t + 0.4);
  const n2 = Math.cos(10.3 * t + 1.8) * Math.sin(6.6 * t + 1.0);
  const hf = clamp(0.40 + 0.60 * isoFactor, 0.40, 1.0);
  const pulseScale = clamp(0.72 + 0.28 * isoFactor, 0.72, 1.0);
  const x = env * jitter * (0.62 * Math.sin(w * tw) + 0.26 * hf * Math.sin(2.4 * w * tw + 0.8) + 0.14 * hf * n1 + 0.26 * pulseScale * pulse1 + 0.15 * pulseScale * pulse2);
  const y = env * jitter * (0.58 * Math.sin(1.12 * w * tw + 0.7) + 0.24 * hf * Math.sin(2.8 * w * tw + 0.2) + 0.18 * hf * n2 + 0.22 * pulseScale * pulse1 + 0.12 * pulseScale * pulse2);
  return { x: clamp(x, -1.6, 1.6), y: clamp(y, -1.6, 1.6) };
}

