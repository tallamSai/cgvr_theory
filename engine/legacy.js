const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function integrateDirection(u, v, a, m, cDiag, storyK, ag, dt, uCap = 6) {
  const n = u.length;
  const vCap = uCap * 8.0;
  const aCap = uCap * 120.0;

  const beta = 0.25;
  const gamma = 0.5;
  const a0 = 1 / (beta * dt * dt);
  const a1 = gamma / (beta * dt);
  const a2 = 1 / (beta * dt);
  const a3 = 1 / (2 * beta) - 1;
  const a4 = gamma / beta - 1;
  const a5 = (dt / 2) * (gamma / beta - 2);

  // K_eff diyagonal ve alt/üst diyagonal: K + a0*M + a1*C
  // K tridiagonal olduğundan K_eff de tridiagonal kalır (M ve C diyagonal)
  const diag = new Float64Array(n);    // ana diyagonal
  const lower = new Float64Array(n);   // alt diyagonal (lower[i] = K_eff[i][i-1])
  const upper = new Float64Array(n);   // üst diyagonal (upper[i] = K_eff[i][i+1])
  const rhs = new Float64Array(n);     // sağ taraf vektörü

  // Efektif yük vektörü: F_eff = -M*ag + M*(a0*u + a2*v + a3*a) + C*(a1*u + a4*v + a5*a)
  // K_eff * u_new = F_eff çözülür; rhs zaten toplam efektif kuvvettir.
  for (let i = 0; i < n; i += 1) {
    const kAbove = i < n - 1 ? storyK[i + 1] : 0;
    diag[i] = storyK[i] + kAbove + a0 * m[i] + a1 * cDiag[i];
    if (i > 0) lower[i] = -storyK[i];
    if (i < n - 1) upper[i] = -kAbove;

    rhs[i] =
      -m[i] * ag +
      m[i] * (a0 * u[i] + a2 * v[i] + a3 * a[i]) +
      cDiag[i] * (a1 * u[i] + a4 * v[i] + a5 * a[i]);
  }

  // Thomas algoritması ile tridiagonal sistemi çöz: diag*x = rhs
  // Forward sweep. The first pivot needs the same degenerate-pivot guard as
  // the loop below: a zero diag[0] would otherwise seed the whole sweep with
  // Infinity/NaN and silently poison every story displacement.
  const cp = new Float64Array(n);
  const dp = new Float64Array(n);
  if (Math.abs(diag[0]) < 1e-30) {
    cp[0] = 0;
    dp[0] = 0;
  } else {
    cp[0] = upper[0] / diag[0];
    dp[0] = rhs[0] / diag[0];
  }
  for (let i = 1; i < n; i += 1) {
    const denom = diag[i] - lower[i] * cp[i - 1];
    if (Math.abs(denom) < 1e-30) {
      cp[i] = 0;
      dp[i] = 0;
    } else {
      cp[i] = i < n - 1 ? upper[i] / denom : 0;
      dp[i] = (rhs[i] - lower[i] * dp[i - 1]) / denom;
    }
  }

  // Back substitution → u_new
  const uNew = new Float64Array(n);
  uNew[n - 1] = dp[n - 1];
  for (let i = n - 2; i >= 0; i -= 1) {
    uNew[i] = dp[i] - cp[i] * uNew[i + 1];
  }

  // İvme ve hız güncelleme (Newmark formülleri)
  for (let i = 0; i < n; i += 1) {
    const du = uNew[i] - u[i];
    const aNew = a0 * du - a2 * v[i] - a3 * a[i];
    const vNew = v[i] + dt * ((1 - gamma) * a[i] + gamma * aNew);

    a[i] = clamp(Number.isFinite(aNew) ? aNew : 0, -aCap, aCap);
    v[i] = clamp(Number.isFinite(vNew) ? vNew : 0, -vCap, vCap);
    u[i] = clamp(Number.isFinite(uNew[i]) ? uNew[i] : 0, -uCap, uCap);
  }
}

export function memberInteractionRatio(member, M, V, N, reinforcementRatio) {
  const cap = member.capacity;

  // TS 500 – kolonlarda eksenel basınç kesme kapasitesini artırır
  // Vcr = 0.65 * fctd * bw * d * (1 + gamma_n * Nd / (Ac * fctd))
  // gamma_n = 0.07 (basınç için)
  let Vcap = cap.V;
  if (member.type === "column" && cap.fctd && cap.Ac && N > 0) {
    const gammaN = 0.07;
    const Nd = Math.max(N, 0);
    const fctdPa = cap.fctd * 1e6;
    const axialBoost = 1 + gammaN * Nd / Math.max(cap.Ac * fctdPa, 1);
    Vcap = cap.V * clamp(axialBoost, 1.0, 1.60); // maks %60 artırım sınırı
  }

  const v = Math.abs(V) / Vcap;

  if (member.type === "column") {
    const nRatio = clamp(N / cap.N, -0.15, 1.5);

    /* ── 4 noktalı P-M etkileşim diyagramı ──
       Donatı oranına bağlı dengeli eksenel yük noktası ve moment artırımı.
       Noktalar:
         P0 (n=0)      → mCapScale = 1.00  (saf eğilme)
         P1 (n=nBal)   → mCapScale = mPeak (dengeli — max moment)
         P2 (n=1.0)    → mCapScale ≈ 0.0   (saf basınç)
         P3 (n<0)      → mCapScale düşer    (çekme bölgesi)
    */
    const rho = cap.Ac > 0 ? clamp((reinforcementRatio || 1.5) / 100, 0.005, 0.04) : 0.015;
    const nBal = clamp(0.30 + 0.25 * rho / 0.02, 0.30, 0.45); // dengeli nokta: ρ arttıkça yukarı kayar
    const mPeak = clamp(1.0 + 0.50 * rho / 0.02, 1.10, 1.40);  // max moment artırımı

    let mCapScale;
    if (nRatio < 0) {
      // Çekme bölgesi: moment kapasitesi hızla düşer
      mCapScale = Math.max(1.0 + nRatio * 5.0, 0.05);
    } else if (nRatio <= nBal) {
      // Saf eğilme → dengeli: parabolik artış
      const t = nRatio / nBal;
      mCapScale = 1.0 + (mPeak - 1.0) * (2 * t - t * t); // parabolik interpolasyon
    } else if (nRatio <= 1.0) {
      // Dengeli → saf basınç: parabolik azalış
      const t = (nRatio - nBal) / (1.0 - nBal);
      mCapScale = mPeak * (1.0 - t * t); // parabolik düşüş
    } else {
      // Compression overload (n > 1.0): practically no moment capacity left.
      mCapScale = 0.03;
    }

    const mAdj = Math.abs(M) / (cap.M * Math.max(mCapScale, 0.03));
    return Math.max(mAdj, v * 0.85);
  }

  const m = Math.abs(M) / cap.M;
  return Math.max(m, v * 0.85);
}

export function accumulateLegacyDamage(member, ratio, dt, rate) {
  member.instRatio = ratio;
  member.damage += Math.max(0, ratio - 1) * dt * rate;
}

export function memberIntegrity(members, failureDamage) {
  return members.length ? members.reduce((sum, member) =>
    sum + (member.failed ? 0 : clamp(1 - 0.70 * (member.damage / failureDamage) ** 2, 0.05, 1)), 0)
    / members.length : 1;
}

export function columnDemandRatio(col, dx, dy, height, axial, rho, foundationStress) {
  const Iy = (col.b * col.h ** 3) / 12;
  const Iz = (col.h * col.b ** 3) / 12;
  const colLen = col.len || height;
  const colKx = (12 * col.E * Iz * 0.70) / colLen ** 3;
  const colKy = (12 * col.E * Iy * 0.70) / colLen ** 3;
  const VcolX = colKx * dx;
  const VcolY = colKy * dy;
  const Vcol = Math.hypot(VcolX, VcolY);
  const Mcol = Vcol * colLen * 0.5;

  const rawRatio = memberInteractionRatio(col, Mcol, Vcol, axial, rho);
  return rawRatio * foundationStress;
}

export function beamDemandRatio(beam, dx, dy, columnKx, columnKy, beamCount, spanEq, rho, foundationStress) {
  const totalColV = Math.hypot(columnKx * dx, columnKy * dy);
  const Vbeam = (0.30 * totalColV) / Math.max(beamCount, 1);
  const Mbeam = Vbeam * spanEq * 0.5;

  const rawRatio = memberInteractionRatio(beam, Mbeam, Vbeam, 0, rho);
  return rawRatio * foundationStress;
}

export function wallDemandRatio(wall, dx, dy, drift, height) {
  const wallI = (wall.thickness * wall.length ** 3) / 12;
  const hw_lw = height / Math.max(wall.length, 0.3);
  const shearFlex = 1 / (1 + 3.6 * hw_lw * hw_lw);
  const wallKi = (12 * wall.E * wallI * 0.50 * shearFlex) / height ** 3;
  // In-plane drift: a wall resists along the axis its length runs on.
  const wallDrift = wall.orientation === "x" ? dx : dy;
  const Vwall = wallKi * wallDrift;
  const shearRatio = Math.abs(Vwall) / wall.capacity.V;
  const driftRatio = drift / wall.capacity.driftYield;

  return 0.55 * shearRatio + 0.45 * driftRatio;
}
