import { modelFromApp } from "../engine/models.js";
import { parseSeed } from "../engine/random.js";
import { parseRecord } from "../engine/records.js";
import { buildSequence, damageBin, DAMAGE_STATES, syntheticMotion } from "../engine/sequences.js";
import { SequenceView, sampleAt } from "./view.js";

const percent = value => value == null ? "unavailable" : (value * 100).toFixed(2) + "%";
const band = values => values.map(percent).join(" / ");
const fileParsed = async (file, settings) => parseRecord(await file.text(), { ...settings, name: file.name });
const markup = `
<div class="lab-layout">
  <header class="lab-head">
    <h2>Sequence Lab</h2>
    <button id="labClose" type="button">Close</button>
  </header>
  <div id="labStudy" class="lab-study" hidden></div>
  <div class="lab-body">
    <aside class="lab-tools">
      <h3>Ground motion</h3>
      <p id="labModel"></p>
      <details id="labFiles">
        <summary>Local motion files</summary>
        <label>Mainshock and optional alternative files <input id="labMain" type="file" multiple accept=".at2,.csv,.txt"></label>
        <label>Aftershock file <input id="labAfter" type="file" accept=".at2,.csv,.txt"></label>
        <label>CSV acceleration units <select id="labUnits"><option value="g">g</option><option value="m/s2">m/s²</option><option value="cm/s2">cm/s²</option></select></label>
        <label>One-column sampling interval (s) <input id="labDt" type="number" value="0.02" min="0.001" max="1" step="0.001"></label>
        <label><input id="labBaseline" type="checkbox" checked> Remove linear acceleration trend</label>
      </details>
      <label>PGA multiplier <input id="labPga" type="number" value="1" min="0.05" max="5" step="0.05"></label>
      <label>Aftershocks <input id="labCount" type="number" value="1" min="1" max="5" step="1"></label>
      <label>Copied aftershock amplitude (%) <input id="labRatio" type="number" value="65" min="1" max="200"></label>
      <label>Quiet gap (s) <input id="labGap" type="number" value="3" min="0" max="60" step="0.5"></label>
      <label>Aftershock onset delay (s) <input id="labDelay" type="number" value="0" min="0" max="20" step="0.25"></label>
      <label>Ensemble runs <input id="labRuns" type="number" value="30" min="10" max="200" step="1"></label>
      <div class="lab-actions"><button id="labRun" class="lab-primary">Run sequence</button><button id="labEnsemble">Run ensemble</button><button id="labCancel" disabled>Cancel</button></div>
      <progress id="labProgress" class="lab-progress" max="1" value="0" aria-label="Simulation progress"></progress>
      <p id="labStatus" role="status"></p>
      <div id="labResults"></div>
      <button id="labExport" disabled>Export results</button>
      <details id="labViewSettings">
        <summary>Section, stereo, and feedback</summary>
        <label><input type="checkbox" data-detailed-numbers-toggle> Show detailed numbers</label>
        <label>Clip plane <select id="labClip"><option value="none">Off</option><option value="x">Through X</option><option value="z">Through Y</option><option value="floor">Horizontal</option><option value="free">Free plane</option></select></label>
        <label>Plane offset (m) <input id="labOffset" type="range" min="-12" max="29" step="0.1" value="0"></label>
        <label>Plane heading <input id="labAngle" type="range" min="0" max="360" value="35"></label>
        <label>Plane tilt <input id="labTilt" type="range" min="-90" max="90" value="0"></label>
        <label>Eye spacing (mm) <input id="labIpd" type="range" min="45" max="85" value="64"></label>
        <label>Convergence distance (m) <input id="labFocus" type="range" min="1" max="40" value="10"></label>
      <label>Split stereo lens correction <input id="labBarrel" type="range" min="0" max="0.35" step="0.01" value="0"></label>
        <label><input id="labLod" type="checkbox"> Simplified frame geometry</label>
        <label><input id="labShake" type="checkbox"> Ground-acceleration camera shake</label>
        <label><input id="labAudio" type="checkbox"> Synthesized rumble</label>
        <label><input id="labVibrate" type="checkbox"> Phone vibration</label>
        <div class="lab-actions"><button id="labGyro">Toggle phone gyro</button><button id="labMetrics">Export performance</button></div>
      </details>
    </aside>
    <div class="lab-stage">
      <canvas id="labCanvas" tabindex="0" aria-label="Interactive deformed structural model"></canvas>
      <nav class="lab-stage-nav" aria-label="Model views">
        <select id="labMode" aria-label="View mode">
          <option value="orbit">3D orbit</option><option value="plan">Plan slice</option><option value="compare">Compare stages</option>
          <option value="inspection">Walk-through</option><option value="anaglyph">Red–cyan stereo</option><option value="stereo">Split stereo</option>
        </select>
        <select id="labFloor" aria-label="Floor"></select>
        <button id="labGhost" aria-pressed="true">Ghosts</button><button id="labField" aria-pressed="true">Damage</button>
      </nav>
      <div class="lab-comparison" id="labComparison" hidden><span>Before</span><span>After mainshock</span><span>After aftershock</span></div>
      <p class="lab-legend" id="labLegend">Damage index<small class="detailed-number"> · 0 to 1</small><span></span></p>
      <pre id="labPerf" hidden></pre>
      <section id="labInspect" class="lab-inspection" hidden>
        <p>Click the view for mouse-look. Move with WASD, press F for the flashlight, or drag to look without pointer lock.</p>
        <div class="lab-actions"><button id="labForward">Step forward</button><button id="labFlash">Flashlight</button></div>
        <p id="labPick">Select a member to see its damage index.</p>
        <label><input type="checkbox" id="labReviewed"> Mark this floor as reviewed</label>
      </section>
    </div>
  </div>
  <div class="lab-timeline">
    <div class="lab-actions"><button id="labPlay" disabled>Play</button><output id="labTime">0.00 s</output>
      <label>Deformation scale <input id="labScale" type="range" min="1" max="50" value="12"><output id="labScaleLabel">12×</output></label>
    </div>
    <input id="labScrub" type="range" min="0" max="0" step="0.02" value="0" aria-label="Sequence time">
    <div class="lab-events" id="labMarkers"></div>
    <p id="labDrift" class="detailed-number"></p>
  </div>
</div>`;

export function download(name, value, mime = "application/json") {
  const blob = new Blob([mime === "application/json" ? JSON.stringify(value, null, 2) : value], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class SequenceLab {
  constructor(app) {
    this.app = app;
    this.dialog = Object.assign(document.createElement("dialog"), { id: "sequenceLab" });
    this.dialog.innerHTML = markup;
    document.body.append(this.dialog);
    this.ui = Object.fromEntries([...this.dialog.querySelectorAll("[id]")].map(element => [element.id.slice(3), element]));
    this.bind();
  }

  bind() {
    const ui = this.ui;
    const change = (keys, fn) => keys.forEach(key => ui[key].addEventListener("input", fn));
    ui.Close.onclick = () => this.dialog.close();
    this.dialog.addEventListener("close", () => this.close());
    ui.Run.onclick = () => void this.start(false);
    ui.Ensemble.onclick = () => void this.start(true);
    ui.Cancel.onclick = () => this.cancel("Cancelled. Completed nominal results remain available.");
    change(["Scrub", "Scale", "Ghost", "Field"], () => this.update());
    for (const key of ["Ghost", "Field"]) ui[key].onclick = () => {
      ui[key].ariaPressed = ui[key].ariaPressed === "true" ? "false" : "true";
      this.view.frameMetrics.length = 0;
      this.update();
    };
    change(["Clip", "Offset", "Angle", "Tilt"], () => this.view.section(ui.Clip.value, +ui.Offset.value, +ui.Angle.value * Math.PI / 180, +ui.Tilt.value * Math.PI / 180));
    change(["Mode", "Floor"], () => this.setView());
    change(["Ipd", "Focus", "Barrel", "Lod", "Shake"], () => {
      this.view.ipd = +ui.Ipd.value / 1000;
      this.view.camera.focus = +ui.Focus.value;
      this.view.barrel = +ui.Barrel.value;
      this.view.lod = ui.Lod.checked;
      this.view.frameMetrics.length = 0;
      this.view.shake = ui.Shake.checked;
      this.update();
    });
    ui.Flash.onclick = () => { this.view.flashlight = !this.view.flashlight; };
    ui.Forward.onclick = () => { this.view.camera.translateZ(-0.4); };
    ui.Reviewed.onchange = () => this.reviewed.set(+ui.Floor.value, ui.Reviewed.checked);
    ui.Play.onclick = () => this.play();
    ui.Export.onclick = () => download("aftershock-sequence.json", { ...this.input, nominal: this.nominal, ensemble: this.ensemble });
    ui.Metrics.onclick = () => download("aftershock-performance.json", this.metrics());
    ui.Gyro.onclick = async () => {
      if (this.view.gyro) {
        this.view.gyro = false;
        this.setView();
        ui.Status.textContent = "Mouse and touch controls restored.";
      } else {
        try { ui.Status.textContent = await this.view.enableGyro() ? "Phone orientation enabled." : "Phone orientation unavailable."; }
        catch { ui.Status.textContent = "Phone orientation permission was unavailable."; }
      }
    };
    ui.Audio.onchange = () => {
      if (ui.Audio.checked && window.AudioContext) {
        this.audio ??= new AudioContext();
        if (!this.rumble) {
          const oscillator = this.audio.createOscillator();
          oscillator.type = "sine";
          oscillator.frequency.value = 44;
          this.rumble = this.audio.createGain();
          this.rumble.gain.value = 0;
          oscillator.connect(this.rumble).connect(this.audio.destination);
          oscillator.start();
        }
        void this.audio.resume();
      } else if (this.rumble) this.rumble.gain.value = 0;
    };
    this.dialog.addEventListener("keydown", event => {
      if (event.code === "KeyP" && !event.target.matches("input, select")) ui.Perf.hidden = !ui.Perf.hidden;
    });
  }

  open(model, { study = false } = {}) {
    if (this.dialog.open) return;
    if (this.app.sim.running && !this.app.sim.paused) {
      this.app.setStatus("Pause or finish the current test before opening Sequence Lab.");
      return;
    }
    const ui = this.ui;
    this.app.researchActive = true;
    this.study = study;
    this.dialog.querySelector(".lab-body").hidden = false;
    this.dialog.querySelector(".lab-timeline").hidden = false;
    this.dialog.showModal();
    try { this.loadModel(model || modelFromApp(this.app)); }
    catch (error) { this.dialog.close(); this.app.setStatus(error.message); return; }
    ui.Status.textContent = "Ready";
    ui.Study.hidden = !study;
    if (!study) this.resetCondition();
  }

  loadModel(model) {
    this.view?.dispose();
    this.nominal = null;
    this.ensemble = null;
    this.elapsed = null;
    this.reviewed = new Map();
    this.model = model;
    this.labels = model.floorLabels || model.stories.map((_, story) => String(story + 1));
    const ui = this.ui;
    ui.Model.textContent = model.stories.length + " floors";
    ui.Model.append(detailedText(" · seed " + this.app.seedInput.value));
    const extent = Math.ceil(Math.max(model.width, model.depth, model.stories.reduce((sum, story) => sum + story.height, 0)));
    ui.Offset.min = -extent;
    ui.Offset.max = extent;
    ui.Offset.value = 0;
    ui.Mode.value = "orbit";
    ui.Floor.replaceChildren(...this.labels.map((label, i) => new Option("Floor " + label, String(i))));
    ui.Scrub.value = ui.Scrub.max = 0;
    ui.Markers.replaceChildren();
    ui.Results.replaceChildren();
    ui.Export.disabled = ui.Play.disabled = true;
    ui.Ghost.ariaPressed = ui.Field.ariaPressed = "true";
    this.view = new SequenceView(ui.Canvas, model, member => {
      ui.Pick.textContent = member.kind + (member.id ? " " + member.id : "") + " · Floor " + this.labels[member.floor]
        + (member.vertical ? " · " + DAMAGE_STATES[damageBin(member.severity, false)]
          : " · Visual element");
      if (member.vertical) ui.Pick.append(detailedText(" · Damage " + member.severity.toFixed(2)));
    });
    this.view.onMetrics = (render, memory) => {
      if (ui.Perf.hidden) return;
      const stats = this.metrics();
      ui.Perf.textContent = stats.fps.toFixed(1) + " fps · " + stats.meanMs.toFixed(1) + " ms"
        + "\n" + render.calls + " draws · " + render.triangles + " triangles"
        + "\n" + memory.geometries + " geometries · " + memory.textures + " textures"
        + " · " + (stats.estimatedGraphicsBytes / 1048576).toFixed(2) + " MiB estimated"
        + "\nWorker: " + (this.elapsed == null ? "–" : this.elapsed.toFixed(0) + " ms");
    };
    ui.Lod.checked = ui.Shake.checked = false;
    ui.Clip.value = "none";
    ui.Perf.hidden = true;
    this.setView();
  }

  close() {
    this.cancel("");
    this.play(false);
    this.view?.dispose();
    this.view = null;
    this.app.researchActive = false;
    this.rumble?.gain.setTargetAtTime(0, this.audio.currentTime, 0.02);
    if (this.audio?.state === "running") void this.audio.suspend();
    this.ui.Audio.checked = false;
  }

  cancel(message) {
    this.generation = (this.generation ?? 0) + 1;
    this.worker?.terminate();
    this.worker = null;
    this.ui.Cancel.disabled = true;
    this.ui.Run.disabled = this.ui.Ensemble.disabled = false;
    if (message) this.ui.Status.textContent = message;
  }

  async start(ensemble, studyInput) {
    this.cancel("");
    const generation = this.generation;
    this.play(false);
    const ui = this.ui;
    ui.Run.disabled = ui.Ensemble.disabled = true;
    ui.Cancel.disabled = false;
    ui.Status.textContent = "Preparing motion inputs…";
    ui.Progress.value = 0;
    try {
      const synthetic = studyInput?.synthetic || {
        key: this.app.params.quakeRecord, period: this.app.params.quakeT,
        pga: Math.min(1.4, this.app.params.pga || 0.38), duration: 12,
      };
      const options = {
        synthetic, dt: 0.02, count: Math.trunc(Math.max(1, Math.min(5, +ui.Count.value || 1))),
        ratio: Math.max(0.01, Math.min(2, +ui.Ratio.value / 100 || 0.65)), gap: Math.max(0, Math.min(60, +ui.Gap.value)),
        delay: Math.max(0, Math.min(20, +ui.Delay.value)),
        mainScale: Math.max(0.05, Math.min(5, +ui.Pga.value || 1)) * (this.model.motionFactor ?? 1),
        angle: (this.app.params.quakeDir ?? 15) * Math.PI / 180, ...studyInput?.options,
      };
      const records = { dt: +ui.Dt.value, units: ui.Units.value, correct: ui.Baseline.checked };
      const files = studyInput ? [] : Array.from(ui.Main.files);
      const motions = files.length ? await Promise.all(files.map(file => fileParsed(file, records))) : [syntheticMotion(synthetic)];
      if (!studyInput && ui.After.files[0]) options.aftershock = await fileParsed(ui.After.files[0], records);
      if (generation !== this.generation) return;
      options.copied = !options.aftershock;
      const sequence = buildSequence(motions[0], options.aftershock, options);
      const count = ensemble ? Math.trunc(Math.max(10, Math.min(200, +ui.Runs.value || 30))) : 0;
      const seed = parseSeed(this.app.seedInput.value);
      this.input = {
        seed, options, sources: motions.map(motion => motion.name), count,
        traceColumns: ["time_s", "roof_x_m", "roof_y_m", "base_shear_N", "ground_acceleration_m_s2", "roof_rotation_rad"],
        notice: "Pre-design education only. Do not use these simulated results for building access, retrofit, or engineering decisions.",
      };
      this.ensemble = null;
      this.worker = new Worker(new URL("../workers/sequence-worker.js", import.meta.url), { type: "module" });
      ui.Status.textContent = "Calculating the sequence…";
      this.worker.onmessage = ({ data }) => {
        if (generation !== this.generation) return;
        try {
          if (data.kind === "nominal") {
            this.showNominal(data.nominal);
            if (count) ui.Status.textContent = "Comparing the runs. Press Play to preview the first result.";
            studyInput?.onNominal?.(data.nominal);
          } else if (data.kind === "progress") {
            ui.Progress.value = data.complete / data.total;
            ui.Status.textContent = data.complete + " of " + data.total + " runs complete";
          } else if (data.kind === "done") {
            this.ensemble = data.ensemble;
            this.elapsed = data.elapsed;
            ui.Progress.value = 1;
            this.showResults();
            this.update();
            this.cancel(count ? "Ensemble ready." : "Sequence ready.");
            if (!this.study && !this.playing && +ui.Scrub.value === 0
              && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
              this.play(true);
            }
            studyInput?.onReady?.(this.nominal, this.ensemble);
          } else {
            this.cancel(data.message || "The simulation could not finish. Try running it again.");
          }
        } catch (error) {
          this.cancel("Could not display the results. " + error.message);
        }
      };
      this.worker.onerror = event => {
        if (generation !== this.generation) return;
        event.preventDefault();
        this.cancel("Could not load the simulation. Make sure the local server is running, then refresh and try again.");
      };
      this.worker.onmessageerror = () => {
        if (generation === this.generation) this.cancel("Could not read the results. Try running the test again.");
      };
      this.worker.postMessage({ model: this.model, motions, sequence, options, count, seed });
    } catch (error) {
      if (generation === this.generation) this.cancel(error.message);
    }
  }

  showNominal(nominal) {
    this.nominal = nominal;
    const ui = this.ui;
    ui.Scrub.max = nominal.duration;
    ui.Scrub.value = 0;
    ui.Play.disabled = ui.Export.disabled = false;
    ui.Markers.replaceChildren(...nominal.events.map(event => {
      const button = Object.assign(document.createElement("button"), { textContent: event.label + " · " + event.start.toFixed(1) + " s" });
      button.title = event.motion + " · " + event.pga.toFixed(3) + " g";
      button.onclick = () => { ui.Scrub.value = event.end; this.update(); };
      return button;
    }));
    this.view.comparison = [nominal.samples[0], sampleAt(nominal.samples, nominal.firstState.time), nominal.samples.at(-1)];
    this.showResults();
    this.update();
  }

  showResults() {
    if (!this.nominal || this.study) return;
    const { nominal: run, ensemble } = this;
    const { firstCrack, firstYield, collapse } = run.state.events;
    const row = (text, detailed = false) => Object.assign(document.createElement("p"), {
      textContent: text, className: detailed ? "detailed-number" : "",
    });
    const damage = row("Damage state: " + run.damageState);
    damage.append(detailedText(" · Peak roof drift: " + percent(run.roofDrift)));
    const lines = [
      damage,
      row("Worst residual drift: " + percent(run.maxResidual) + " · Hysteretic energy: " + (run.state.energy / 1000).toFixed(1) + " kJ", true),
      row("Energy through mainshock and quiet gap: " + (run.firstState.energy / 1000).toFixed(1) + " kJ", true),
      row("Re-entry heuristic for this simulated case: " + (run.state.nonconverged ? "unavailable (numerical errors)" : run.reentryHeuristic ? "lower concern" : "flagged")),
      row("First crack / yield / collapse: " + [firstCrack, firstYield, collapse]
        .map(time => time == null ? "–" : time.toFixed(2) + " s").join(" / ")),
    ];
    if (ensemble) {
      lines.push(row("Simulated collapse: " + percent(ensemble.collapse) + " · " + ensemble.invalid + " excluded for numerical failures"),
        row("Roof drift · 16th / median / 84th: " + band(ensemble.roof), true), ...ensemble.states.map(([name, p]) => row(name + " · " + percent(p))),
        row("Peak drift by floor · 16th / median / 84th", true), ...ensemble.stories.map((values, i) => row(this.labels[i] + " · " + band(values), true)),
        row("Damage exceedance by mainshock PGA · IDA-lite"), fragilityChart(ensemble.fragility));
    }
    this.ui.Results.replaceChildren(...lines);
  }

  setView() {
    const ui = this.ui;
    const mode = ui.Mode.value;
    const floor = +ui.Floor.value;
    if (mode === "inspection" && this.view.mode !== "inspection" && this.nominal && +ui.Scrub.value === 0) {
      ui.Scrub.value = this.nominal.duration;
    }
    this.view.setMode(mode, floor);
    this.view.frameMetrics.length = 0;
    if (mode === "plan") this.view.section("floor", this.view.levels[floor + 1] - 0.34, 0);
    else this.view.section(ui.Clip.value, +ui.Offset.value, +ui.Angle.value * Math.PI / 180, +ui.Tilt.value * Math.PI / 180);
    ui.Inspect.hidden = mode !== "inspection";
    ui.Comparison.hidden = mode !== "compare";
    ui.Reviewed.checked = this.reviewed.get(floor) ?? false;
    this.update();
  }

  update() {
    const ui = this.ui;
    const time = +ui.Scrub.value;
    this.view.scale = +ui.Scale.value;
    this.view.field = ui.Field.ariaPressed === "true";
    ui.ScaleLabel.textContent = ui.Scale.value + "×";
    ui.Legend.hidden = !this.view.field || this.view.mode === "inspection";
    ui.Time.textContent = time.toFixed(2) + " s";
    const snapshot = this.nominal ? sampleAt(this.nominal.samples, time, true) : this.view.current;
    const ghosts = ui.Ghost.ariaPressed === "true" ? this.ensemble?.ghosts.map(samples => sampleAt(samples, time, true)) : [];
    this.view.update(snapshot, ghosts);
    if (this.nominal) {
      const floor = +ui.Floor.value;
      const index = 3 * floor;
      const u = snapshot.u;
      const drift = Math.hypot(u[index] - (u[index - 3] || 0), u[index + 1] - (u[index - 2] || 0)) / this.model.stories[floor].height;
      const residual = this.nominal.maxResidual == null ? null : this.nominal.state.residualDrift[floor];
      ui.Drift.textContent = this.study && this.condition === "A" ? "" : "Floor " + this.labels[floor] + " · current centre drift " + percent(drift)
        + " · final residual drift " + percent(residual);
    }
    if (this.rumble && this.audio.state === "running") this.rumble.gain.setTargetAtTime(
      ui.Audio.checked && this.playing ? Math.min(0.055, Math.abs(snapshot.ag || 0) * 0.006) : 0, this.audio.currentTime, 0.06);
    if (ui.Vibrate.checked && this.playing && Math.abs(snapshot.ag || 0) > 1 && performance.now() - (this.vibration || 0) > 260) {
      this.vibration = performance.now();
      navigator.vibrate?.(55);
    }
  }

  play(enabled = !this.playing) {
    this.playing = enabled && !!this.nominal;
    this.ui.Play.textContent = this.playing ? "Pause" : "Play";
    cancelAnimationFrame(this.playFrame);
    if (!this.playing) { if (this.rumble) this.rumble.gain.value = 0; return; }
    const ui = this.ui;
    const startTime = +ui.Scrub.value >= +ui.Scrub.max ? 0 : +ui.Scrub.value;
    const start = performance.now();
    const frame = now => {
      const time = startTime + (now - start) / 1000;
      ui.Scrub.value = Math.min(time, +ui.Scrub.max);
      this.update();
      if (time < +ui.Scrub.max) this.playFrame = requestAnimationFrame(frame);
      else this.play(false);
    };
    this.playFrame = requestAnimationFrame(frame);
  }

  metrics() {
    const frames = this.view.frameMetrics.slice(-240);
    const meanMs = frames.reduce((sum, frame) => sum + frame.ms, 0) / Math.max(1, frames.length);
    const mode = this.view.mode;
    const gl = this.view.renderer.getContext();
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    return { mode, lod: !!this.view.lod, ghostCount: this.ui.Ghost.ariaPressed === "true" ? this.ensemble?.ghosts.length || 0 : 0,
      fps: meanMs ? 1000 / meanMs : 0, meanMs, frames, elapsedWorkerMs: this.elapsed,
      dimensions: [this.view.width, this.view.height], pixelRatio: this.view.renderer.getPixelRatio(),
      renderer: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
      estimatedGraphicsBytes: this.view.estimatedGraphicsBytes() };
  }

  resetCondition() {
    this.condition = null;
    for (const key of ["Run", "Ensemble", "Files", "Export", "Ghost", "Field", "Mode", "Floor", "ViewSettings", "Markers"]) this.ui[key].hidden = false;
    for (const key of ["Pga", "Count", "Ratio", "Gap", "Delay", "Runs"]) this.ui[key].closest("label").hidden = false;
  }

  setCondition(condition) {
    this.condition = condition;
    const ui = this.ui;
    for (const key of ["Run", "Ensemble", "Files", "Export", "Ghost", "Field", "Mode", "Floor", "ViewSettings"]) ui[key].hidden = true;
    for (const key of ["Pga", "Count", "Ratio", "Gap", "Delay", "Runs"]) ui[key].closest("label").hidden = true;
    ui.Markers.hidden = condition === "A";
    ui.Ghost.ariaPressed = condition === "C" ? "true" : "false";
    ui.Field.ariaPressed = condition === "A" ? "false" : "true";
    this.update();
  }
}

function detailedText(text) {
  return Object.assign(document.createElement("span"), { className: "detailed-number", textContent: text });
}

function fragilityChart(rows) {
  const SVG = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 230 147");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Four simulated damage state exceedance curves as mainshock PGA increases");
  const maxPga = Math.max(0.001, ...rows.map(row => row.pga));
  for (const [i, color] of ["#c2d3e9", "#83ccff", "#52d6a2", "#ffcc70"].entries()) {
    const points = rows.filter(row => row.valid).map(row => (20 + row.pga / maxPga * 202) + "," + (94 - 82 * row.exceedance[i]));
    const line = document.createElementNS(SVG, "polyline");
    const title = document.createElementNS(SVG, "title");
    title.textContent = DAMAGE_STATES[i + 1] + " or worse";
    line.setAttribute("points", points.join(" "));
    line.setAttribute("stroke", color); line.setAttribute("fill", "none"); line.setAttribute("stroke-width", "2");
    line.append(title);
    svg.append(line);
    const legend = document.createElementNS(SVG, "text");
    legend.setAttribute("x", i % 2 ? "124" : "20");
    legend.setAttribute("y", i < 2 ? "127" : "142");
    legend.setAttribute("fill", color);
    legend.setAttribute("font-size", "10");
    legend.textContent = DAMAGE_STATES[i + 1] + " or worse";
    svg.append(legend);
  }
  for (const [x, y, label] of [[4, 15, "1"], [4, 94, "0"], [20, 111, "0 g"], [185, 111, maxPga.toFixed(2) + " g"]]) {
    const text = document.createElementNS(SVG, "text");
    text.setAttribute("x", x); text.setAttribute("y", y); text.setAttribute("fill", "#d3e2eb");
    text.setAttribute("font-size", "10"); text.textContent = label;
    svg.append(text);
  }
  return svg;
}
