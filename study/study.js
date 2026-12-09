import { canonicalFrame, CASES } from "../engine/models.js";
import { mulberry32 } from "../engine/random.js";
import { download } from "../research/lab.js?v=sequence-playback-1";

const STORE = "aftershock-study-v1";
const [regular3, regular5, regular8, soft5, torsion5] = CASES;
const calibration = { stiffness: 0.3, yield: 0.44 };
// Pair one lower-demand and one flagged case per rotated condition.
const scenarios = [regular3, { ...regular5, pga: 1.5 }, soft5, { ...regular8, pga: 1 },
  { id: "soft-3", count: 3, variant: "soft", pga: 0.61 }, { ...torsion5, pga: 1 }];
const conditions = ["A", "B", "C"];
const descriptions = {
  A: "Watch the simulated building and answer from its motion.",
  B: "Use the timeline and damage view to see what persists after each shock.",
  C: "Compare the translucent ensemble outcomes and the simulated collapse probability.",
};
const usability = [
  "I would choose to use this interface often.",
  "The interface felt more complicated than it needed to be.",
  "I found the interface easy to operate.",
  "I would need help from someone with technical expertise to use it.",
  "The different functions worked together well.",
  "I noticed too many inconsistencies in how the interface worked.",
  "Most people could learn to use this interface quickly.",
  "I found it awkward to use.",
  "I felt confident while using it.",
  "I had to learn a lot before I could start using it.",
];

function getSaved() {
  try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; }
}

function shuffled(values, rng) {
  const list = [...values];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function schedule(seed) {
  const rng = mulberry32(seed);
  const offset = seed % 3;
  return shuffled(scenarios.map((scenario, i) => ({
    ...scenario, condition: conditions[(i + offset) % 3],
  })), rng);
}

const studyMarkup = `
<h3>AfterShock classroom study</h3>
<p>This activity compares three ways of showing simulated earthquake damage. Participation is voluntary. You may stop before submitting or erase the local copy at any time. The task concerns fictional buildings and has no effect on your course grade.</p>
<p>The app stores case answers, response times, and interface ratings on this device. It does not ask for names or contact details. Share an export with the organizer only if you choose to.</p>
<p>Continue only if the organizer has explained the activity and arranged any consent or assent your school requires.</p>
<div class="lab-actions"><button data-action="begin">I agree to participate</button><button data-action="stop">Leave study</button></div>`;

const completeMarkup = `
<h3>Study complete</h3>
<p>You can download your local responses. Share them only if you agreed to do so.</p>
<div class="lab-actions"><button data-action="json">Download JSON</button><button data-action="csv">Download CSV</button><button data-action="erase">Erase local responses</button></div>`;

export class SequenceStudy {
  constructor(lab) {
    this.lab = lab;
    const saved = getSaved();
    this.data = saved?.version === 1 ? saved : null;
  }

  open() {
    this.lab.open(canonicalFrame(3), { study: true });
    if (this.lab.dialog.open) this.consent();
  }

  hideSimulation(hidden) {
    this.lab.dialog.querySelector(".lab-body").hidden = hidden;
    this.lab.dialog.querySelector(".lab-timeline").hidden = hidden;
  }

  consent() {
    const panel = this.lab.ui.Study;
    this.hideSimulation(true);
    panel.innerHTML = studyMarkup;
    if (this.data) {
      panel.querySelector("[data-action=begin]").textContent = "Resume local study";
      const erase = Object.assign(document.createElement("button"), { textContent: "Erase local responses" });
      erase.onclick = () => this.eraseLocal();
      panel.querySelector(".lab-actions").append(erase);
    }
    panel.querySelector("[data-action=stop]").onclick = () => this.lab.dialog.close();
    panel.querySelector("[data-action=begin]").onclick = () => {
      if (!this.data) {
        const seed = crypto.getRandomValues(new Uint32Array(1))[0];
        this.data = { version: 1, participant: seed.toString(16).padStart(8, "0"), seed, responses: [], sus: null };
        this.persist();
      }
      this.next();
    };
  }

  persist() {
    try { localStorage.setItem(STORE, JSON.stringify(this.data)); }
    catch { /* The in-memory copy is still available for export. */ }
  }

  eraseLocal() {
    this.data = null;
    try { localStorage.removeItem(STORE); } catch { /* Storage is unavailable. */ }
    this.consent();
  }

  next() {
    const panel = this.lab.ui.Study;
    if (this.data.sus) { this.complete(); return; }
    const cases = schedule(this.data.seed);
    const index = this.data.responses.length;
    if (index >= cases.length) { this.usability(); return; }
    const current = cases[index];
    this.hideSimulation(false);
    this.lab.loadModel(canonicalFrame(current.count, current.variant, calibration));
    this.lab.setCondition(current.condition);
    panel.innerHTML = `
      <h3>Case ${index + 1} of ${cases.length}</h3><p>${descriptions[current.condition]}</p>
      <form id="studyResponse">
        <fieldset disabled>
          <label>Safe to re-enter in this simulated case?
            <select required name="answer"><option value="">Select</option><option value="yes">Yes</option><option value="no">No</option></select>
          </label>
          <label>Confidence
            <select required name="confidence"><option value="">Select</option><option value="1">1 · guessing</option>
            <option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5 · very confident</option></select>
          </label>
          <label>Which floor is most at risk? <select required name="floor"><option value="">Select</option></select></label>
          <button class="lab-primary">Save and continue</button>
        </fieldset>
      </form>`;
    const form = panel.querySelector("form");
    const shortcut = document.createElement("p");
    shortcut.setAttribute("role", "status");
    panel.append(shortcut);
    const floor = form.elements.floor;
    for (let i = 1; i <= current.count; i++) floor.add(new Option("Floor " + i, String(i)));
    const show = (run, ensemble) => {
      const measures = current.condition === "C" && ensemble && ensemble.collapse != null
        ? " · " + (ensemble.collapse * 100).toFixed(1) + "% of completed simulations reached the collapse threshold."
          + " Peak roof drift (16th / median / 84th): " + ensemble.roof.map(value => (100 * value).toFixed(2) + "%").join(" / ") : "";
      shortcut.textContent = "Play or scrub the scenario, then answer the three questions." + measures;
      if (current.condition === "B" || current.condition === "C") {
        const compare = Object.assign(document.createElement("button"), { type: "button", textContent: "Toggle stage comparison" });
        compare.onclick = () => {
          this.lab.ui.Mode.value = this.lab.ui.Mode.value === "compare" ? "orbit" : "compare";
          this.lab.setView();
        };
        shortcut.after(compare);
      }
      if (run.state.nonconverged) shortcut.textContent = "Some numerical steps failed. This case is saved but excluded from scored analysis.";
      const shownAt = performance.now();
      form.querySelector("fieldset").disabled = false;
      form.onsubmit = event => {
        event.preventDefault();
        const fields = new FormData(form);
        this.data.responses.push({
          case: current.id, condition: current.condition, answer: fields.get("answer") === "yes",
          confidence: Number(fields.get("confidence")), floor: Number(fields.get("floor")),
          modelAnswer: run.reentryHeuristic, modelFloor: run.worstFloor + 1,
          scored: run.state.nonconverged === 0, timeMs: Math.round(performance.now() - shownAt),
        });
        this.persist();
        this.next();
      };
    };
    this.lab.start(current.condition === "C", {
      synthetic: { key: "northridge_1994", pga: current.pga, duration: 8 },
      options: { count: 1, ratio: 0.65, gap: 3, settle: 8, angle: Math.PI / 6, mainScale: 1 },
      onReady: show,
    });
  }

  usability() {
    this.hideSimulation(true);
    const panel = this.lab.ui.Study;
    panel.innerHTML = "<h3>System Usability Scale (SUS)</h3><p>Rate the study interface from 1 (strongly disagree) to 5 (strongly agree). Items are paraphrased from John Brooke’s scale.</p>";
    const form = document.createElement("form");
    usability.forEach((item, index) => {
      const label = document.createElement("label");
      label.textContent = (index + 1) + ". " + item + " ";
      const select = Object.assign(document.createElement("select"), { name: String(index), required: true });
      select.add(new Option("Select", ""));
      for (let value = 1; value <= 5; value++) select.add(new Option(String(value), String(value)));
      label.append(select);
      form.append(label);
    });
    form.append(Object.assign(document.createElement("button"), { textContent: "Save questionnaire", className: "lab-primary" }));
    form.onsubmit = event => {
      event.preventDefault();
      const answers = [...new FormData(form).values()].map(Number);
      const score = answers.reduce((sum, value, index) => sum + (index % 2 === 0 ? value - 1 : 5 - value), 0) * 2.5;
      this.data.sus = { answers, score, instrument: "SUS paraphrased" };
      this.persist();
      this.complete();
    };
    panel.append(form);
  }

  complete() {
    const panel = this.lab.ui.Study;
    this.hideSimulation(true);
    panel.innerHTML = completeMarkup;
    panel.querySelector("[data-action=json]").onclick = () => download("aftershock-study.json", this.data);
    panel.querySelector("[data-action=csv]").onclick = () => {
      const headings = ["participant", "case", "condition", "answer", "confidence", "floor", "modelAnswer", "modelFloor", "scored", "timeMs", "sus"];
      const rows = this.data.responses.map(row => headings.map(key => key === "participant"
        ? this.data.participant : key === "sus" ? this.data.sus.score : row[key]).join(","));
      download("aftershock-study.csv", [headings.join(","), ...rows].join("\n") + "\n", "text/csv");
    };
    panel.querySelector("[data-action=erase]").onclick = () => this.eraseLocal();
  }
}
