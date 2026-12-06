import { GRAVITY } from "./records.js";

const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const initialMemory = () => ({ plastic: 0, energy: 0, peak: 0, damage: 0, deformation: 0, force: 0 });

// Kinematic-hardening return mapping with energy and excursion dependent
// deterioration. Reduce reloading stiffness near a damaged spring's origin.
// Freeze that reduction during the Newton solve so its tangent is consistent.
function trialSpring(input, spring, direction, old, next, options) {
  const k0 = spring.k[direction];
  const fy = spring.yield[direction];
  const dy = fy / k0;
  const damagedK = 1 - options.stiffnessLoss * old.damage;
  const damagedF = 1 - options.strengthLoss * old.damage;
  const pinch = 1 - options.pinching * old.damage * Math.exp(-Math.abs(old.deformation - old.plastic) / dy);
  const k = k0 * damagedK * pinch;
  const hardening = options.hardening * k0 / (1 - options.hardening);
  const trial = k * (input - old.plastic);
  const relative = trial - hardening * old.plastic;
  const excess = Math.max(0, Math.abs(relative) - fy * damagedF);
  const increment = excess / (k + hardening);
  next.plastic = old.plastic + Math.sign(relative) * increment;
  next.energy = old.energy + increment * fy * damagedF;
  next.peak = Math.max(old.peak, Math.abs(input));
  next.damage = clamp(Math.max(old.damage, (next.peak / dy - 1) / 12
    + next.energy / (35 * fy * dy)), 0, 1);
  next.deformation = input;
  next.force = k * (input - next.plastic);
  return excess > 0 ? k * hardening / (k + hardening) : k;
}

function inverse3(a, out) {
  const [a0, a1, a2, b0, b1, b2, c0, c1, c2] = a;
  const x = b1 * c2 - b2 * c1;
  const y = b2 * c0 - b0 * c2;
  const z = b0 * c1 - b1 * c0;
  const det = a0 * x + a1 * y + a2 * z;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-20) return false;
  out[0] = x / det; out[1] = (a2 * c1 - a1 * c2) / det; out[2] = (a1 * b2 - a2 * b1) / det;
  out[3] = y / det; out[4] = (a0 * c2 - a2 * c0) / det; out[5] = (a2 * b0 - a0 * b2) / det;
  out[6] = z / det; out[7] = (a1 * c0 - a0 * c1) / det; out[8] = (a0 * b1 - a1 * b0) / det;
  return true;
}

const maxAbs = vector => {
  let peak = 0;
  for (const value of vector) peak = Math.max(peak, Math.abs(value));
  return peak;
};

function multiplyAdd(matrix, input, offset, component) {
  return matrix[3 * component] * input[offset] + matrix[3 * component + 1] * input[offset + 1]
    + matrix[3 * component + 2] * input[offset + 2];
}

export class DiaphragmEngine {
  constructor(model, options = {}) {
    this.model = model;
    this.options = { hardening: 0.045, stiffnessLoss: 0.58, strengthLoss: 0.52, pinching: 0.48,
      collapseDrift: 0.08, ...options };
    this.count = model.stories.length;
    if (!this.count) throw new Error("The model needs at least one story.");
    const width = 3 * this.count;
    this.u = new Float64Array(width);
    this.v = new Float64Array(width);
    this.a = new Float64Array(width);
    this.mass = Float64Array.from(model.stories.flatMap(story => [story.mass, story.mass, story.inertia]));
    this.damping = new Float64Array(width);
    this.gravity = new Float64Array(this.count);
    this.mem = model.stories.map(story => story.members.map(() => [initialMemory(), initialMemory()]));
    this.trial = model.stories.map(story => story.members.map(() => [initialMemory(), initialMemory()]));
    this.blocks = Array.from({ length: this.count }, () => new Float64Array(9));
    this.coupled = Array.from({ length: this.count }, () => new Float64Array(9));
    this.force = new Float64Array(width);
    this.storyForce = new Float64Array(width);
    this.guess = new Float64Array(width);
    this.forward = new Float64Array(width);
    this.residual = new Float64Array(width);
    this.solution = new Float64Array(width);
    this.predU = new Float64Array(width);
    this.predV = new Float64Array(width);
    this.currentDrift = new Float64Array(this.count);
    this.peakDrift = new Float64Array(this.count);
    this.evaluation = { damage: 0, cracked: false, yielded: false };
    this.events = { firstYield: null, firstCrack: null, collapse: null };
    this.time = 0;
    this.peakRoof = 0;
    this.peakShear = 0;
    this.nonconverged = 0;
    this.collapsed = false;
    this.baseShear = 0;
    let carriedMass = 0;
    for (let i = this.count - 1; i >= 0; i--) {
      const story = model.stories[i];
      carriedMass += story.mass;
      this.gravity[i] = (model.pDelta === false ? 0 : carriedMass * GRAVITY / story.height);
    }
    const period = this.fundamentalPeriod();
    const damping = 2 * (model.damping ?? 0.05) * 2 * Math.PI / period;
    for (let i = 0; i < width; i++) this.damping[i] = this.mass[i] * damping;
  }

  evaluate(u) {
    this.force.fill(0);
    const evaluation = this.evaluation;
    evaluation.damage = 0;
    evaluation.cracked = false;
    evaluation.yielded = false;
    for (let i = 0; i < this.count; i++) {
      const story = this.model.stories[i];
      const offset = i * 3;
      const dx = u[offset] - (i ? u[offset - 3] : 0);
      const dy = u[offset + 1] - (i ? u[offset - 2] : 0);
      const theta = u[offset + 2] - (i ? u[offset - 1] : 0);
      const tangent = this.blocks[i];
      tangent.fill(0);
      let fx = -this.gravity[i] * dx, fy = -this.gravity[i] * dy, moment = 0, drift = 0;
      tangent[0] = tangent[4] = -this.gravity[i];
      for (let j = 0; j < story.members.length; j++) {
        const member = story.members[j];
        const x = dx + member.y * theta, y = dy - member.x * theta;
        drift = Math.max(drift, Math.hypot(x, y) / story.height);
        const old = this.mem[i][j], next = this.trial[i][j];
        const kx = trialSpring(x, member, 0, old[0], next[0], this.options);
        const ky = trialSpring(y, member, 1, old[1], next[1], this.options);
        fx += next[0].force;
        fy += next[1].force;
        moment += next[0].force * member.y - next[1].force * member.x;
        tangent[0] += kx;
        tangent[4] += ky;
        tangent[2] += kx * member.y;
        tangent[5] -= ky * member.x;
        tangent[8] += kx * member.y ** 2 + ky * member.x ** 2;
        evaluation.damage = Math.max(evaluation.damage, next[0].damage, next[1].damage);
        evaluation.yielded ||= next[0].energy > 0 || next[1].energy > 0;
        evaluation.cracked ||= next[0].peak * member.k[0] >= member.yield[0] * 0.55
          || next[1].peak * member.k[1] >= member.yield[1] * 0.55;
      }
      tangent[6] = tangent[2];
      tangent[7] = tangent[5];
      this.force[offset] += fx;
      this.force[offset + 1] += fy;
      this.force[offset + 2] += moment;
      if (i) {
        this.force[offset - 3] -= fx;
        this.force[offset - 2] -= fy;
        this.force[offset - 1] -= moment;
      }
      this.storyForce[offset] = fx;
      this.storyForce[offset + 1] = fy;
      this.storyForce[offset + 2] = moment;
      this.currentDrift[i] = drift;
    }
  }

  solve(rhs, massFactor, dampingFactor, out) {
    const block = new Float64Array(9);
    const inverse = new Float64Array(9);
    const vector = new Float64Array(3);
    const { blocks, coupled, forward } = this;
    for (let i = 0; i < this.count; i++) {
      const offset = i * 3;
      const lower = blocks[i];
      const above = blocks[i + 1];
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 3; col++) {
          const index = 3 * row + col;
          block[index] = lower[index] + (above?.[index] || 0);
          if (i) block[index] += lower[3 * row] * coupled[i - 1][col]
            + lower[3 * row + 1] * coupled[i - 1][3 + col]
            + lower[3 * row + 2] * coupled[i - 1][6 + col];
        }
        block[4 * row] += massFactor * this.mass[offset + row] + dampingFactor * this.damping[offset + row];
        vector[row] = rhs[offset + row] + (i ? multiplyAdd(lower, forward, offset - 3, row) : 0);
      }
      if (!inverse3(block, inverse)) return false;
      for (let row = 0; row < 3; row++) {
        forward[offset + row] = multiplyAdd(inverse, vector, 0, row);
        if (above) for (let col = 0; col < 3; col++) {
          coupled[i][3 * row + col] = -(inverse[3 * row] * above[col]
            + inverse[3 * row + 1] * above[3 + col] + inverse[3 * row + 2] * above[6 + col]);
        }
      }
    }
    for (let i = this.count - 1; i >= 0; i--) {
      for (let j = 0; j < 3; j++) {
        out[3 * i + j] = forward[3 * i + j]
          - (i + 1 < this.count ? multiplyAdd(coupled[i], out, 3 * (i + 1), j) : 0);
      }
    }
    return true;
  }

  fundamentalPeriod() {
    this.evaluate(this.u);
    const estimate = new Float64Array(this.u.length).fill(1);
    const rhs = new Float64Array(this.u.length);
    let lambda = 0;
    for (let iteration = 0; iteration < 28; iteration++) {
      for (let i = 0; i < rhs.length; i++) rhs[i] = this.mass[i] * estimate[i];
      if (!this.solve(rhs, 0, 0, this.solution)) return Infinity;
      const scale = maxAbs(this.solution);
      if (!(scale > 0)) return Infinity;
      lambda = 1 / scale;
      for (let i = 0; i < rhs.length; i++) estimate[i] = this.solution[i] / scale;
    }
    return 2 * Math.PI / Math.sqrt(lambda);
  }

  step(dt, ax, ay) {
    this.time += dt;
    if (this.collapsed) return;
    const accelFactor = 4 / (dt * dt), velocityFactor = 2 / dt;
    for (let i = 0; i < this.u.length; i++) {
      this.predU[i] = this.u[i] + dt * this.v[i] + 0.25 * dt * dt * this.a[i];
      this.predV[i] = this.v[i] + 0.5 * dt * this.a[i];
      this.guess[i] = this.predU[i];
    }
    let converged = false;
    for (let iteration = 0; iteration < 12; iteration++) {
      this.evaluate(this.guess);
      for (let i = 0; i < this.u.length; i++) {
        const du = this.guess[i] - this.predU[i];
        const ag = i % 3 === 0 ? ax : i % 3 === 1 ? ay : 0;
        this.residual[i] = -this.force[i] - this.mass[i] * (ag + accelFactor * du)
          - this.damping[i] * (this.predV[i] + velocityFactor * du);
      }
      if (maxAbs(this.residual) < 0.02) {
        converged = true;
        break;
      }
      if (!this.solve(this.residual, accelFactor, velocityFactor, this.solution)) break;
      for (let i = 0; i < this.u.length; i++) this.guess[i] += this.solution[i];
    }
    if (!converged) {
      this.nonconverged++;
      // Do not commit a failed Newton iterate as measured material damage.
      this.evaluate(this.u);
      return;
    }
    for (let i = 0; i < this.u.length; i++) {
      const du = this.guess[i] - this.predU[i];
      this.u[i] = this.guess[i];
      this.a[i] = accelFactor * du;
      this.v[i] = this.predV[i] + velocityFactor * du;
    }
    [this.mem, this.trial] = [this.trial, this.mem];
    for (let i = 0; i < this.count; i++) this.peakDrift[i] = Math.max(this.peakDrift[i], this.currentDrift[i]);
    this.baseShear = Math.hypot(this.storyForce[0], this.storyForce[1]);
    this.peakShear = Math.max(this.peakShear, this.baseShear);
    this.peakRoof = Math.max(this.peakRoof, Math.hypot(this.u.at(-3), this.u.at(-2)));
    if (this.evaluation.cracked) this.events.firstCrack ??= this.time;
    if (this.evaluation.yielded) this.events.firstYield ??= this.time;
    if (maxAbs(this.currentDrift) >= this.options.collapseDrift) {
      this.events.collapse = this.time;
      this.collapsed = true;
    }
  }

  getDamageState() {
    const memberDamage = this.mem.map(story => story.map(pair => Math.max(pair[0].damage, pair[1].damage)));
    return {
      time: this.time, u: Array.from(this.u), v: Array.from(this.v), a: Array.from(this.a),
      memberDamage, residualDrift: Array.from(this.currentDrift),
      stiffness: memberDamage.map(story => story.map(value => 1 - this.options.stiffnessLoss * value)),
      strength: memberDamage.map(story => story.map(value => 1 - this.options.strengthLoss * value)),
      energy: this.mem.reduce((sum, story) => sum + story.reduce((total, pair) => total + pair[0].energy + pair[1].energy, 0), 0),
      springs: structuredClone(this.mem), peakDrift: Array.from(this.peakDrift), peakRoof: this.peakRoof,
      peakShear: this.peakShear, baseShear: this.baseShear, events: { ...this.events },
      collapsed: this.collapsed, nonconverged: this.nonconverged,
    };
  }

  setDamageState(state) {
    if (state.u.length !== this.u.length || state.springs.length !== this.count
      || state.springs.some((story, i) => story.length !== this.mem[i].length)) {
      throw new Error("Damage state does not match the structural model.");
    }
    this.u.set(state.u); this.v.set(state.v); this.a.set(state.a);
    this.currentDrift.set(state.residualDrift);
    this.peakDrift.set(state.peakDrift);
    this.mem = structuredClone(state.springs);
    for (const key of ["time", "collapsed", "peakRoof", "peakShear", "baseShear", "nonconverged"]) this[key] = state[key];
    this.events = { ...state.events };
  }
}
