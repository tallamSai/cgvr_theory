/**
 * AfterShock - 3D earthquake simulation & structural assessment for architects.
 * Creative Computational Architecture - Caglar Celik Architects (CCA)
 * MIT License - see LICENSE.
 */

import * as THREE from "https://esm.sh/three@0.161.0";
import { OrbitControls } from "https://esm.sh/three@0.161.0/examples/jsm/controls/OrbitControls.js";

import { integrateDirection, columnDemandRatio, beamDemandRatio, wallDemandRatio, accumulateLegacyDamage, memberIntegrity } from "./engine/legacy.js";
import { EARTHQUAKE_RECORDS, sampleRecordWave } from "./engine/synthetic.js";
import { mulberry32, parseSeed } from "./engine/random.js";
import { SequenceLab } from "./research/lab.js?v=sequence-playback-1";
import { SequenceStudy } from "./study/study.js?v=sequence-playback-1";

const G = 9.81;
const LEGACY_STEP = 1 / 240;
const DEFAULT_DEAD_LOAD_KN_M2 = 8.0;
const DEFAULT_LIVE_LOAD_KN_M2 = 2.0;
const LIVE_LOAD_COMBO_FACTOR = 0.30;

/* Arias intensity (m/s) at which a loose, saturated ZD-class deposit is taken
   to reach liquefaction triggering; scaled by Vs30 for looser or denser sites.
   This is a calibration anchor, not a derived value: it is set so that a
   near-field Mw 7.7 record triggers a ZE site roughly 8 s into the strong-motion
   phase. Screening only -- see the liquefaction block in evaluateDamage() for
   the site data a real triggering assessment would require. */
const LIQUEFACTION_ARIAS_THRESHOLD = 19.0;

/* ── TBDY-2018 Zemin Sınıfı Sistemi ──
   Vs30 (m/s) → Zemin Sınıfı → FS kısa periyot amplifikasyon katsayısı
   TBDY-2018 Tablo 3.3 (DD-2, 475 yıl dönüş periyodu, SS~0.75 referans) */
const TBDY_SOIL_CLASS = [
  { cls: "ZA", vs30Min: 800, vs30Max: 9999, FS: 0.80, F1: 0.80, dampingAdd: -0.008, label: "Hard rock" },
  { cls: "ZB", vs30Min: 360, vs30Max: 800,  FS: 0.90, F1: 0.90, dampingAdd: -0.003, label: "Rock" },
  { cls: "ZC", vs30Min: 180, vs30Max: 360,  FS: 1.30, F1: 1.50, dampingAdd: 0.005,  label: "Stiff soil" },
  { cls: "ZD", vs30Min: 90,  vs30Max: 180,  FS: 1.60, F1: 2.40, dampingAdd: 0.012,  label: "Soft soil" },
  { cls: "ZE", vs30Min: 0,   vs30Max: 90,   FS: 2.40, F1: 4.20, dampingAdd: 0.018,  label: "Very soft soil" },
];

function getTBDYSoilClass(vs30) {
  for (const sc of TBDY_SOIL_CLASS) {
    if (vs30 >= sc.vs30Min && vs30 < sc.vs30Max) return sc;
  }
  return TBDY_SOIL_CLASS[2]; // varsayılan ZC
}

const SOIL_PRESETS = {
  soft: { name: "Soft soil (ZD)", qAllow: 120, vs30: 180, amp: 1.60, dampingAdd: 0.012 },
  medium: { name: "Medium soil (ZC)", qAllow: 220, vs30: 360, amp: 1.30, dampingAdd: 0.005 },
  rock: { name: "Rock (ZB)", qAllow: 450, vs30: 760, amp: 0.90, dampingAdd: -0.003 },
  liquefaction: { name: "Liquefaction-prone soil (ZE)", qAllow: 80, vs30: 120, amp: 2.40, dampingAdd: 0.018, liquefactionProne: true },
};

const PROXIMITY_KM = {
  near: 10,
  medium: 30,
  far: 70,
};

const FOUNDATION_MODELS = {
  isolated: { name: "Isolated footings", kFactor: 0.82, dampingAdd: 0.0, rocking: 1.0, contactRatio: 0.40, autoPgaFactor: 1.04 },
  raft: { name: "Raft foundation", kFactor: 0.95, dampingAdd: 0.008, rocking: 0.78, contactRatio: 1.00, autoPgaFactor: 0.94 },
  pile: { name: "Pile foundation", kFactor: 1.05, dampingAdd: 0.014, rocking: 0.62, contactRatio: 0.64, autoPgaFactor: 0.88 },
};

const ISOLATOR_MODELS = {
  none: { name: "No isolator", kFactor: 1.0, pgaFactor: 1.0, dampingAdd: 0.0, periodShift: 0.0 },
  lrb: { name: "LRB", kFactor: 0.62, pgaFactor: 0.70, dampingAdd: 0.10, periodShift: 1.40 },
  fps: { name: "FPS", kFactor: 0.56, pgaFactor: 0.64, dampingAdd: 0.13, periodShift: 1.80 },
  hdrb: { name: "HDRB", kFactor: 0.70, pgaFactor: 0.76, dampingAdd: 0.08, periodShift: 1.10 },
};

const DEFECT_PRESETS = {
  none: {
    stirrupFault: "normal",
    concreteVariance: "uniform",
    segregationLevel: "none",
    rebarDeficit: "none",
    cutGroundColumns: 0,
  },
  siteMedium: {
    stirrupFault: "fault1",
    concreteVariance: "moderate",
    segregationLevel: "medium",
    rebarDeficit: "medium",
    cutGroundColumns: 0,
  },
  siteCritical: {
    stirrupFault: "fault2",
    concreteVariance: "high",
    segregationLevel: "medium",
    rebarDeficit: "high",
    cutGroundColumns: 1,
  },
  collapseRisk: {
    stirrupFault: "fault3",
    concreteVariance: "high",
    segregationLevel: "high",
    rebarDeficit: "high",
    cutGroundColumns: 2,
  },
};

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const withoutReading = text => text.replace(/\s*\([^)]*(?:=|ratio:|stiffness ratio|(?:drift|damage:)\s+\d)[^)]*\)/gi, "");
const wallRatioSummary = text => text.replace(/^X:.*\(([^()]*)\)$/, "$1");
const readingMarkup = (full, compact) => full === compact ? full
  : `<span class="detailed-number">${full}</span><span class="compact-number">${compact}</span>`;
const key2 = (ix, iy) => `${ix}_${iy}`;
const splitKey2 = (k) => {
  const [ix, iy] = String(k).split("_").map((n) => Number.parseInt(n, 10));
  return { ix: Number.isFinite(ix) ? ix : 0, iy: Number.isFinite(iy) ? iy : 0 };
};

class AfterShock {
  constructor() {
    this.appEl = document.getElementById("app");
    this.workspaceEl = document.getElementById("workspace");
    this.leftPanelEl = document.getElementById("leftPanel");
    this.rightPanelEl = document.getElementById("rightPanel");
    this.seedInput = document.getElementById("simulationSeed");
    this.seedInput.value = parseSeed(new URLSearchParams(location.search).get("seed"));
    this.seedInput.addEventListener("change", () => {
      const url = new URL(location.href);
      this.seedInput.value = parseSeed(this.seedInput.value);
      url.searchParams.set("seed", this.seedInput.value);
      history.replaceState(null, "", url);
    });
    this.randomVisual = mulberry32(parseSeed(this.seedInput.value) ^ 0x13b4a9d7);
    this.randomDebris = mulberry32(parseSeed(this.seedInput.value) ^ 0x537a06e1);
    this.randomLayout = mulberry32(parseSeed(this.seedInput.value));
    this.canvas = document.getElementById("scene");
    this.planCanvas = document.getElementById("planCanvas");
    this.quakeTint = document.getElementById("quakeTint");

    this.ui = {
      startOverlayBtn: document.getElementById("startOverlayBtn"),
      view3dBtn: document.getElementById("view3dBtn"),
      viewPlanBtn: document.getElementById("viewPlanBtn"),
      renderDarkBtn: document.getElementById("renderDarkBtn"),       // eski (kaldırıldı)
      renderLightBtn: document.getElementById("renderLightBtn"),
      renderHiddenBtn: document.getElementById("renderHiddenBtn"),
      renderArcticBtn: document.getElementById("renderArcticBtn"),
      renderModeSelect: document.getElementById("renderModeSelect"), // Faz 5: Dropdown
      tbWaves: document.getElementById("tbWaves"),                   // Faz 5: Toolbar toggle
      tbGround: document.getElementById("tbGround"),
      tbWireframe: document.getElementById("tbWireframe"),
      leftPanelToggle: document.getElementById("leftPanelToggle"),
      rightPanelToggle: document.getElementById("rightPanelToggle"),
      toggleLeftPanelBtn: document.getElementById("toggleLeftPanelBtn"),
      toggleRightPanelBtn: document.getElementById("toggleRightPanelBtn"),
      floors: document.getElementById("floors"),
      basements: document.getElementById("basements"),
      storyHeight: document.getElementById("storyHeight"),
      groundFloorHeight: document.getElementById("groundFloorHeight"),
      buildingPreset: document.getElementById("buildingPreset"),
      presetDescLine: document.getElementById("presetDescLine"),
      spansX: document.getElementById("spansX"),
      spansY: document.getElementById("spansY"),
      axisInfoLine: document.getElementById("axisInfoLine"),
      colB: document.getElementById("colB"),
      colH: document.getElementById("colH"),
      beamB: document.getElementById("beamB"),
      beamH: document.getElementById("beamH"),
      fck: document.getElementById("fck"),
      fy: document.getElementById("fy"),
      rho: document.getElementById("rho"),
      deadLoad: document.getElementById("deadLoad"),
      liveLoad: document.getElementById("liveLoad"),
      wallThickness: document.getElementById("wallThickness"),
      wallCount: document.getElementById("wallCount"),
      wallOrientation: document.getElementById("wallOrientation"),
      autoBasementWalls: document.getElementById("autoBasementWalls"),
      toggleSelectModeBtn: document.getElementById("toggleSelectModeBtn"),
      clearWallSelectionBtn: document.getElementById("clearWallSelectionBtn"),
      wallSelectionLine: document.getElementById("wallSelectionLine"),
      useCore: document.getElementById("useCore"),
      coreSizeX: document.getElementById("coreSizeX"),
      coreSizeY: document.getElementById("coreSizeY"),
      slabType: document.getElementById("slabType"),
      useBalcony: document.getElementById("useBalcony"),
      balconyDepth: document.getElementById("balconyDepth"),
      balconySide: document.getElementById("balconySide"),
      soilPreset: document.getElementById("soilPreset"),
      soilAllow: document.getElementById("soilAllow"),
      soilVs: document.getElementById("soilVs"),
      foundationType: document.getElementById("foundationType"),
      isolatorType: document.getElementById("isolatorType"),
      isolatorPeriod: document.getElementById("isolatorPeriod"),
      isolatorDamping: document.getElementById("isolatorDamping"),
      isolatorLine: document.getElementById("isolatorLine"),
      soilPresetLine: document.getElementById("soilPresetLine"),
      soilLine: document.getElementById("soilLine"),
      autoQuake: document.getElementById("autoQuake"),
      magnitude: document.getElementById("magnitude"),
      proximity: document.getElementById("proximity"),
      autoCalcBtn: document.getElementById("autoCalcBtn"),
      autoLine: document.getElementById("autoLine"),
      pga: document.getElementById("pga"),
      quakeT: document.getElementById("quakeT"),
      damping: document.getElementById("damping"),
      duration: document.getElementById("duration"),
      quakeRecord: document.getElementById("quakeRecord"),
      quakeRecordLine: document.getElementById("quakeRecordLine"),
      quakeDir: document.getElementById("quakeDir"),
      quakeDirLine: document.getElementById("quakeDirLine"),
      defectPreset: document.getElementById("defectPreset"),
      stirrupFault: document.getElementById("stirrupFault"),
      concreteVariance: document.getElementById("concreteVariance"),
      segregationLevel: document.getElementById("segregationLevel"),
      rebarDeficit: document.getElementById("rebarDeficit"),
      cutGroundColumns: document.getElementById("cutGroundColumns"),
      defectLine: document.getElementById("defectLine"),
      planEditMode: document.getElementById("planEditMode"),
      planModeLine: document.getElementById("planModeLine"),
      selectedColumnLine: document.getElementById("selectedColumnLine"),
      singleColB: document.getElementById("singleColB"),
      singleColH: document.getElementById("singleColH"),
      singleColDx: document.getElementById("singleColDx"),
      singleColDz: document.getElementById("singleColDz"),
      singleColRot: document.getElementById("singleColRot"),
      singleWallOrientation: document.getElementById("singleWallOrientation"),
      applyColEditBtn: document.getElementById("applyColEditBtn"),
      resetColEditBtn: document.getElementById("resetColEditBtn"),
      clearBeamOverridesBtn: document.getElementById("clearBeamOverridesBtn"),
      layerFoundation: document.getElementById("layerFoundation"),
      layerFrame: document.getElementById("layerFrame"),
      layerEdges: document.getElementById("layerEdges"),
      wireframeMode: document.getElementById("wireframeMode"),
      layerShearWalls: document.getElementById("layerShearWalls"),
      layerRebar: document.getElementById("layerRebar"),
      layerSlabs: document.getElementById("layerSlabs"),
      layerRoof: document.getElementById("layerRoof"),
      layerWalls: document.getElementById("layerWalls"),
      layerWindows: document.getElementById("layerWindows"),
      layerBalconies: document.getElementById("layerBalconies"),
      layerGround: document.getElementById("layerGround"), // Faz 4
      buildBtn: document.getElementById("buildBtn"),
      startBtn: document.getElementById("startBtn"),
      pauseBtn: document.getElementById("pauseBtn"),
      resetBtn: document.getElementById("resetBtn"),
      quickTestBtn: document.getElementById("quickTestBtn"),
      status: document.getElementById("status"),
      architectLine: document.getElementById("architectLine"),
      perfLine: document.getElementById("perfLine"),
      weakLine: document.getElementById("weakLine"),
      weakReasonLine: document.getElementById("weakReasonLine"),
      damageLine: document.getElementById("damageLine"),
      safetyLine: document.getElementById("safetyLine"),
      driftLine: document.getElementById("driftLine"),
      failedLine: document.getElementById("failedLine"),
      torsionLine: document.getElementById("torsionLine"),
      softStoryLine: document.getElementById("softStoryLine"),
      wallRatioLine: document.getElementById("wallRatioLine"),
      timeLine: document.getElementById("timeLine"),
      liveTime: document.getElementById("liveTime"),
      liveDisp: document.getElementById("liveDisp"),
      liveDrift: document.getElementById("liveDrift"),
      liveShear: document.getElementById("liveShear"),
      liveAcc: document.getElementById("liveAcc"),
      liveWave: document.getElementById("liveWave"),
      liveResonance: document.getElementById("liveResonance"),
      liveState: document.getElementById("liveState"),
      hudTime: document.getElementById("hudTime"),
      hudDisp: document.getElementById("hudDisp"),
      hudDrift: document.getElementById("hudDrift"),
      hudShear: document.getElementById("hudShear"),
      hudAcc: document.getElementById("hudAcc"),
      hudWave: document.getElementById("hudWave"),
      hudResonance: document.getElementById("hudResonance"),
      hudWeak: document.getElementById("hudWeak"),
      hudTorsion: document.getElementById("hudTorsion"),
      hudSoftStory: document.getElementById("hudSoftStory"),
      hudWallRatio: document.getElementById("hudWallRatio"),
      hudState: document.getElementById("hudState"),
      hudPerf: document.getElementById("hudPerf"),
      hudSafety: document.getElementById("hudSafety"),
      capacityChart: document.getElementById("capacityChart"),
      curveState: document.getElementById("curveState"),
      reportOverlay: document.getElementById("resultReport"),
      reportBody: document.getElementById("reportBody"),
      reportCloseBtn: document.getElementById("reportCloseBtn"),
      helpBtn: document.getElementById("helpBtn"),
      helpOverlay: document.getElementById("helpOverlay"),
      helpCloseBtn: document.getElementById("helpCloseBtn"),
      structureModeBtn: document.getElementById("structureModeBtn"),
      // Quick Bar (3D sahne içi)
      sceneTestBtn: document.getElementById("sceneTestBtn"),
      sceneQuakeSelect: document.getElementById("sceneQuakeSelect"),
      sceneAnimModeBtn: document.getElementById("sceneAnimModeBtn"),
    };

    this.chartCtx = this.ui.capacityChart.getContext("2d");
    this.planCtx = this.planCanvas.getContext("2d");

    this.selectionMode = false;
    this.planEditMode = "wall";
    this.structureMode = false;
    this.renderMode = "light";
    this.mainViewMode = "3d";
    this.leftPanelOpen = false;
    this.rightPanelOpen = false;
    this.visualTime = 0;
    this.manualWallColumns = new Set();
    this.activeWallColumns = new Set();
    this.columnOverrides = new Map();
    this.columnWallOrientation = new Map();
    this.disabledBeams = new Set();
    this.selectedColumnKey = null;
    this.planHitPoints = [];
    this.planBeamHits = [];
    this.planMap = null;
    this.planGumball = null;
    this.planDragState = null;
    this.planDragConsumed = false;
    this.groundCutColumns = new Set();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#101822");

    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.055;
    this.isOrbiting = false;
    this.controls.addEventListener("start", () => {
      this.isOrbiting = true;
    });
    this.controls.addEventListener("end", () => {
      requestAnimationFrame(() => {
        this.isOrbiting = false;
      });
    });

    this.raycaster = new THREE.Raycaster();
    this.pointerNdc = new THREE.Vector2();

    this.clock = new THREE.Clock();

    this.buildingRoot = new THREE.Group();
    this.scene.add(this.buildingRoot);

    this.foundationGroup = new THREE.Group();
    this.isolationGroup = new THREE.Group();
    this.frameGroup = new THREE.Group();
    this.wallGroup = new THREE.Group();
    this.rebarGroup = new THREE.Group();
    this.slabGroup = new THREE.Group();
    this.roofGroup = new THREE.Group();
    this.envelopeGroup = new THREE.Group();
    this.windowGroup = new THREE.Group();
    this.balconyGroup = new THREE.Group();
    this.terrainGroup = new THREE.Group();

    this.buildingRoot.add(this.foundationGroup);
    this.buildingRoot.add(this.isolationGroup);
    this.buildingRoot.add(this.frameGroup);
    this.buildingRoot.add(this.wallGroup);
    this.buildingRoot.add(this.rebarGroup);
    this.buildingRoot.add(this.slabGroup);
    this.buildingRoot.add(this.roofGroup);
    this.buildingRoot.add(this.envelopeGroup);
    this.buildingRoot.add(this.windowGroup);
    this.buildingRoot.add(this.balconyGroup);
    this.buildingRoot.add(this.terrainGroup);

    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.cyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 16);
    this.yAxis = new THREE.Vector3(0, 1, 0);

    this.rebarMaterial = new THREE.LineBasicMaterial({ color: 0xc8102e, transparent: true, opacity: 0.95 });
    this.surfaceMeshes = [];
    this.edgeLines = [];
    this.groundMesh = null;
    this.groundGrid = null;

    this.params = null;

    this.columns = [];
    this.beams = [];
    this.walls = [];
    this.nodes = [];
    this.slabs = [];
    this.slabBodies = [];
    this.looseBodies = [];
    this.floorAttachments = [];
    this.waveLabels = [];
    this.damageLabels = []; // Faz 3: Hasar popup etiketleri
    this.dust = null;

    // Canlı kesit canvas (sağ alt)
    this.liveCrossSectionCanvas = document.getElementById("liveCrossSection");
    this.liveCrossSectionCtx = this.liveCrossSectionCanvas?.getContext("2d") || null;

    this.storyColumns = [];
    this.storyBeams = [];
    this.storyWalls = [];

    this.sim = {
      running: false,
      paused: false,
      time: 0,
      dt: 1 / 240,
      duration: 0,
      globalCollapse: false,
      collapseStartTime: null,
      maxDrift: 0,
      maxDemandRatio: 0,
      failedMembers: 0,
      failedWalls: 0,
      uX: [],
      vX: [],
      aX: [],
      uY: [],
      vY: [],
      aY: [],
      mass: [],
      cX: [],
      cY: [],
      baseColKX: [],
      baseColKY: [],
      baseWallKX: [],
      baseWallKY: [],
      colKX: [],
      colKY: [],
      wallKX: [],
      wallKY: [],
      storyKX: [],
      storyKY: [],
      axialPerColumn: [],
      Kx: [],
      Ky: [],
      foundationDemandKPa: 0,
      foundationUtilization: 0,
      foundationRocking: 1,
      foundationStiffnessFactor: 1,
      lastAgX: 0,
      lastAgY: 0,
      maxAg: 0,
      lastRoofDisp: 0,
      maxRoofDisp: 0,
      lastBaseShear: 0,
      maxBaseShear: 0,
      lastStepDrift: 0,
      tintLevel: 0,
      ariasIntensity: 0,
      liquefactionIndex: 0,
      liquefied: false,
      soilBlueLevel: 0,
      responseState: "Elastic",
      responseTrace: [],
      groundTrace: [],
      lastInstantDemand: 0,
      lastRoofSignalCm: 0,
      traceSampleDt: 1 / 90,
      lastTraceSampleTime: -1,
      architectVerdict: "Standby",
      fragilityIndex: 1,
      defectSummary: "Standard construction",
      // Faz 6: Olay kaydı ve kat bazında veri
      eventLog: [],
      storyMaxDrift: [],
      storyDamageState: [],
      curve: {
        yieldDisp: 0.1,
        yieldShear: 1000,
        ultimateDisp: 0.2,
        ultimateShear: 1200,
      },
      weakAxis: "-",
      weakReason: "-",
      resonanceText: "-",
      torsionText: "-",
      torsionEccentricity: 0,
      softStoryText: "-",
      softStoryIndex: -1,
      wallAreaRatioX: 0,
      wallAreaRatioY: 0,
      wallRatioText: "-",
      periodX: 0,
      periodY: 0,
      periodDir: 0,
      maxOmega: 12,
      isolationPgaFactor: 1,
      isolationText: "Isolator off",
      // Faz 1: Plastik geçiş ve pushover güncelleme
      plasticTransitionShown: false,
      plasticTransitionTime: null,
      plasticFlashTimer: 0,
      lastPushoverUpdate: 0,
    };

    this.rootTilt = { x: 0, z: 0 };
    this.visualScale = 30;
    this.animMode = "exaggerated"; // "exaggerated" (abartılı, varsayılan) veya "realistic" (gerçek ~1:1)
    this.fixedQuakeDir = new THREE.Vector3(0.965, 0, 0.262).normalize();
    this.currentWaveLabel = "-";
    this.updateTimers = { hud: 0, chart: 0, quake: 0, grid: 0 };

    this.setupScene();
    this.setupCollapsibleSections();
    this.bindUI();
    this.syncSelectedColumnEditor();
    this.setPlanEditMode(this.ui.planEditMode?.value || "wall", false);
    this.hideHelpOverlay();
    this.updateStructureModeButton();
    this.setRenderMode("dark", false);
    this.setQuakeDirectionFromInput(false);
    this.setPanelVisibility("left", this.leftPanelOpen);
    this.setPanelVisibility("right", this.rightPanelOpen);
    this.setMainViewMode(this.mainViewMode);
    this.syncSoilPreset(false);
    this.updateIsolatorLinePreview();
    this.applyDefectPreset(false);
    this.syncQuakeRecordPreset(false, false);
    this.updateDefectLinePreview(false);
    this.syncAutoUIState();
    this.applyAutoQuakeFromInputs(false);
    this.onResize();
    try { this.buildModel(); } catch(e) { console.error('[BUILDMODEL ERROR]', e.message, e.stack); }
    try { this.animate(); } catch(e) { console.error('[ANIMATE INIT ERROR]', e.message, e.stack); }

    // Debug hook for plan interaction diagnostics and advanced local tweaking.
    window.__lab = this;
  }

  setupScene() {
    const hemi = new THREE.HemisphereLight(0x9ac5ff, 0x22384a, 0.88);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffffff, 0.9);
    sun.position.set(34, 40, 24);
    this.scene.add(sun);

    const fill = new THREE.DirectionalLight(0x79b6ff, 0.22);
    fill.position.set(-20, 14, -26);
    this.scene.add(fill);

    // Faz 2: Fog — sadece uzak mesafede etkili, yapıyı etkilemez
    this.scene.fog = new THREE.Fog(0x10151d, 80, 220);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(520, 520),
      new THREE.MeshStandardMaterial({
        color: 0x6f5a45,
        transparent: true,
        opacity: 0.18,
        roughness: 0.98,
        metalness: 0.01,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    ground.renderOrder = -1;
    this.scene.add(ground);
    this.groundMesh = ground;

    this.setupDynamicGroundGrid();

    // --- Faz 4: Opak zemin yüzeyi (toprak rengi, bodrum görebilelecek kadar şeffaf) ---
    const groundSurface = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.MeshStandardMaterial({
        color: 0x8B7355,        // Toprak rengi
        transparent: true,
        opacity: 0.72,
        roughness: 0.95,
        metalness: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    groundSurface.rotation.x = -Math.PI / 2;
    groundSurface.position.y = -0.01; // Ground mesh'in hemen üstünde
    groundSurface.renderOrder = 0;
    groundSurface.visible = false; // Varsayılan: kapalı
    this.scene.add(groundSurface);
    this.groundSurface = groundSurface;

    this.setupQuakeDirectionViz();
    this.setupDustEffect();
    this.setupWaveCrossSection();
    this.setupLiquefactionWater();
    this.setupBrandLabel();
  }

  setupBrandLabel() {
    // Branding artık HTML overlay olarak ekranda gösteriliyor (#brandLabel in index.html)
    // 3D zemin labeli kaldırıldı
    this.brandLabel = null;
  }

  updateBrandLabelPosition() {
    // Artık HTML overlay — 3D pozisyon güncellemeye gerek yok
  }

  // Dalga kesiti — binadan 30m uzakta, 5 paralel çizgi (ribbon efekti), dalga tipi etiketleri
  setupWaveCrossSection() {
    const segCount = 512;
    const sliceWidth = 2000;
    const offsets = [-0.12, -0.06, 0, 0.06, 0.12];
    const yOffsets = [0.03, 0.015, 0, 0.015, 0.03];
    const opacities = [0.45, 0.55, 0.82, 0.55, 0.45];
    const lines = [];

    for (let li = 0; li < offsets.length; li++) {
      const positions = new Float32Array(segCount * 3);
      const colors = new Float32Array(segCount * 3);
      for (let i = 0; i < segCount; i++) {
        const t = (i / (segCount - 1)) - 0.5;
        positions[i * 3 + 0] = t * sliceWidth;
        positions[i * 3 + 1] = 0;
        positions[i * 3 + 2] = 0;
        colors[i * 3 + 0] = 0.36;
        colors[i * 3 + 1] = 0.72;
        colors[i * 3 + 2] = 1.0;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      geo.getAttribute("position").setUsage(THREE.DynamicDrawUsage);
      geo.getAttribute("color").setUsage(THREE.DynamicDrawUsage);
      const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: opacities[li], linewidth: 1, depthWrite: false });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 10;
      line.visible = false;
      this.scene.add(line);
      lines.push({ line, geo, positions, colors, crossOffset: offsets[li], yOffset: yOffsets[li] });
    }

    // Dalga tipi etiketleri
    const crossTokens = this.T();
    const labelDefs = [
      { text: "P-wave", color: crossTokens.ink },
      { text: "S-wave", color: crossTokens.muted },
      { text: "Rayleigh wave", color: crossTokens.muted },
    ];
    const waveLabels = [];
    for (const ld of labelDefs) {
      const sprite = this.createDamageLabelSprite(ld.text, ld.color);
      if (sprite) {
        sprite.scale.set(4.5, 1.0, 1);
        sprite.visible = false;
        sprite.renderOrder = 11;
        this.scene.add(sprite);
        waveLabels.push({ sprite, ...ld, offset: 0 });
      }
    }

    this.waveCrossSection = { lines, segCount, sliceWidth, waveLabels };
  }

  updateWaveCrossSection() {
    if (!this.waveCrossSection) return;
    const wcs = this.waveCrossSection;
    const running = this.sim.running && !this.sim.paused;

    // Tüm çizgi ve etiketlerin visibility'sini ayarla
    for (const ln of wcs.lines) ln.line.visible = running;
    for (const wl of wcs.waveLabels) wl.sprite.visible = running;
    if (!running) return;

    const dir = this.fixedQuakeDir || new THREE.Vector3(0.965, 0, 0.262);
    const demand = clamp(this.sim.lastInstantDemand / 1.1, 0, 1.2);
    const t = this.visualTime;
    const phase = t * 5.4;
    const amp = 1.8 + 3.5 * demand;
    const isLight = this.renderMode !== "dark";
    const waveTokens = this.T();
    const troughCol = waveTokens.waveTroughColor;
    const crestCol = waveTokens.waveCrestColor;

    const offset = 30;
    const perpX = dir.x;
    const perpZ = dir.z;
    const baseX = -dir.z * offset;
    const baseZ = dir.x * offset;

    for (const ln of wcs.lines) {
      const pos = ln.positions;
      const cols = ln.colors;
      const crossOff = ln.crossOffset;
      const yOff = ln.yOffset;

      for (let i = 0; i < wcs.segCount; i++) {
        const frac = (i / (wcs.segCount - 1)) - 0.5;
        const worldX = baseX + perpX * frac * wcs.sliceWidth + (-dir.z) * crossOff;
        const worldZ = baseZ + perpZ * frac * wcs.sliceWidth + dir.x * crossOff;
        const along = worldX * dir.x + worldZ * dir.z;
        const across = -worldX * dir.z + worldZ * dir.x;

        const wave = Math.sin(along * 0.24 - phase) * (0.76 + 0.34 * Math.sin(across * 0.11 - phase * 0.4));
        const trans = 0.52 * Math.sin(across * 0.16 - phase * 0.68);
        const warp = wave + trans;
        const y = 0.1 + amp * warp + yOff;

        pos[i * 3 + 0] = worldX;
        pos[i * 3 + 1] = y;
        pos[i * 3 + 2] = worldZ;

        // Trough -> crest ramp straight off the wave tokens, so the ribbon
        // matches the ground grid it sits beside in every display mode.
        const norm = clamp(0.5 + warp * 0.4, 0, 1);
        cols[i * 3 + 0] = troughCol.r + (crestCol.r - troughCol.r) * norm;
        cols[i * 3 + 1] = troughCol.g + (crestCol.g - troughCol.g) * norm;
        cols[i * 3 + 2] = troughCol.b + (crestCol.b - troughCol.b) * norm;
      }

      ln.geo.attributes.position.needsUpdate = true;
      ln.geo.attributes.color.needsUpdate = true;
    }

    // Dalga tipi etiketlerini merkez çizgi üzerinde konumla
    const centerLine = wcs.lines[2]; // Merkez çizgi (index 2)
    if (centerLine && wcs.waveLabels.length >= 3) {
      const labelSpacings = [0.15, 0.38, 0.62]; // Çizgi boyunca pozisyon oranları
      for (let li = 0; li < 3; li++) {
        const wl = wcs.waveLabels[li];
        // Etiket dalga ile birlikte hareket etsin
        const movingFrac = labelSpacings[li] + (t * 0.02) % 0.3;
        const idx = Math.floor(clamp(movingFrac, 0, 0.99) * (wcs.segCount - 1));
        const px = centerLine.positions[idx * 3 + 0];
        const py = centerLine.positions[idx * 3 + 1] + 1.2;
        const pz = centerLine.positions[idx * 3 + 2];
        wl.sprite.position.set(px, py, pz);
        // Render moda göre etiket rengi güncelle
        if (wl.sprite.material.map) {
          // Sprite materyali zaten oluşturulmuş — renk tonunu ayarla
          wl.sprite.material.opacity = isLight ? 0.88 : 0.82;
        }
      }
    }
  }

  // ═══════════════ Faz 4: Sıvılaşma Su Düzlemi ═══════════════
  setupLiquefactionWater() {
    // Amorf/yuvarlak sınırlı sıvılaşma su geometrisi
    // CircleGeometry tabanlı: bina etrafında organik görünümlü su birikintisi
    const segments = 64;
    const rings = 12;
    const baseRadius = 1; // Birim yarıçap, runtime'da ölçeklenecek
    const positions = [];
    const indices = [];
    const uvs = [];

    // Merkez vertex
    positions.push(0, 0, 0);
    uvs.push(0.5, 0.5);

    // Her halka için amorf offset ile vertex'ler oluştur
    for (let r = 1; r <= rings; r++) {
      const ringRatio = r / rings;
      for (let s = 0; s < segments; s++) {
        const angle = (s / segments) * Math.PI * 2;
        const rad = ringRatio * baseRadius;
        positions.push(Math.cos(angle) * rad, 0, Math.sin(angle) * rad);
        uvs.push(0.5 + Math.cos(angle) * ringRatio * 0.5, 0.5 + Math.sin(angle) * ringRatio * 0.5);
      }
    }

    // Üçgen indeksleri — merkez fan + halka bantları
    for (let s = 0; s < segments; s++) {
      const next = (s + 1) % segments;
      indices.push(0, 1 + s, 1 + next);
    }
    for (let r = 0; r < rings - 1; r++) {
      const ringStart = 1 + r * segments;
      const nextStart = 1 + (r + 1) * segments;
      for (let s = 0; s < segments; s++) {
        const next = (s + 1) % segments;
        indices.push(ringStart + s, nextStart + s, nextStart + next);
        indices.push(ringStart + s, nextStart + next, ringStart + next);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    // Vertex renkleri — kenarlara doğru şeffaflaşma için alpha
    const colors = new Float32Array((1 + rings * segments) * 4);
    // Merkez: tam opak mavi
    colors[0] = 0.2; colors[1] = 0.5; colors[2] = 0.8; colors[3] = 1.0;
    for (let r = 1; r <= rings; r++) {
      const ringRatio = r / rings;
      const edgeFade = 1.0 - ringRatio * ringRatio; // Kenara yaklaştıkça şeffaflaşır
      for (let s = 0; s < segments; s++) {
        const idx = (1 + (r - 1) * segments + s) * 4;
        colors[idx + 0] = 0.2 + ringRatio * 0.08;
        colors[idx + 1] = 0.5 - ringRatio * 0.12;
        colors[idx + 2] = 0.8 - ringRatio * 0.1;
        colors[idx + 3] = edgeFade;
      }
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 4));

    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x3399dd,
      transparent: true,
      opacity: 0,
      roughness: 0.2,
      metalness: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
      vertexColors: true,
    });

    const water = new THREE.Mesh(geo, waterMat);
    water.position.y = -0.5;
    water.visible = false;
    water.renderOrder = 2;
    this.scene.add(water);

    // Amorf sınır — her segment'e rastgele pertürbasyon seed'i
    const amorphSeed = new Float32Array(segments);
    for (let s = 0; s < segments; s++) {
      amorphSeed[s] = 0.72 + this.randomVisual() * 0.56; // 0.72 - 1.28 arası rastgele
    }

    this.liqWater = {
      mesh: water,
      geo,
      basePositions: geo.attributes.position.array.slice(),
      segments,
      rings,
      amorphSeed,
    };
  }

  updateLiquefactionWater(dt) {
    if (!this.liqWater) return;
    const water = this.liqWater;
    const liqIdx = this.sim.liquefactionIndex || 0;
    const isRunning = this.sim.running && !this.sim.paused;
    const active = isRunning && liqIdx > 0.3;

    if (!active) {
      if (water.mesh.visible) {
        water.mesh.material.opacity *= 0.92;
        if (water.mesh.material.opacity < 0.01) {
          water.mesh.visible = false;
          water.mesh.material.opacity = 0;
        }
      }
      return;
    }

    water.mesh.visible = true;

    // Bina ayak izi etrafında amorf ölçekleme
    const p = this.params;
    const footX = p ? p.spansX.reduce((a, b) => a + b, 0) : 12;
    const footZ = p ? p.spansY.reduce((a, b) => a + b, 0) : 8;
    const halfX = footX * 0.5 + 5; // Bina kenarından 5m taşma
    const halfZ = footZ * 0.5 + 5;
    const maxR = Math.hypot(halfX, halfZ);

    // Su seviyesi yükselmesi
    const targetY = clamp(-0.5 + (liqIdx - 0.3) * 0.8, -0.5, 0.25);
    water.mesh.position.y += (targetY - water.mesh.position.y) * Math.min(1, dt * 2);

    // Opaklık
    const targetOpacity = clamp((liqIdx - 0.3) * 0.7, 0, 0.58);
    water.mesh.material.opacity += (targetOpacity - water.mesh.material.opacity) * Math.min(1, dt * 3);

    // Vertex pozisyonlarını amorf şekle ve dalga animasyonuna güncelle
    const pos = water.geo.attributes.position;
    const base = water.basePositions;
    const t = this.visualTime || 0;
    const { segments, rings, amorphSeed } = water;

    // Merkez vertex — bina merkezinde
    pos.setX(0, 0);
    pos.setY(0, 0);
    pos.setZ(0, 0);

    for (let r = 1; r <= rings; r++) {
      const ringRatio = r / rings;
      for (let s = 0; s < segments; s++) {
        const idx = 1 + (r - 1) * segments + s;
        const angle = (s / segments) * Math.PI * 2;

        // Her yöndeki yarıçap: eliptik bina ayak izi + amorf pertürbasyon
        const dirX = Math.cos(angle);
        const dirZ = Math.sin(angle);
        // Eliptik sınır: bina dikdörtgen ayak izini yumuşak elipse yakınsıyoruz
        const ellipR = 1 / Math.sqrt((dirX * dirX) / (halfX * halfX) + (dirZ * dirZ) / (halfZ * halfZ));
        // Amorf pertürbasyon — zaman bazlı yavaş dalgalanma
        const amorph = amorphSeed[s] + 0.08 * Math.sin(t * 0.7 + s * 0.4) + 0.05 * Math.cos(t * 1.1 + s * 0.8);
        const rad = ringRatio * ellipR * amorph;

        // Dalga animasyonu — yükseklik
        const wave = 0.12 * Math.sin(dirX * 2.5 + t * 3.2) * Math.cos(dirZ * 2.0 + t * 2.1)
                   + 0.05 * Math.sin(rad * 0.8 - t * 4.5);
        const waveH = wave * clamp(liqIdx, 0, 2) * ringRatio;

        pos.setX(idx, dirX * rad);
        pos.setY(idx, waveH);
        pos.setZ(idx, dirZ * rad);
      }
    }
    pos.needsUpdate = true;
    water.geo.computeVertexNormals();
  }

  // Canlı zemin+bina kesit görünümü (sağ alt 2D canvas) — gerçekçi zemin profili + yapı tepkisi
  updateLiveCrossSection(dt) {
    const cvs = this.liveCrossSectionCanvas;
    const ctx = this.liveCrossSectionCtx;
    if (!cvs || !ctx) return;

    const running = this.sim.running && !this.sim.paused;
    cvs.style.display = running ? "block" : "none";
    if (!running) return;

    const W = cvs.width;
    const H = cvs.height;
    ctx.clearRect(0, 0, W, H);

    // Flat plate, no gradient - the section reads as a drawn sheet.
    const tk = this.T();
    const sectionFont = (px, weight) => `${weight ? weight + " " : ""}${px}px ${tk.fontMono}`;
    ctx.fillStyle = tk.surface1;
    ctx.fillRect(0, 0, W, H);

    const t = this.visualTime;
    const demand = clamp(this.sim.lastInstantDemand / 1.1, 0, 1.2);
    const p = this.params;
    if (!p) return;

    const groundLine = H * 0.58;
    const totalH = p.totalLevels * p.storyHeight;
    const pixPerM = (H * 0.48) / Math.max(totalH, 6);
    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const buildPxW = sizeX * pixPerM * 0.6;
    const cx = W * 0.5;

    // --- Gerçekçi zemin dalga profili ---
    // P ve S dalga katmanları + Rayleigh yüzey dalgası
    const omega = 2 * Math.PI / Math.max(p.recordModel?.defaultT || 0.7, 0.3);
    const phase = t * omega * 0.6;

    // Zemin katmanları: derin toprak → orta → yüzey
    // 1. Derin zemin (alt yarı)
    const deepY = groundLine + 16;
    ctx.beginPath();
    ctx.fillStyle = tk.surface2;
    ctx.moveTo(0, deepY);
    for (let px = 0; px <= W; px += 2) {
      const xm = (px / W - 0.5) * 80;
      const dWave = 1.2 * demand * Math.sin(xm * 0.12 - phase * 0.7) * Math.exp(-Math.abs(xm) * 0.008);
      ctx.lineTo(px, deepY + dWave);
    }
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fill();

    // 2. Orta zemin katmanı
    const midY = groundLine + 6;
    ctx.beginPath();
    ctx.fillStyle = tk.surface3;
    ctx.moveTo(0, midY);
    for (let px = 0; px <= W; px += 2) {
      const xm = (px / W - 0.5) * 80;
      const mWave = 2.2 * demand * (
        0.65 * Math.sin(xm * 0.18 - phase * 0.85) +
        0.35 * Math.sin(xm * 0.32 - phase * 1.2)
      ) * Math.exp(-Math.abs(xm) * 0.005);
      ctx.lineTo(px, midY + mWave);
    }
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fill();

    // 3. Yüzey zemin profili — ana görsel dalga
    const surfWaveData = [];
    for (let px = 0; px <= W; px++) {
      const xm = (px / W - 0.5) * 80;
      // Rayleigh dalga (eliptik, yüzey)
      const rayleigh = Math.sin(xm * 0.22 - phase) * (0.6 + 0.4 * Math.cos(xm * 0.06 - phase * 0.3));
      // S dalga (kesme, daha kısa dalga boyu)
      const sWave = 0.5 * Math.sin(xm * 0.38 - phase * 1.3 + 0.5);
      // Bina altında sönüm
      const distBld = Math.abs(px - cx);
      const bldDamp = distBld < buildPxW * 0.6 ? 0.5 + 0.5 * (distBld / (buildPxW * 0.6)) : 1.0;
      const amp = (4 + 10 * demand) * bldDamp;
      const y = groundLine + (rayleigh + sWave) * amp * 0.5;
      surfWaveData.push(y);
    }

    // Zemin yüzey dolgu
    ctx.beginPath();
    ctx.moveTo(0, surfWaveData[0]);
    for (let px = 1; px <= W; px++) {
      ctx.lineTo(px, surfWaveData[Math.min(px, W)]);
    }
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = tk.surface4;
    ctx.fill();

    // Yüzey dalga çizgisi
    ctx.beginPath();
    ctx.strokeStyle = demand > 0.35 ? tk.accentActive : tk.ink;
    ctx.lineWidth = 1.5;
    ctx.moveTo(0, surfWaveData[0]);
    for (let px = 1; px <= W; px++) {
      ctx.lineTo(px, surfWaveData[Math.min(px, W)]);
    }
    ctx.stroke();

    // Dalga ok göstergeleri (hareket yönü)
    if (demand > 0.1) {
      ctx.save();
      ctx.globalAlpha = 0.3 + demand * 0.25;
      ctx.strokeStyle = tk.ink;
      ctx.lineWidth = 1;
      const arrowCount = 5;
      for (let i = 0; i < arrowCount; i++) {
        const ax = W * 0.15 + (W * 0.7) * (i / (arrowCount - 1));
        const ay = surfWaveData[Math.round(ax)] - 6;
        const arrowDir = Math.sin(phase + i * 1.2) * 6 * demand;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax + arrowDir, ay);
        // Ok ucu
        ctx.lineTo(ax + arrowDir - Math.sign(arrowDir) * 3, ay - 2);
        ctx.moveTo(ax + arrowDir, ay);
        ctx.lineTo(ax + arrowDir - Math.sign(arrowDir) * 3, ay + 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // --- Yapı kesiti (ortada) ---
    const bldLeft = cx - buildPxW * 0.5;
    const bldRight = cx + buildPxW * 0.5;
    const groundAtBld = surfWaveData[Math.round(cx)] || groundLine;

    // Bodrum (zemin altı)
    if (p.basements > 0) {
      const bsmtH = p.basements * p.storyHeight * pixPerM;
      ctx.fillStyle = tk.surface3;
      ctx.strokeStyle = tk.lineStrong;
      ctx.lineWidth = 0.8;
      ctx.fillRect(bldLeft + 2, groundAtBld, buildPxW - 4, bsmtH);
      ctx.strokeRect(bldLeft + 2, groundAtBld, buildPxW - 4, bsmtH);
      // Bodrum perde duvarları
      ctx.fillStyle = tk.surface4;
      ctx.fillRect(bldLeft, groundAtBld, 3, bsmtH);
      ctx.fillRect(bldRight - 3, groundAtBld, 3, bsmtH);
    }

    // Üst kat çerçeveleri
    const roofDisp = this.sim.roofDispX || 0;
    const swayScale = this.animMode === "exaggerated" ? 8 : 0.3;
    const swayPx = roofDisp * pixPerM * swayScale;

    for (let lv = 0; lv < p.floors; lv++) {
      const ratio0 = lv / p.floors;
      const ratio1 = (lv + 1) / p.floors;
      const sway0 = swayPx * ratio0;
      const sway1 = swayPx * ratio1;

      const y0 = groundAtBld - lv * p.storyHeight * pixPerM;
      const y1 = groundAtBld - (lv + 1) * p.storyHeight * pixPerM;
      const floorH = y0 - y1;

      // Kat arası hasar rengi
      const stIdx = lv + p.basements;
      const storyDmg = this.storyColumns[stIdx] ?
        this.storyColumns[stIdx].reduce((s, c) => s + (c.damage || 0), 0) /
        Math.max(this.storyColumns[stIdx].length, 1) : 0;
      const dmgNorm = clamp(storyDmg / 2.2, 0, 1);

      // Kolon çizgileri (dikey)
      const colCount = Math.max(p.xCoords?.length || 3, 2);
      for (let ci = 0; ci < colCount; ci++) {
        const frac = ci / (colCount - 1);
        const x0 = bldLeft + 3 + frac * (buildPxW - 6) + sway0;
        const x1 = bldLeft + 3 + frac * (buildPxW - 6) + sway1;
        ctx.strokeStyle = dmgNorm > 0.55 ? tk.markDanger : dmgNorm > 0.2 ? tk.markWarn : tk.ink;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      // Döşeme (yatay çizgi)
      ctx.strokeStyle = dmgNorm > 0.55 ? tk.markDanger : dmgNorm > 0.2 ? tk.markWarn : tk.ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bldLeft + sway1, y1);
      ctx.lineTo(bldRight + sway1, y1);
      ctx.stroke();
    }

    // Zemin döşemesi
    ctx.strokeStyle = tk.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bldLeft, groundAtBld);
    ctx.lineTo(bldRight, groundAtBld);
    ctx.stroke();

    // Çatı
    const roofY = groundAtBld - p.floors * p.storyHeight * pixPerM;
    const roofSway = swayPx;
    ctx.strokeStyle = tk.ink;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bldLeft - 4 + roofSway, roofY);
    ctx.lineTo(bldRight + 4 + roofSway, roofY);
    ctx.stroke();
    // Kırma çatı üçgeni
    ctx.beginPath();
    ctx.moveTo(bldLeft - 4 + roofSway, roofY);
    ctx.lineTo(cx + roofSway, roofY - 8);
    ctx.lineTo(bldRight + 4 + roofSway, roofY);
    ctx.strokeStyle = tk.muted;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Etiketler
    ctx.fillStyle = tk.muted;
    ctx.font = sectionFont(9, 500);
    ctx.fillText("Section View", 7, 13);
    ctx.fillStyle = tk.muted;
    ctx.font = sectionFont(8);
    ctx.fillText(`t=${this.sim.time.toFixed(1)}s`, W - 46, 12);

    // Ölçek çubuğu (sol alt)
    const barLen = 5 * pixPerM; // 5m
    if (barLen > 10) {
      ctx.strokeStyle = tk.lineStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(8, H - 12);
      ctx.lineTo(8 + barLen, H - 12);
      ctx.stroke();
      ctx.fillStyle = tk.muted;
      ctx.font = sectionFont(7);
      ctx.fillText("5m", 8, H - 15);
    }
  }

  setupDynamicGroundGrid() {
    const size = 400;
    const step = 4; // 4m hücre — performans için (önceki 2m'den büyütüldü)
    const yBase = 0.012;
    const half = size * 0.5;

    const pos = [];
    const base = [];
    const colors = [];

    for (let z = -size * 0.5; z <= size * 0.5 + 1e-9; z += step) {
      for (let x = -size * 0.5; x < size * 0.5; x += step) {
        pos.push(x, yBase, z, x + step, yBase, z);
        base.push(x, z, x + step, z);
        colors.push(0.22, 0.25, 0.31, 0.22, 0.25, 0.31);
      }
    }

    for (let x = -size * 0.5; x <= size * 0.5 + 1e-9; x += step) {
      for (let z = -size * 0.5; z < size * 0.5; z += step) {
        pos.push(x, yBase, z, x, yBase, z + step);
        base.push(x, z, x, z + step);
        colors.push(0.22, 0.25, 0.31, 0.22, 0.25, 0.31);
      }
    }

    // Diagonal çizgiler: her hücrede sol-alt → sağ-üst köşegen (üçgenleme)
    const diagStartIdx = pos.length / 6; // Her segment = 2 vertex = 6 float
    for (let z = -half; z < half; z += step) {
      for (let x = -half; x < half; x += step) {
        pos.push(x, yBase, z, x + step, yBase, z + step);
        base.push(x, z, x + step, z + step);
        colors.push(0.22, 0.25, 0.31, 0.22, 0.25, 0.31);
      }
    }

    const positions = new Float32Array(pos);
    const baseXZ = new Float32Array(base);
    const colorArray = new Float32Array(colors);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colorArray, 3));
    geo.getAttribute("position").setUsage(THREE.DynamicDrawUsage);
    geo.getAttribute("color").setUsage(THREE.DynamicDrawUsage);

    const lines = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({
        color: 0xffffff,
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
      }),
    );
    lines.renderOrder = 2;
    lines.frustumCulled = false;
    this.scene.add(lines);

    this.groundGrid = {
      lines,
      geo,
      positions,
      baseXZ,
      colors: colorArray,
      yBase,
      center: new THREE.Vector3(0, yBase, 0),
      half,
      step,
      diagStartIdx, // Diagonal segment başlangıç indeksi (vertex bazında diagStartIdx*2)
      nearColor: new THREE.Color(0x3a4050),
      farColor: new THREE.Color(0x050607),
      waveCrestColor: new THREE.Color(0x8edfff),
      waveTroughColor: new THREE.Color(0x1d4f8f),
      waveMidColor: new THREE.Color(0x2c7bbb),
    };
  }

  updateGroundGridVisual() {
    if (!this.groundGrid) {
      return;
    }

    const running = this.sim.running && !this.sim.paused;
    const demand = clamp(this.sim.lastInstantDemand / 1.1, 0, 1.2);
    const t = this.visualTime;
    const phase = t * (running ? 10.8 : 0);
    const ampY = running ? 0.080 + 0.230 * demand : 0;
    const ampXZ = running ? 0.090 + 0.190 * demand : 0;

    const dir = this.fixedQuakeDir || new THREE.Vector3(0.965, 0, 0.262);
    const pos = this.groundGrid.positions;
    const base = this.groundGrid.baseXZ;
    const cols = this.groundGrid.colors;

    // Faz 1.1: Grid merkezi sabit origin (0,0) — orbit sırasında kayma yok
    const centerX = 0;
    const centerZ = 0;
    const camX = this.camera ? this.camera.position.x : 0;
    const camZ = this.camera ? this.camera.position.z : 0;
    const half = Math.max(this.groundGrid.half || 90, 1);
    const nearColor = this.groundGrid.nearColor;
    const farColor = this.groundGrid.farColor;
    const trough = this.groundGrid.waveTroughColor;
    const crest = this.groundGrid.waveCrestColor;
    const mid = this.groundGrid.waveMidColor;

    // Gravitasyon benzeri "uzay-zaman" cebi etkisi icin kayan 3 alan tanimi.
    const c1Along = -28 + ((t * 16.2) % 62);
    const c2Along = -16 + ((t * 12.4 + 17) % 72);
    const c3Along = -34 + ((t * 8.6 + 29) % 82);
    const c1Across = Math.sin(phase * 0.28) * 6.2;
    const c2Across = Math.sin(phase * 0.22 + 1.6) * -8.8;
    const c3Across = Math.sin(phase * 0.18 + 0.7) * 4.8;

    const gravityWell = (along, across, cAlong, cAcross, sx, sz, depth) => {
      const dx = (along - cAlong) / sx;
      const dz = (across - cAcross) / sz;
      return -depth * Math.exp(-(dx * dx + dz * dz));
    };

    for (let i = 0; i < pos.length / 3; i += 1) {
      const lx = base[i * 2 + 0];
      const lz = base[i * 2 + 1];
      const x = centerX + lx;
      const z = centerZ + lz;
      const along = x * dir.x + z * dir.z;
      const across = -x * dir.z + z * dir.x;

      const longWave = Math.sin(along * 0.24 - phase) * (0.76 + 0.34 * Math.sin(across * 0.11 - phase * 0.40));
      const transverse = 0.52 * Math.sin(across * 0.16 - phase * 0.68);

      const g1 = gravityWell(along, across, c1Along, c1Across, 8.2, 6.8, 1.24);
      const g2 = gravityWell(along, across, c2Along, c2Across, 6.8, 8.6, 0.98);
      const g3 = gravityWell(along, across, c3Along, c3Across, 9.4, 6.2, 0.94);

      const r = Math.hypot(along - c1Along, across - c1Across);
      const ring = 0.66 * Math.sin(r * 0.62 - phase * 1.34) * Math.exp(-r * 0.066);

      const warp = longWave + transverse + g1 + g2 + g3 + ring;
      const pushAlong = 0.78 * Math.sin(along * 0.20 - phase * 0.96) + 0.34 * Math.sin(r * 0.48 - phase * 1.20);
      const pushAcross = 0.60 * Math.sin(across * 0.24 - phase * 0.76) + 0.28 * Math.cos(r * 0.40 - phase * 1.08);

      pos[i * 3 + 0] = x + ampXZ * (pushAlong * dir.x - pushAcross * dir.z);
      pos[i * 3 + 2] = z + ampXZ * (pushAlong * dir.z + pushAcross * dir.x);
      pos[i * 3 + 1] = this.groundGrid.yBase + ampY * warp;

      // Faz 1.1: Mesafe fade — origin merkezli (kamera bağımsız)
      const distFromOrigin = Math.hypot(x, z);
      const dist = distFromOrigin;
      const fadeStart = half * 0.25;  // %25'ten sonra silikleşmeye başla — fog ile uyumlu
      const fade = dist < fadeStart ? 1.0 : clamp(1 - (dist - fadeStart) / (half * 0.50), 0, 1);
      const blackMix = clamp(dist / (half * 0.65), 0, 1);
      const mixPow = blackMix ** 1.2;  // Yumuşak karartma — fog ile uyumlu
      const cR = nearColor.r + (farColor.r - nearColor.r) * mixPow;
      const cG = nearColor.g + (farColor.g - nearColor.g) * mixPow;
      const cB = nearColor.b + (farColor.b - nearColor.b) * mixPow;
      const waveNorm = clamp(0.5 + warp * 0.24, 0, 1);
      const lowR = trough.r + (mid.r - trough.r) * waveNorm;
      const lowG = trough.g + (mid.g - trough.g) * waveNorm;
      const lowB = trough.b + (mid.b - trough.b) * waveNorm;
      const waveR = lowR + (crest.r - lowR) * waveNorm;
      const waveG = lowG + (crest.g - lowG) * waveNorm;
      const waveB = lowB + (crest.b - lowB) * waveNorm;
      const waveStrength = running ? clamp(0.14 + 0.46 * Math.abs(warp) * (0.70 + 0.30 * demand), 0, 0.82) : 0;
      const mixR = cR + (waveR - cR) * waveStrength;
      const mixG = cG + (waveG - cG) * waveStrength;
      const mixB = cB + (waveB - cB) * waveStrength;
      const alphaLike = fade ** 1.4;  // Yumuşak fade — fog ile birlikte çalışır
      cols[i * 3 + 0] = mixR * alphaLike;
      cols[i * 3 + 1] = mixG * alphaLike;
      cols[i * 3 + 2] = mixB * alphaLike;
    }

    // Diagonal çizgileri %60 dim yap — daha silik üçgenleme dokusu
    if (this.groundGrid.diagStartIdx) {
      const dStart = this.groundGrid.diagStartIdx * 2 * 3; // segment → vertex → float
      for (let i = dStart; i < cols.length; i++) cols[i] *= 0.60;
    }

    this.groundGrid.lines.material.opacity = running ? 0.94 : 0.88;
    this.groundGrid.geo.attributes.position.needsUpdate = true;
    this.groundGrid.geo.attributes.color.needsUpdate = true;

    if (this.groundMesh?.material?.color) {
      if (!this.soilBaseColor) {
        this.soilBaseColor = new THREE.Color(0x6f5a45);
        this.soilBlueColor = new THREE.Color(0x587ea8);
        this.soilMixColor = new THREE.Color(0x6f5a45);
      }
      const liq = clamp(this.sim.liquefactionIndex, 0, 1.6);
      // Tint tracks the liquefaction index only. Soils that cannot liquefy
      // now keep their dry colour instead of turning blue under any strong record.
      const targetBlue = clamp(liq * 0.82 + (this.sim.liquefied ? 0.20 : 0), 0, 1);
      this.sim.soilBlueLevel += (targetBlue - this.sim.soilBlueLevel) * (running ? 0.065 : 0.04);
      this.sim.soilBlueLevel = clamp(this.sim.soilBlueLevel, 0, 1);

      this.soilMixColor.copy(this.soilBaseColor).lerp(this.soilBlueColor, this.sim.soilBlueLevel);
      this.groundMesh.material.color.copy(this.soilMixColor);
      // Zemin dalgalanınca hafif gölgeleme — amplitüde bağlı opacity artışı
      const waveShadow = running ? clamp(demand * 0.18, 0, 0.14) : 0;
      this.groundMesh.material.opacity = 0.18 + this.sim.soilBlueLevel * 0.14 + waveShadow;
      // Dalga geçerken zemin rengi hafifçe koyulaşsın
      if (running && demand > 0.05) {
        const darken = 1 - demand * 0.12;
        this.groundMesh.material.color.multiplyScalar(clamp(darken, 0.75, 1));
      }
    }
  }

  // Render moduna göre grid ve dalga renklerini güncelle
  updateGridColors() {
    const t = this.T();

    if (this.groundGrid) {
      this.groundGrid.nearColor.set(t.gridNear);
      this.groundGrid.farColor.set(t.gridFar);
      // The ground wave is the one place the warm mark earns its keep: a
      // redlined crest against graphite troughs, the way an energy peak
      // would be marked up on a drawing.
      this.groundGrid.waveCrestColor.set(t.waveCrest);
      this.groundGrid.waveMidColor.set(t.waveMid);
      this.groundGrid.waveTroughColor.set(t.waveTrough);
    }

    // Incoming-wave overlay: the input trace is the marked one, the P/S/
    // surface bands step down through the neutral ramp.
    if (this.quakeMainLine?.material?.color) {
      this.quakeMainLine.material.color.set(t.accentActive);
    }
    if (this.quakeArrow?.setColor) {
      this.quakeArrow.setColor(new THREE.Color(t.accentActive));
    }
    const bandRamp = [t.ink, t.muted, t.faint, t.surface4];
    for (const band of this.quakeGroundBands || []) {
      if (band.line?.material?.color) {
        band.line.material.color.set(bandRamp[band.index % bandRamp.length]);
      }
    }

    this.retextureSceneLabels();
  }

  registerSurfaceMesh(
    mesh,
    { edgeColor = 0x202a37, edgeOpacity = 0.72, edgeScale = 1.002, stressRole = "surface", stressWeight = 1 } = {},
  ) {
    this.surfaceMeshes.push(mesh);

    if (mesh?.material?.color) {
      mesh.userData.stressBaseColor = mesh.material.color.clone();
      mesh.userData.defaultStressBaseColor = mesh.material.color.clone();
    }
    if (mesh?.material && "roughness" in mesh.material) {
      mesh.userData.baseRoughness = mesh.material.roughness;
    }
    if (mesh?.material && "metalness" in mesh.material) {
      mesh.userData.baseMetalness = mesh.material.metalness;
    }
    mesh.userData.stressHeat = 0;
    mesh.userData.stressRole = stressRole;
    mesh.userData.stressWeight = clamp(stressWeight, 0, 2);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({
        color: edgeColor,
        transparent: true,
        opacity: edgeOpacity,
      }),
    );
    edges.userData.baseOpacity = edgeOpacity;
    edges.userData.baseColor = edgeColor;
    edges.scale.setScalar(edgeScale);
    edges.renderOrder = 12;
    mesh.add(edges);
    this.edgeLines.push(edges);
  }

  setupQuakeDirectionViz() {
    this.quakeVizGroup = new THREE.Group();
    this.scene.add(this.quakeVizGroup);

    this.quakeArrow = new THREE.ArrowHelper(
      new THREE.Vector3(1, 0, 0),
      new THREE.Vector3(-20, 4, -12),
      10,
      0x5bd8ff,
      2.0,
      1.1,
    );
    this.quakeVizGroup.add(this.quakeArrow);

    this.quakeMainSamples = 240;
    this.quakeMainPos = new Float32Array(this.quakeMainSamples * 3);
    const mainGeo = new THREE.BufferGeometry();
    mainGeo.setAttribute("position", new THREE.BufferAttribute(this.quakeMainPos, 3));
    this.quakeMainLine = new THREE.Line(
      mainGeo,
      new THREE.LineBasicMaterial({
        color: 0x80e8ff,
        transparent: true,
        opacity: 0.92,
      }),
    );
    this.quakeVizGroup.add(this.quakeMainLine);

    this.quakeGroundBands = [];
    const waveNames = ["P", "S", "Rayleigh", "Love"];
    for (let i = 0; i < 8; i += 1) {
      const samples = 120; // Grid genişliğini kaplamak için yüksek çözünürlük
      const pos = new Float32Array(samples * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const waveName = waveNames[i % waveNames.length];
      const isP = waveName === "P";
      const waveColor = waveName === "P" ? 0x86eeff : waveName === "S" ? 0x63c9ff : waveName === "Rayleigh" ? 0x49a8ff : 0x3a95ff;
      const line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({
          color: waveColor,
          transparent: true,
          opacity: isP ? 0.82 : 0.70,
        }),
      );
      this.quakeVizGroup.add(line);
      this.quakeGroundBands.push({ line, pos, samples, isP, index: i, waveName });
    }

    // Faz 4: Eski yansıma çizgileri kaldırıldı — opak zemin yüzeyi ile değiştirildi
    this.quakeReflections = [];

    this.setupQuakeWaveLabels();
    this.updateQuakeDirectionViz();
  }

  /**
   * Paint an in-scene label as a small title block: an opaque plate with a
   * hairline rule, square corners, mono type. A plate keeps the label
   * readable over any part of the model, which an outlined word did not.
   *
   * The plate colour comes from the active tokens, so the texture has to be
   * repainted when the display mode changes - see retextureSceneLabels().
   */
  paintLabelTexture(text, color, { height = 128, fontPx = 52, plateH = 74 } = {}) {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }

    const tk = this.T();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = `500 ${fontPx}px ${tk.fontMono}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const plateW = Math.min(ctx.measureText(text).width + 56, canvas.width - 8);
    const plateX = (canvas.width - plateW) / 2;
    const plateY = (canvas.height - plateH) / 2;
    ctx.fillStyle = tk.surface1;
    ctx.fillRect(plateX, plateY, plateW, plateH);
    ctx.lineWidth = 3;
    ctx.strokeStyle = color || tk.lineStrong;
    ctx.strokeRect(plateX, plateY, plateW, plateH);

    ctx.fillStyle = color || tk.ink;
    ctx.fillText(text, canvas.width * 0.5, canvas.height * 0.5);

    const texture = new THREE.CanvasTexture(canvas);
    texture.needsUpdate = true;
    // These plates are drawn at 512px but land on screen around 150px wide.
    // Plain LinearFilter minification sampled straight past the letterforms
    // and left a blank plate, so mipmaps and anisotropy are required here.
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    const maxAniso = this.renderer?.capabilities?.getMaxAnisotropy?.() ?? 1;
    texture.anisotropy = Math.min(8, maxAniso || 1);
    return texture;
  }

  /**
   * Label textures are baked pixels, so a display-mode change would leave
   * dark plates on a paper scene (or the reverse). Repaint them in place.
   */
  retextureSceneLabels() {
    const tk = this.T();
    const ramp = [tk.ink, tk.muted, tk.muted, tk.faint];

    const swap = (sprite, texture) => {
      if (!sprite?.material || !texture) {
        return;
      }
      const previous = sprite.material.map;
      sprite.material.map = texture;
      sprite.material.needsUpdate = true;
      if (previous) {
        previous.dispose();
      }
    };

    (this.waveLabels || []).forEach((entry, i) => {
      swap(entry.sprite, this.paintLabelTexture(entry.text, ramp[i % ramp.length]));
    });
    ((this.waveCrossSection || {}).waveLabels || []).forEach((entry, i) => {
      swap(
        entry.sprite,
        this.paintLabelTexture(entry.text, ramp[i % ramp.length], { height: 112, fontPx: 44, plateH: 70 }),
      );
    });
  }

  createWaveLabelSprite(text, color = null) {
    const texture = this.paintLabelTexture(text, color);
    if (!texture) {
      return null;
    }

    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(4.8, 1.2, 1);
    sprite.visible = false;
    return sprite;
  }

  // --- Faz 3: Hasar popup etiket sistemi ---
  createDamageLabelSprite(text, color = null) {
    const texture = this.paintLabelTexture(text, color, { height: 112, fontPx: 44, plateH: 70 });
    if (!texture) return null;

    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(3.2, 0.7, 1);
    sprite.visible = true;
    return sprite;
  }

  // Faz 6: Simülasyon olay kaydı
  logSimEvent(type, desc, severity = "info") {
    if (!this.sim.eventLog) this.sim.eventLog = [];
    // Aynı tip olay çok sık tekrarlanmasın
    const last = this.sim.eventLog[this.sim.eventLog.length - 1];
    if (last?.type === type && this.sim.time - last.time < 0.5) return;
    this.sim.eventLog.push({ time: this.sim.time, type, desc, severity });
    this.pushDashboardEvent({ time: this.sim.time, type, desc, severity });
  }

  // Canlı hasar dashboard'u — DOM event ekleme
  pushDashboardEvent(event) {
    const dashboard = document.getElementById("damageDashboard");
    const list = document.getElementById("ddList");
    const countEl = document.getElementById("ddCount");
    if (!dashboard || !list) return;

    // Dashboard'u göster
    dashboard.classList.remove("hidden");

    // Severity → dot sınıfı
    const dotClass = event.severity === "critical" ? "collapse" :
                     event.severity === "danger" ? "severe" :
                     event.severity === "warning" ? "crack" : "info";

    const el = document.createElement("div");
    el.className = "dd-event";
    el.innerHTML = `<span class="dd-time">${event.time.toFixed(1)}s</span><span class="dd-dot ${dotClass}"></span><span class="dd-desc">${readingMarkup(event.desc, withoutReading(event.desc))}</span>`;

    // Listenin başına ekle (en yeni en üstte)
    list.insertBefore(el, list.firstChild);

    // En fazla 50 event
    while (list.children.length > 50) list.removeChild(list.lastChild);

    // Sayacı güncelle
    if (countEl) countEl.textContent = list.children.length;
  }

  spawnDamageLabel(text, color, worldPos) {
    if (!this.sim.running) return;
    // Aynı anda çok fazla etiket oluşmasını engelle
    if (this.damageLabels.length > 12) return;

    const sprite = this.createDamageLabelSprite(this.showDetailedNumbers ? text : withoutReading(text), color);
    if (!sprite) return;

    sprite.position.copy(worldPos);
    sprite.position.y += 0.5; // Elemanın biraz üstünde
    this.scene.add(sprite);

    this.damageLabels.push({
      sprite,
      age: 0,
      lifetime: 2.8,       // 2.8 saniye ömür
      fadeInDur: 0.3,       // 0.3 saniye fade-in
      fadeOutDur: 0.6,      // 0.6 saniye fade-out
      riseSpeed: 0.6,       // saniyede 0.6 birim yukarı
      startY: worldPos.y + 0.5,
    });
  }

  updateDamageLabels(dt) {
    for (let i = this.damageLabels.length - 1; i >= 0; i--) {
      const label = this.damageLabels[i];
      label.age += dt;

      if (label.age >= label.lifetime) {
        // Süresi doldu — temizle
        this.scene.remove(label.sprite);
        if (label.sprite.material.map) label.sprite.material.map.dispose();
        label.sprite.material.dispose();
        this.damageLabels.splice(i, 1);
        continue;
      }

      // Yukarı kayma
      label.sprite.position.y = label.startY + label.age * label.riseSpeed;

      // FadeIn / FadeOut
      let opacity;
      if (label.age < label.fadeInDur) {
        opacity = label.age / label.fadeInDur;
      } else if (label.age > label.lifetime - label.fadeOutDur) {
        opacity = (label.lifetime - label.age) / label.fadeOutDur;
      } else {
        opacity = 1.0;
      }
      label.sprite.material.opacity = clamp(opacity, 0, 1);
    }
  }

  clearDamageLabels() {
    for (const label of this.damageLabels) {
      this.scene.remove(label.sprite);
      if (label.sprite.material.map) label.sprite.material.map.dispose();
      label.sprite.material.dispose();
    }
    this.damageLabels = [];
  }

  setupQuakeWaveLabels() {
    this.waveLabels = [];
    const labelTokens = this.T();
    const specs = [
      { key: "P", text: "P wave", color: labelTokens.ink },
      { key: "S", text: "S wave", color: labelTokens.muted },
      { key: "Rayleigh", text: "Rayleigh", color: labelTokens.muted },
      { key: "Love", text: "Love", color: labelTokens.faint },
    ];

    for (let i = 0; i < specs.length; i += 1) {
      const s = specs[i];
      const sprite = this.createWaveLabelSprite(s.text, s.color);
      if (!sprite) {
        continue;
      }
      this.quakeVizGroup.add(sprite);
      this.waveLabels.push({ sprite, index: i, key: s.key, text: s.text });
    }
  }

  updateQuakeDirectionViz() {
    if (!this.params || !this.quakeArrow || !this.quakeMainLine) {
      return;
    }

    const sizeX = this.params.spansX.reduce((a, b) => a + b, 0);
    const sizeY = this.params.spansY.reduce((a, b) => a + b, 0);
    const halfDiag = Math.hypot(sizeX * 0.5, sizeY * 0.5);

    const dir = this.fixedQuakeDir.clone();
    const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const sourceOffset = halfDiag + 42;
    const clearDist = halfDiag + 3.2;
    const mainY = this.levelToY(this.params.basements) + Math.max(this.params.storyHeight * 0.62, 1.8);
    const groundY = this.levelToY(this.params.basements) - 0.06;
    const mag = Math.hypot(this.sim.lastAgX, this.sim.lastAgY) / G;
    const activity = this.sim.running ? clamp(mag / Math.max(this.params.pga, 0.08), 0.22, 1.4) : 0.24;
    const phase = this.sim.time * (this.sim.running && !this.sim.paused ? 7.8 : 1.8);

    const origin = dir.clone().multiplyScalar(-sourceOffset);
    origin.y = mainY;
    const arrowLen = Math.max(9.5, sourceOffset - clearDist);
    this.quakeArrow.position.copy(origin);
    this.quakeArrow.setDirection(dir.clone());
    this.quakeArrow.setLength(arrowLen, Math.min(2.5, arrowLen * 0.22), Math.min(1.3, arrowLen * 0.11));

    const mainLen = sourceOffset - clearDist;
    for (let i = 0; i < this.quakeMainSamples; i += 1) {
      const t = i / (this.quakeMainSamples - 1);
      const along = -sourceOffset + mainLen * t;
      const base = dir.clone().multiplyScalar(along);
      const env = 1 - 0.16 * t;
      const amp = (0.24 + 0.50 * activity) * env;
      const osc = Math.sin(t * Math.PI * 10.0 - phase);
      const sway = Math.sin(t * Math.PI * 4.8 - phase * 0.66);
      const p = base
        .addScaledVector(side, amp * osc)
        .addScaledVector(dir, 0.12 * amp * sway)
        .addScaledVector(this.yAxis, 0.20 * amp * sway);
      p.y += mainY;

      this.quakeMainPos[i * 3 + 0] = p.x;
      this.quakeMainPos[i * 3 + 1] = p.y;
      this.quakeMainPos[i * 3 + 2] = p.z;
    }
    this.quakeMainLine.geometry.attributes.position.needsUpdate = true;

    const bandSpan = 90; // Grid yarı genişliği — dalga çizgileri tüm gridi kaplar
    const gridExtent = 90; // Grid yarı boyutu (dalga ilerleyeceği max mesafe)
    const travelLen = sourceOffset + gridExtent; // Kaynaktan grid sonuna kadar tam yolculuk
    let nearestWave = null;
    let nearestArrival = 1e9;
    const waveLabelTargets = new Map();
    for (const band of this.quakeGroundBands) {
      const speed = band.waveName === "P" ? 10.4 : band.waveName === "S" ? 7.0 : band.waveName === "Rayleigh" ? 5.4 : 4.8;
      const freq = band.waveName === "P" ? 10.6 : band.waveName === "S" ? 7.2 : band.waveName === "Rayleigh" ? 5.8 : 5.0;
      const ampBase = (band.waveName === "P" ? 0.10 : band.waveName === "S" ? 0.16 : 0.13) * (0.55 + 0.95 * activity);
      const offset = band.index * 3.2 + (band.isP ? 0 : 1.4);
      const dist = (this.sim.time * speed + offset) % travelLen;
      const along = -sourceOffset + dist;

      band.line.visible = along < gridExtent; // Grid dışına çıkınca gizle
      if (!band.line.visible) {
        continue;
      }

      const fadeIn = clamp((along + sourceOffset) / 6.0, 0, 1);
      const fadeOut = clamp((gridExtent - along) / 12.0, 0, 1); // Grid kenarına doğru silikleş
      // Yapı civarında hafif opaklık düşüşü (bina dalga enerjisini emer)
      const distToBuilding = Math.abs(along + clearDist);
      const buildingDip = distToBuilding < 4.0 ? 0.50 + 0.50 * (distToBuilding / 4.0) : 1.0;
      band.line.material.opacity = (band.isP ? 0.86 : 0.72) * fadeIn * fadeOut * buildingDip;

      const arrival = Math.abs(along + clearDist);
      if (arrival < nearestArrival) {
        nearestArrival = arrival;
        nearestWave = band.waveName;
      }

      // Etiketler yapıya yakın bölgede gösterilir
      const labelAlong = Math.min(along, -clearDist + 2.0);
      const center = dir.clone().multiplyScalar(along);
      const labelCenter = dir.clone().multiplyScalar(labelAlong);
      const prev = waveLabelTargets.get(band.waveName);
      const score = arrival + band.index * 0.04;
      if (!prev || score < prev.score) {
        waveLabelTargets.set(band.waveName, {
          score,
          opacity: band.line.material.opacity,
          x: labelCenter.x,
          z: labelCenter.z,
          bob: 0.04 * Math.sin(phase * 1.1 + band.index * 0.75),
        });
      }

      // Yapıyı geçtikten sonra amplitüd azalır (enerji sönümü)
      const pastBuilding = along > -clearDist + 1;
      const attenuate = pastBuilding ? clamp(1 - (along + clearDist) / 50, 0.20, 1.0) : 1.0;
      const amp = ampBase * attenuate;

      for (let i = 0; i < band.samples; i += 1) {
        const q = i / (band.samples - 1);
        const s = q * 2 - 1;
        const base = center.clone().addScaledVector(side, s * bandSpan);
        const wavePhase = phase * (band.isP ? 2.25 : 1.55) - band.index * 0.82;
        const ripple = Math.sin(s * Math.PI * freq - wavePhase);
        const ripple2 = Math.sin(s * Math.PI * 3.1 - wavePhase * 0.62);
        const p = base
          .addScaledVector(dir, 0.12 * amp * ripple2)
          .addScaledVector(this.yAxis, amp * ripple);
        p.y += groundY;

        band.pos[i * 3 + 0] = p.x;
        band.pos[i * 3 + 1] = p.y;
        band.pos[i * 3 + 2] = p.z;
      }
      band.line.geometry.attributes.position.needsUpdate = true;
    }

    // Faz 4: Eski yansıma animasyonu kaldırıldı (opak zemin yüzeyi ile değiştirildi)

    const showWaveText = this.sim.running && !this.sim.paused;
    for (const label of this.waveLabels) {
      const target = waveLabelTargets.get(label.key);
      const visible = showWaveText && !!target;
      if (target) {
        const lat = (label.index - (this.waveLabels.length - 1) * 0.5) * 0.32;
        const px = target.x + side.x * lat;
        const pz = target.z + side.z * lat;
        label.sprite.position.set(px, groundY + 0.26 + target.bob, pz);
      }
      label.sprite.visible = visible;
      if (label.sprite.material) {
        label.sprite.material.opacity = visible ? clamp(target.opacity * (0.90 + 0.10 * Math.sin(phase + label.index)), 0.25, 0.92) : 0;
      }
    }

    const nearText =
      this.sim.running && !this.sim.paused ? (nearestWave ? `${nearestWave} wave` : "Input wave") : "Standby";
    this.currentWaveLabel = nearText;

    this.quakeVizGroup.visible = true;
  }

  setupDustEffect() {
    const count = 260;
    const positions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const ages = new Float32Array(count);
    const lifes = new Float32Array(count);
    const active = new Uint8Array(count);

    for (let i = 0; i < count; i += 1) {
      positions[i * 3 + 1] = -999;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.getAttribute("position").setUsage(THREE.DynamicDrawUsage);

    const mat = new THREE.PointsMaterial({
      color: new THREE.Color(this.T().muted),
      size: 0.42,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      sizeAttenuation: true,
    });

    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = 14;
    this.scene.add(points);

    this.dust = {
      count,
      cursor: 0,
      positions,
      velocities,
      ages,
      lifes,
      active,
      geo,
      mat,
      points,
    };
  }

  resetDust() {
    if (!this.dust) {
      return;
    }

    for (let i = 0; i < this.dust.count; i += 1) {
      this.dust.active[i] = 0;
      this.dust.ages[i] = 0;
      this.dust.lifes[i] = 0;
      this.dust.positions[i * 3 + 1] = -999;
      this.dust.velocities[i * 3 + 0] = 0;
      this.dust.velocities[i * 3 + 1] = 0;
      this.dust.velocities[i * 3 + 2] = 0;
    }

    this.dust.mat.opacity = 0;
    this.dust.geo.attributes.position.needsUpdate = true;
  }

  emitDustBurst(intensity = 0.25, center = null) {
    if (!this.dust || !this.params) {
      return;
    }

    const sizeX = this.params.spansX.reduce((a, b) => a + b, 0);
    const sizeY = this.params.spansY.reduce((a, b) => a + b, 0);
    const spreadX = sizeX * (0.25 + 0.34 * intensity);
    const spreadY = sizeY * (0.25 + 0.34 * intensity);
    const groundY = this.levelToY(this.params.basements) + 0.02;

    const cnt = Math.floor(40 + 180 * intensity);
    for (let n = 0; n < cnt; n += 1) {
      const i = this.dust.cursor;
      this.dust.cursor = (this.dust.cursor + 1) % this.dust.count;

      const cx = center ? center.x : (this.randomVisual() - 0.5) * sizeX * 0.62;
      const cz = center ? center.z : (this.randomVisual() - 0.5) * sizeY * 0.62;
      const x = cx + (this.randomVisual() - 0.5) * spreadX;
      const z = cz + (this.randomVisual() - 0.5) * spreadY;

      this.dust.positions[i * 3 + 0] = x;
      this.dust.positions[i * 3 + 1] = groundY + this.randomVisual() * 0.22;
      this.dust.positions[i * 3 + 2] = z;

      this.dust.velocities[i * 3 + 0] = (this.randomVisual() - 0.5) * (0.8 + 1.8 * intensity);
      this.dust.velocities[i * 3 + 1] = 0.5 + this.randomVisual() * (0.6 + 1.0 * intensity);
      this.dust.velocities[i * 3 + 2] = (this.randomVisual() - 0.5) * (0.8 + 1.8 * intensity);

      this.dust.ages[i] = 0;
      this.dust.lifes[i] = 1.0 + this.randomVisual() * (1.2 + 1.2 * intensity);
      this.dust.active[i] = 1;
    }

    this.dust.geo.attributes.position.needsUpdate = true;
  }

  updateDust(dt) {
    if (!this.dust) {
      return;
    }

    let activeCount = 0;
    for (let i = 0; i < this.dust.count; i += 1) {
      if (!this.dust.active[i]) {
        continue;
      }
      activeCount += 1;

      this.dust.ages[i] += dt;
      const life = Math.max(this.dust.lifes[i], 1e-6);
      const a = this.dust.ages[i] / life;

      if (a >= 1) {
        this.dust.active[i] = 0;
        this.dust.positions[i * 3 + 1] = -999;
        continue;
      }

      this.dust.velocities[i * 3 + 1] -= 1.4 * dt;
      this.dust.velocities[i * 3 + 0] *= 0.985;
      this.dust.velocities[i * 3 + 2] *= 0.985;

      this.dust.positions[i * 3 + 0] += this.dust.velocities[i * 3 + 0] * dt;
      this.dust.positions[i * 3 + 1] += this.dust.velocities[i * 3 + 1] * dt;
      this.dust.positions[i * 3 + 2] += this.dust.velocities[i * 3 + 2] * dt;
    }

    this.dust.mat.opacity = clamp(activeCount / 180, 0, 0.35);
    this.dust.geo.attributes.position.needsUpdate = true;
  }

  setupCollapsibleSections() {
    if (!this.leftPanelEl) {
      return;
    }

    const sections = Array.from(this.leftPanelEl.querySelectorAll("section"));
    for (const section of sections) {
      const h2 = section.querySelector("h2");
      if (!h2) {
        continue;
      }
      h2.addEventListener("click", () => section.classList.toggle("collapsed"));
    }
  }

  setPanelVisibility(side, open) {
    if (!this.appEl) {
      return;
    }

    if (side === "left") {
      this.leftPanelOpen = !!open;
      this.appEl.classList.toggle("left-open", this.leftPanelOpen);
      if (this.ui.leftPanelToggle) {
        this.ui.leftPanelToggle.classList.toggle("active", this.leftPanelOpen);
      }
      if (this.ui.toggleLeftPanelBtn) {
        this.ui.toggleLeftPanelBtn.textContent = this.leftPanelOpen ? "Hide Panel" : "Open Panel";
      }
      return;
    }

    this.rightPanelOpen = !!open;
    this.appEl.classList.toggle("right-open", this.rightPanelOpen);
    if (this.ui.rightPanelToggle) {
      this.ui.rightPanelToggle.classList.toggle("active", this.rightPanelOpen);
    }
    if (this.ui.toggleRightPanelBtn) {
      this.ui.toggleRightPanelBtn.textContent = this.rightPanelOpen ? "Hide Panel" : "Open Panel";
    }
  }

  setMainViewMode(mode) {
    this.mainViewMode = mode === "plan" ? "plan" : "3d";
    if (!this.workspaceEl) {
      return;
    }

    const planMode = this.mainViewMode === "plan";
    this.workspaceEl.classList.toggle("plan-mode", planMode);
    if (this.ui.view3dBtn) {
      this.ui.view3dBtn.classList.toggle("active", !planMode);
    }
    if (this.ui.viewPlanBtn) {
      this.ui.viewPlanBtn.classList.toggle("active", planMode);
    }

    if (planMode) {
      this.updatePlanView();
    }
  }

  /**
   * Read the active palette out of the CSS custom properties on <body>.
   *
   * style.css is the single source of colour for the whole tool, including
   * the parts that are painted rather than styled: the Three.js scene, the
   * plan canvas, the response chart and the live section view. Those read
   * from here instead of hardcoding hex values, so changing display mode -
   * or editing a token - moves the drawn surfaces along with the DOM.
   *
   * Called once per display-mode change, never per frame.
   */
  readThemeTokens() {
    const cs = getComputedStyle(document.body);
    const read = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;

    const t = {
      bg: read("--q-bg", "#1a1a1a"),
      surface1: read("--q-surface-1", "#202020"),
      surface2: read("--q-surface-2", "#292929"),
      surface3: read("--q-surface-3", "#3a3a3a"),
      surface4: read("--q-surface-4", "#505050"),
      ink: read("--q-ink", "#f5f5f5"),
      muted: read("--q-muted", "#a8a8a3"),
      faint: read("--q-faint", "#888888"),
      line: read("--q-line", "rgba(245,245,245,0.14)"),
      lineStrong: read("--q-line-strong", "rgba(245,245,245,0.28)"),
      accent: read("--q-accent", "#c8102e"),
      accentActive: read("--q-accent-active", "#e0314b"),
      markOk: read("--q-mark-ok", "#3f8f63"),
      markWarn: read("--q-mark-warn", "#e08430"),
      markDanger: read("--q-mark-danger", "#e0314b"),
      textOk: read("--q-text-ok", "#5cb88a"),
      textWarn: read("--q-text-warn", "#e08430"),
      textDanger: read("--q-text-danger", "#ee5a6e"),
      sceneBg: read("--q-scene-bg", "#1a1a1a"),
      sceneFog: read("--q-scene-fog", "#1a1a1a"),
      sceneSky: read("--q-scene-sky", "#cececa"),
      sceneGround: read("--q-scene-ground", "#202020"),
      sceneLight: Number.parseFloat(read("--q-scene-light", "0.9")) || 0.9,
      elColumn: read("--q-el-column", "#cececa"),
      elWall: read("--q-el-wall", "#e3e3df"),
      elSurface: read("--q-el-surface", "#b8b8b3"),
      elEdge: read("--q-el-edge", "#1a1a1a"),
      gridNear: read("--q-grid-near", "#505050"),
      gridFar: read("--q-grid-far", "#1a1a1a"),
      waveCrest: read("--q-wave-crest", "#e0314b"),
      waveMid: read("--q-wave-mid", "#a8a8a3"),
      waveTrough: read("--q-wave-trough", "#505050"),
      heatWarm: read("--q-heat-warm", "#e08430"),
      heatHot: read("--q-heat-hot", "#e0314b"),
      fontUi: read("--q-font-ui", "sans-serif"),
      fontMono: read("--q-font-mono", "monospace"),
    };

    // Pre-built THREE colours for the hot paths (per-frame damage tinting).
    t.heatWarmColor = new THREE.Color(t.heatWarm);
    t.heatHotColor = new THREE.Color(t.heatHot);
    t.waveCrestColor = new THREE.Color(t.waveCrest);
    t.waveMidColor = new THREE.Color(t.waveMid);
    t.waveTroughColor = new THREE.Color(t.waveTrough);

    this.theme = t;
    return t;
  }

  /** Active palette, read lazily if a draw runs before the first mode set. */
  T() {
    return this.theme || this.readThemeTokens();
  }

  // --- Faz 5: Genişletilmiş 4-mod render sistemi ---
  setRenderMode(mode, emitStatus = false) {
    const validModes = ["dark", "light-theme", "hidden", "arctic"];
    this.renderMode = validModes.includes(mode) ? mode : "dark";

    // Buton aktif durumları
    // Eski butonlar (HTML'den kaldırıldıysa null olur)
    if (this.ui.renderDarkBtn) this.ui.renderDarkBtn.classList.toggle("active", this.renderMode === "dark");
    if (this.ui.renderLightBtn) this.ui.renderLightBtn.classList.toggle("active", this.renderMode === "light-theme");
    if (this.ui.renderHiddenBtn) this.ui.renderHiddenBtn.classList.toggle("active", this.renderMode === "hidden");
    if (this.ui.renderArcticBtn) this.ui.renderArcticBtn.classList.toggle("active", this.renderMode === "arctic");
    // Faz 5: Dropdown senkronizasyonu
    if (this.ui.renderModeSelect) this.ui.renderModeSelect.value = this.renderMode;

    // CSS light mode sınıfı — must run before the palette is read, since the
    // paper tokens live on these body classes.
    document.body.classList.toggle("light-mode", this.renderMode === "light-theme");
    document.body.classList.toggle("arctic-mode", this.renderMode === "arctic");
    document.body.classList.toggle("hidden-mode", this.renderMode === "hidden");

    this.readThemeTokens();

    // Sahne arka plan rengi ve ışıklandırma
    this.applyRenderModeScene();

    this.applyLayerVisibility();
    this.updateElementColors();
    this.updateGridColors();
    this.drawCapacityChart();
    if (this.mainViewMode === "plan") {
      this.updatePlanView();
    }

    if (emitStatus) {
      const names = { dark: "Dark", "light-theme": "Light", hidden: "Hidden Line", arctic: "Arctic" };
      this.setStatus(`3D view: ${names[this.renderMode]} mode active.`);
    }
  }

  applyRenderModeScene() {
    // Background, fog and lighting all come from the display mode's scene
    // tokens in style.css (--q-scene-*), so the 3D view and the surrounding
    // interface can never drift apart.
    const t = this.T();
    const hemi = this.scene.children.find((c) => c.isHemisphereLight);
    const sun = this.scene.children.find((c) => c.isDirectionalLight && c.intensity > 0.5);

    this.scene.background = new THREE.Color(t.sceneBg);

    if (hemi) {
      hemi.color.set(t.sceneSky);
      hemi.groundColor.set(t.sceneGround);
      hemi.intensity = this.renderMode === "dark" ? 0.9 : 1.15;
    }
    if (sun) {
      sun.intensity = t.sceneLight;
    }

    if (this.scene.fog) {
      this.scene.fog.color.set(t.sceneFog);
    }
  }

  getModeBaseColor(type) {
    // Element base colour per display mode; damage tinting (heat) is layered
    // on top of it. The tokens already reflect the active mode.
    const t = this.T();
    const map = { column: t.elColumn, wall: t.elWall, surface: t.elSurface };
    return new THREE.Color(map[type] || t.elColumn);
  }

  updateOverlayStartButton() {
    if (!this.ui.startOverlayBtn) {
      return;
    }

    if (this.sim.running && !this.sim.paused) {
      this.ui.startOverlayBtn.textContent = "Test Running";
      this.ui.startOverlayBtn.classList.add("active");
      return;
    }

    if (this.sim.running && this.sim.paused) {
      this.ui.startOverlayBtn.textContent = "Resume";
      this.ui.startOverlayBtn.classList.remove("active");
      return;
    }

    this.ui.startOverlayBtn.textContent = "Start Test";
    this.ui.startOverlayBtn.classList.remove("active");

    // Quick bar test butonu senkronizasyonu
    if (this.ui.sceneTestBtn) {
      if (this.sim.running && !this.sim.paused) {
        this.ui.sceneTestBtn.textContent = "⏹ Stop";
        this.ui.sceneTestBtn.classList.add("running");
      } else {
        this.ui.sceneTestBtn.textContent = "▶ Test";
        this.ui.sceneTestBtn.classList.remove("running");
      }
    }
  }

  setQuakeDirectionFromInput(emitStatus = false) {
    const angle = clamp(Number.parseFloat(this.ui.quakeDir?.value) || 0, 0, 360);
    const rad = (angle * Math.PI) / 180;
    this.fixedQuakeDir.set(Math.cos(rad), 0, Math.sin(rad)).normalize();

    if (this.ui.quakeDirLine) {
      this.ui.quakeDirLine.textContent = `Direction: ${angle.toFixed(0)}° (X+ reference, counterclockwise)`;
    }

    if (emitStatus) {
      this.setStatus(`Quake direction ${angle.toFixed(0)}° set.`);
    }
  }

  getIsolatorModel(type) {
    return ISOLATOR_MODELS[type] || ISOLATOR_MODELS.none;
  }

  getBeamKey(axis, ix, iy) {
    return `${axis}_${ix}_${iy}`;
  }

  getColumnOverride(key) {
    const baseB = clamp(Number.parseFloat(this.ui.colB?.value) || 0.4, 0.25, 1.0);
    const baseH = clamp(Number.parseFloat(this.ui.colH?.value) || 0.4, 0.25, 1.0);
    const o = this.columnOverrides.get(key);
    return {
      b: clamp(o?.b ?? baseB, 0.25, 1.0),
      h: clamp(o?.h ?? baseH, 0.25, 1.0),
      dx: clamp(o?.dx ?? 0, -1.5, 1.5),
      dz: clamp(o?.dz ?? 0, -1.5, 1.5),
      theta: clamp(o?.theta ?? 0, -180, 180),
    };
  }

  getColumnPlanPosition(ix, iy, xCoords, yCoords) {
    const o = this.columnOverrides.get(key2(ix, iy));
    return {
      x: xCoords[ix] + (o?.dx ?? 0),
      z: yCoords[iy] + (o?.dz ?? 0),
    };
  }

  resolveWallOrientationForKey(key, fallbackOrientation = "auto") {
    const override = this.columnWallOrientation.get(key);
    let orientation = override || fallbackOrientation || "auto";
    const { ix, iy } = splitKey2(key);

    if (orientation === "mixed") {
      return (ix + iy) % 2 === 0 ? "x" : "y";
    }

    if (orientation === "auto") {
      const spansX = this.params?.spansX || this.parseSpans(this.ui.spansX.value);
      const spansY = this.params?.spansY || this.parseSpans(this.ui.spansY.value);
      return spansX.reduce((a, b) => a + b, 0) >= spansY.reduce((a, b) => a + b, 0) ? "x" : "y";
    }

    return orientation === "y" ? "y" : "x";
  }

  updateSelectionModeButtonText() {
    if (!this.ui.toggleSelectModeBtn) {
      return;
    }
    const modeText =
      this.planEditMode === "beam"
        ? "Beam"
        : this.planEditMode === "column"
          ? "Column"
          : "Shear wall";
    this.ui.toggleSelectModeBtn.textContent = this.selectionMode
      ? `Selection: On (${modeText})`
      : "Selection: Off";
  }

  updateStructureModeButton() {
    if (!this.ui.structureModeBtn) {
      return;
    }
    this.ui.structureModeBtn.classList.toggle("active", this.structureMode);
    this.ui.structureModeBtn.textContent = this.structureMode ? "Structural Mode: On" : "Structural Mode";
  }

  applyStructureModePalette() {
    // Structural mode reads the load path, so it borrows the one green the
    // brand owns - the approval mark - and steps it by member role instead
    // of inventing a hue. On paper the token is darker, so the same ladder
    // lands as a dark-on-light drawing without a second palette.
    const okBase = new THREE.Color(this.T().markOk);
    const okLight = okBase.clone().lerp(new THREE.Color("#ffffff"), 0.46);
    const step = (k) => okBase.clone().lerp(okLight, clamp(k, 0, 1));

    const colA = step(1.0);
    const colB = step(0.78);
    const beamA = step(0.62);
    const beamB = step(0.34);
    const wallA = step(0.86);
    const wallB = step(0.56);
    const coreA = step(1.0);
    const found = step(0.08);
    const slab = step(0.5);
    const roof = step(0.4);
    const env = step(0.66);
    const win = step(0.92);
    const balc = step(0.3);
    const iso = step(0.46);
    const generic = step(0.56);

    const surfaceTone = (mesh) => {
      const role = mesh.userData?.stressRole;
      if (role === "window" || mesh.parent === this.windowGroup) {
        return win.clone();
      }
      if (role === "isolator" || mesh.parent === this.isolationGroup) {
        return iso.clone();
      }
      if (mesh.parent === this.foundationGroup) {
        return found.clone();
      }
      if (mesh.parent === this.slabGroup) {
        return slab.clone();
      }
      if (mesh.parent === this.roofGroup) {
        return roof.clone();
      }
      if (mesh.parent === this.envelopeGroup) {
        return env.clone();
      }
      if (mesh.parent === this.balconyGroup) {
        return balc.clone();
      }
      return generic.clone();
    };

    const setMemberColor = (member, target) => {
      member.baseColor.copy(target);
      if (!member.failed && !member.falling) {
        member.mesh.material.color.copy(target);
      }
      if (member.mesh.material.emissive) {
        member.mesh.material.emissive.set("#000000");
      }
    };

    for (let i = 0; i < this.columns.length; i += 1) {
      const m = this.columns[i];
      if (!m.defaultBaseColor) {
        m.defaultBaseColor = m.baseColor.clone();
      }
      const t = (i % 5) / 4;
      const target = this.structureMode ? colA.clone().lerp(colB, t) : m.defaultBaseColor.clone();
      setMemberColor(m, target);
    }

    for (let i = 0; i < this.beams.length; i += 1) {
      const m = this.beams[i];
      if (!m.defaultBaseColor) {
        m.defaultBaseColor = m.baseColor.clone();
      }
      const t = (i % 6) / 5;
      const target = this.structureMode ? beamA.clone().lerp(beamB, t) : m.defaultBaseColor.clone();
      setMemberColor(m, target);
    }

    for (let i = 0; i < this.walls.length; i += 1) {
      const w = this.walls[i];
      if (!w.defaultBaseColor) {
        w.defaultBaseColor = w.baseColor.clone();
      }
      let target = w.defaultBaseColor.clone();
      if (this.structureMode) {
        const t = (i % 5) / 4;
        if (w.source === "core") {
          target = coreA.clone().lerp(wallA, 0.2 + 0.5 * t);
        } else {
          target = wallA.clone().lerp(wallB, t);
        }
      }
      w.baseColor.copy(target);
      if (!w.failed && !w.falling) {
        w.mesh.material.color.copy(target);
      }
      if (w.mesh.material.emissive) {
        w.mesh.material.emissive.set("#000000");
      }
    }

    for (const mesh of this.surfaceMeshes) {
      if (!mesh?.material?.color) {
        continue;
      }
      if (!mesh.userData.defaultStressBaseColor && mesh.userData.stressBaseColor) {
        mesh.userData.defaultStressBaseColor = mesh.userData.stressBaseColor.clone();
      }
      if (!mesh.userData.defaultStressBaseColor) {
        mesh.userData.defaultStressBaseColor = mesh.material.color.clone();
      }
      if (!mesh.userData.stressBaseColor) {
        mesh.userData.stressBaseColor = mesh.material.color.clone();
      }

      const role = mesh.userData?.stressRole;
      if (role === "frame" || role === "wall") {
        continue;
      }

      const target = this.structureMode ? surfaceTone(mesh) : mesh.userData.defaultStressBaseColor.clone();
      mesh.userData.stressBaseColor.copy(target);
      if (!mesh.userData.falling) {
        mesh.material.color.copy(target);
      }
      if (mesh.material.emissive) {
        mesh.material.emissive.set("#000000");
      }
    }
  }

  setStructureMode(enabled, emitStatus = false) {
    this.structureMode = !!enabled;
    this.updateStructureModeButton();
    this.applyStructureModePalette();
    this.updateElementColors();
    if (emitStatus) {
      this.setStatus(this.structureMode ? "Structural mode on: members tinted green." : "Structural mode off.");
    }
  }

  setPlanEditMode(mode, emitStatus = false) {
    const m = mode === "column" || mode === "beam" ? mode : "wall";
    this.planEditMode = m;

    if (this.ui.planEditMode && this.ui.planEditMode.value !== m) {
      this.ui.planEditMode.value = m;
    }

    if (!this.selectionMode) {
      this.selectionMode = true;
    }
    this.updateSelectionModeButtonText();

    if (this.ui.planModeLine) {
      if (m === "beam") {
        this.ui.planModeLine.textContent = "Mode: beam editing (click a beam to delete/add).";
      } else if (m === "column") {
        this.ui.planModeLine.textContent = "Mode: single-column editing (select a column, apply values).";
      } else {
        this.ui.planModeLine.textContent = "Mode: shear-wall selection (click a column).";
      }
    }

    if (emitStatus) {
      if (m === "beam") {
        this.setStatus("Plan editor mode: beam editing.");
      } else if (m === "column") {
        this.setStatus("Plan editor mode: single-column editing.");
      } else {
        this.setStatus("Plan editor mode: shear-wall selection.");
      }
    }

    if (m !== "column") {
      this.planDragState = null;
      this.planGumball = null;
    }

    this.syncSelectedColumnEditor();
    this.updatePlanView();
  }

  syncSelectedColumnEditor() {
    if (!this.ui.selectedColumnLine) {
      return;
    }

    if (!this.selectedColumnKey) {
      this.ui.selectedColumnLine.textContent = "Selected column: -";
      return;
    }

    const o = this.getColumnOverride(this.selectedColumnKey);
    this.ui.selectedColumnLine.textContent = `Selected column: ${this.selectedColumnKey}`;

    if (this.ui.singleColB) {
      this.ui.singleColB.value = o.b.toFixed(2);
    }
    if (this.ui.singleColH) {
      this.ui.singleColH.value = o.h.toFixed(2);
    }
    if (this.ui.singleColDx) {
      this.ui.singleColDx.value = o.dx.toFixed(2);
    }
    if (this.ui.singleColDz) {
      this.ui.singleColDz.value = o.dz.toFixed(2);
    }
    if (this.ui.singleColRot) {
      this.ui.singleColRot.value = o.theta.toFixed(0);
    }
    if (this.ui.singleWallOrientation) {
      this.ui.singleWallOrientation.value = this.columnWallOrientation.get(this.selectedColumnKey) || "auto";
    }
  }

  selectColumnForEditing(key, emitStatus = false) {
    this.selectedColumnKey = key || null;
    this.syncSelectedColumnEditor();
    if (emitStatus && this.selectedColumnKey) {
      this.setStatus(`Selected column: ${this.selectedColumnKey}. Edit and apply.`);
    }
    this.updatePlanView();
  }

  upsertColumnOverride(key, values) {
    if (!key) {
      return;
    }
    const baseB = clamp(Number.parseFloat(this.ui.colB?.value) || 0.4, 0.25, 1.0);
    const baseH = clamp(Number.parseFloat(this.ui.colH?.value) || 0.4, 0.25, 1.0);
    const b = clamp(values?.b ?? baseB, 0.25, 1.0);
    const h = clamp(values?.h ?? baseH, 0.25, 1.0);
    const dx = clamp(values?.dx ?? 0, -1.5, 1.5);
    const dz = clamp(values?.dz ?? 0, -1.5, 1.5);
    const theta = clamp(values?.theta ?? 0, -180, 180);
    const nearDefault =
      Math.abs(b - baseB) < 1e-4 &&
      Math.abs(h - baseH) < 1e-4 &&
      Math.abs(dx) < 1e-4 &&
      Math.abs(dz) < 1e-4 &&
      Math.abs(theta) < 1e-4;
    if (nearDefault) {
      this.columnOverrides.delete(key);
      return;
    }
    this.columnOverrides.set(key, { b, h, dx, dz, theta });
  }

  applySelectedColumnEdit() {
    if (!this.selectedColumnKey) {
      this.setStatus("Select a column on the plan first.");
      return;
    }

    const baseB = clamp(Number.parseFloat(this.ui.colB?.value) || 0.4, 0.25, 1.0);
    const baseH = clamp(Number.parseFloat(this.ui.colH?.value) || 0.4, 0.25, 1.0);
    const b = clamp(Number.parseFloat(this.ui.singleColB?.value) || baseB, 0.25, 1.0);
    const h = clamp(Number.parseFloat(this.ui.singleColH?.value) || baseH, 0.25, 1.0);
    const dx = clamp(Number.parseFloat(this.ui.singleColDx?.value) || 0, -1.5, 1.5);
    const dz = clamp(Number.parseFloat(this.ui.singleColDz?.value) || 0, -1.5, 1.5);
    const theta = clamp(Number.parseFloat(this.ui.singleColRot?.value) || 0, -180, 180);
    this.upsertColumnOverride(this.selectedColumnKey, { b, h, dx, dz, theta });

    const wallOri = this.ui.singleWallOrientation?.value || "auto";
    if (wallOri === "auto") {
      this.columnWallOrientation.delete(this.selectedColumnKey);
    } else {
      this.columnWallOrientation.set(this.selectedColumnKey, wallOri);
    }

    this.syncSelectedColumnEditor();
    this.buildModel();
    this.setStatus(`Column ${this.selectedColumnKey} individual settings applied.`);
  }

  resetSelectedColumnEdit() {
    if (!this.selectedColumnKey) {
      this.setStatus("Select a column on the plan first.");
      return;
    }

    this.columnOverrides.delete(this.selectedColumnKey);
    this.columnWallOrientation.delete(this.selectedColumnKey);
    this.syncSelectedColumnEditor();
    this.buildModel();
    this.setStatus(`Column ${this.selectedColumnKey} reset to defaults.`);
  }

  clearBeamOverrides() {
    this.disabledBeams.clear();
    this.buildModel();
    this.setStatus("Beam edits reset.");
  }

  hideHelpOverlay() {
    if (!this.ui.helpOverlay) {
      return;
    }
    this.ui.helpOverlay.classList.add("hidden");
  }

  showHelpOverlay() {
    if (!this.ui.helpOverlay) {
      return;
    }
    this.ui.helpOverlay.classList.remove("hidden");
  }

  pointSegmentDistance(px, py, x1, y1, x2, y2) {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const wx = px - x1;
    const wy = py - y1;
    const c1 = vx * wx + vy * wy;
    const c2 = vx * vx + vy * vy;
    const t = c2 > 1e-9 ? clamp(c1 / c2, 0, 1) : 0;
    const cx = x1 + t * vx;
    const cy = y1 + t * vy;
    return Math.hypot(px - cx, py - cy);
  }

  toggleManualWallByKey(key) {
    if (!key) {
      return false;
    }
    if (this.manualWallColumns.has(key)) {
      this.manualWallColumns.delete(key);
      return false;
    }
    this.manualWallColumns.add(key);
    return true;
  }

  findSelectableObject(obj) {
    let n = obj;
    while (n) {
      if (n.userData && n.userData.selectKey) {
        return n;
      }
      n = n.parent;
    }
    return null;
  }

  onSceneClick(event) {
    if (!this.selectionMode || this.mainViewMode !== "3d" || this.isOrbiting || this.planEditMode !== "wall") {
      return;
    }

    if (!this.canvas || !this.camera) {
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) {
      return;
    }

    this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const targets = [...this.frameGroup.children, ...this.wallGroup.children];
    const hits = this.raycaster.intersectObjects(targets, true);
    if (hits.length === 0) {
      return;
    }

    let picked = null;
    for (const h of hits) {
      const cand = this.findSelectableObject(h.object);
      if (cand?.userData?.selectKey) {
        picked = cand;
        break;
      }
    }
    if (!picked?.userData?.selectKey) {
      return;
    }

    const key = picked.userData.selectKey;
    const added = this.toggleManualWallByKey(key);

    this.buildActiveWallColumnsPreview();
    this.updateWallSelectionInfo();
    this.buildModel();
    this.setStatus(added ? `3D selection: ${key} converted to a shear wall.` : `3D selection: ${key} restored to a column.`);
  }

  bindUI() {
    if (this.ui.reportCloseBtn) {
      this.ui.reportCloseBtn.addEventListener("click", () => this.hideFinalReport());
    }
    if (this.ui.helpCloseBtn) {
      this.ui.helpCloseBtn.addEventListener("click", () => this.hideHelpOverlay());
    }
    if (this.ui.helpBtn) {
      this.ui.helpBtn.addEventListener("click", () => this.showHelpOverlay());
    }
    if (this.ui.helpOverlay) {
      this.ui.helpOverlay.addEventListener("click", (ev) => {
        if (ev.target === this.ui.helpOverlay) {
          this.hideHelpOverlay();
        }
      });
    }

    if (this.ui.startOverlayBtn) {
      this.ui.startOverlayBtn.addEventListener("click", () => this.startEarthquake());
    }

    // --- Quick Bar: 3D sahne içi kontroller ---
    if (this.ui.sceneTestBtn) {
      this.ui.sceneTestBtn.addEventListener("click", () => {
        if (this.sim.running && !this.sim.paused) {
          // Durdur — reset
          this.hideFinalReport();
          this.buildModel();
          this.ui.sceneTestBtn.textContent = "▶ Test";
          this.ui.sceneTestBtn.classList.remove("running");
        } else if (this.sim.running && this.sim.paused) {
          // Devam et
          this.sim.paused = false;
          this.ui.pauseBtn.textContent = "Pause";
          this.updateOverlayStartButton();
          this.ui.sceneTestBtn.textContent = "⏹ Stop";
          this.ui.sceneTestBtn.classList.add("running");
        } else {
          // Başlat
          this.startEarthquake();
          this.ui.sceneTestBtn.textContent = "⏹ Stop";
          this.ui.sceneTestBtn.classList.add("running");
        }
      });
    }
    if (this.ui.sceneQuakeSelect) {
      this.ui.sceneQuakeSelect.addEventListener("change", () => {
        const val = this.ui.sceneQuakeSelect.value;
        if (this.ui.quakeRecord) {
          this.ui.quakeRecord.value = val;
          this.ui.quakeRecord.dispatchEvent(new Event("change"));
        }
      });
    }
    if (this.ui.sceneAnimModeBtn) {
      this.ui.sceneAnimModeBtn.addEventListener("click", () => {
        if (this.animMode === "exaggerated") {
          this.animMode = "realistic";
          this.visualScale = 1;
          this.ui.sceneAnimModeBtn.textContent = "🎯 Real";
          this.ui.sceneAnimModeBtn.title = "Now: real-scale animation (click for exaggerated mode)";
        } else {
          this.animMode = "exaggerated";
          this.visualScale = 30;
          this.ui.sceneAnimModeBtn.textContent = "🎬 Exaggerated";
          this.ui.sceneAnimModeBtn.title = "Now: exaggerated animation (click for real-scale mode)";
        }
      });
    }

    if (this.ui.structureModeBtn) {
      this.ui.structureModeBtn.addEventListener("click", () => this.setStructureMode(!this.structureMode, true));
    }
    if (this.ui.view3dBtn) {
      this.ui.view3dBtn.addEventListener("click", () => this.setMainViewMode("3d"));
    }
    if (this.ui.viewPlanBtn) {
      this.ui.viewPlanBtn.addEventListener("click", () => this.setMainViewMode("plan"));
    }
    // Eski 4 mod butonları (HTML'den kaldırıldıysa null olur)
    if (this.ui.renderDarkBtn) {
      this.ui.renderDarkBtn.addEventListener("click", () => this.setRenderMode("dark", true));
    }
    if (this.ui.renderLightBtn) {
      this.ui.renderLightBtn.addEventListener("click", () => this.setRenderMode("light-theme", true));
    }
    if (this.ui.renderHiddenBtn) {
      this.ui.renderHiddenBtn.addEventListener("click", () => this.setRenderMode("hidden", true));
    }
    if (this.ui.renderArcticBtn) {
      this.ui.renderArcticBtn.addEventListener("click", () => this.setRenderMode("arctic", true));
    }
    // Faz 5: Render mode dropdown
    if (this.ui.renderModeSelect) {
      this.ui.renderModeSelect.addEventListener("change", () => {
        this.setRenderMode(this.ui.renderModeSelect.value, true);
      });
    }
    // Faz 5: Toolbar katman toggle butonları
    if (this.ui.tbWaves) {
      this.ui.tbWaves.addEventListener("click", () => {
        this.ui.layerWaves.checked = !this.ui.layerWaves.checked;
        this.ui.tbWaves.classList.toggle("active", this.ui.layerWaves.checked);
        this.applyLayerVisibility();
      });
    }
    if (this.ui.tbGround) {
      this.ui.tbGround.addEventListener("click", () => {
        this.ui.layerGround.checked = !this.ui.layerGround.checked;
        this.ui.tbGround.classList.toggle("active", this.ui.layerGround.checked);
        this.applyLayerVisibility();
      });
    }
    if (this.ui.tbWireframe) {
      this.ui.tbWireframe.addEventListener("click", () => {
        this.ui.wireframeMode.checked = !this.ui.wireframeMode.checked;
        this.ui.tbWireframe.classList.toggle("active", this.ui.wireframeMode.checked);
        this.applyLayerVisibility();
      });
    }
    if (this.ui.leftPanelToggle) {
      this.ui.leftPanelToggle.addEventListener("click", () => this.setPanelVisibility("left", !this.leftPanelOpen));
    }
    if (this.ui.rightPanelToggle) {
      this.ui.rightPanelToggle.addEventListener("click", () => this.setPanelVisibility("right", !this.rightPanelOpen));
    }
    if (this.ui.toggleLeftPanelBtn) {
      this.ui.toggleLeftPanelBtn.addEventListener("click", () => this.setPanelVisibility("left", !this.leftPanelOpen));
    }
    if (this.ui.toggleRightPanelBtn) {
      this.ui.toggleRightPanelBtn.addEventListener("click", () => this.setPanelVisibility("right", !this.rightPanelOpen));
    }

    // Mobil backdrop — tıklayınca açık paneli kapat
    const backdrop = document.getElementById("panelBackdrop");
    if (backdrop) {
      backdrop.addEventListener("click", () => {
        if (this.leftPanelOpen) this.setPanelVisibility("left", false);
        if (this.rightPanelOpen) this.setPanelVisibility("right", false);
      });
    }

    // Mobil panel kapat butonları (panel alt çubuğu)
    document.querySelectorAll(".panel-close-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const side = btn.getAttribute("data-close");
        if (side === "left") this.setPanelVisibility("left", false);
        if (side === "right") this.setPanelVisibility("right", false);
      });
    });

    this.ui.buildBtn.addEventListener("click", () => {
      this.hideFinalReport();
      this.buildModel();
    });
    this.ui.startBtn.addEventListener("click", () => this.startEarthquake());

    this.ui.pauseBtn.addEventListener("click", () => {
      if (!this.sim.running) {
        return;
      }
      this.sim.paused = !this.sim.paused;
      this.ui.pauseBtn.textContent = this.sim.paused ? "Resume" : "Pause";
      this.setStatus(this.sim.paused ? "Simulation paused." : "Simulation resumed.");
      this.updateOverlayStartButton();
    });

    this.ui.resetBtn.addEventListener("click", () => {
      this.hideFinalReport();
      this.buildModel();
    });
    this.ui.quickTestBtn.addEventListener("click", () => this.runQuickArchitectTest());

    this.ui.toggleSelectModeBtn.addEventListener("click", () => {
      this.selectionMode = !this.selectionMode;
      this.updateSelectionModeButtonText();
      this.setStatus(
        this.selectionMode
          ? "Selection mode active on plan or 3D view."
          : "Column selection mode off.",
      );
    });

    this.ui.clearWallSelectionBtn.addEventListener("click", () => {
      this.manualWallColumns.clear();
      this.updateWallSelectionInfo();
      this.buildModel();
      this.setStatus("Shear-wall column selection cleared.");
    });

    if (this.ui.planEditMode) {
      this.ui.planEditMode.addEventListener("change", () => this.setPlanEditMode(this.ui.planEditMode.value, true));
    }
    if (this.ui.applyColEditBtn) {
      this.ui.applyColEditBtn.addEventListener("click", () => this.applySelectedColumnEdit());
    }
    if (this.ui.resetColEditBtn) {
      this.ui.resetColEditBtn.addEventListener("click", () => this.resetSelectedColumnEdit());
    }
    if (this.ui.clearBeamOverridesBtn) {
      this.ui.clearBeamOverridesBtn.addEventListener("click", () => this.clearBeamOverrides());
    }

    this.ui.autoQuake.addEventListener("change", () => {
      if (this.ui.autoQuake.checked && this.ui.quakeRecord && this.ui.quakeRecord.value !== "synthetic") {
        this.ui.quakeRecord.value = "synthetic";
        this.syncQuakeRecordPreset(false, false);
      }
      this.syncAutoUIState();
      if (this.ui.autoQuake.checked) {
        this.applyAutoQuakeFromInputs(true);
      }
    });

    this.ui.autoCalcBtn.addEventListener("click", () => this.applyAutoQuakeFromInputs(true));

    [
      this.ui.magnitude,
      this.ui.proximity,
      this.ui.soilAllow,
      this.ui.soilVs,
      this.ui.foundationType,
      this.ui.isolatorType,
      this.ui.isolatorPeriod,
      this.ui.isolatorDamping,
      this.ui.soilPreset,
      this.ui.quakeRecord,
      this.ui.quakeDir,
    ].forEach((el) => {
      el.addEventListener("change", () => {
        if (el === this.ui.soilPreset) {
          this.syncSoilPreset(true);
        }
        if (el === this.ui.isolatorType || el === this.ui.isolatorPeriod || el === this.ui.isolatorDamping) {
          this.updateIsolatorLinePreview();
        }
        if (el === this.ui.quakeDir) {
          this.setQuakeDirectionFromInput(true);
        }
        if (el === this.ui.quakeRecord) {
          this.syncQuakeRecordPreset(true, true);
          // Quick bar dropdown senkronize et
          if (this.ui.sceneQuakeSelect) {
            this.ui.sceneQuakeSelect.value = this.ui.quakeRecord.value;
          }
        }
        if (this.ui.autoQuake.checked) {
          this.applyAutoQuakeFromInputs(false);
        }
      });
    });

    // FAZ G.4: Bina ön tanımlı değişikliğinde form doldur + otobuild
    if (this.ui.buildingPreset) {
      this.ui.buildingPreset.addEventListener("change", () => this.applyBuildingPreset(true));
    }

    // Herhangi bir form alanı manuel değiştirildiğinde preset "Custom"'e dönsün
    const presetResetFields = [
      this.ui.floors, this.ui.basements, this.ui.storyHeight,
      this.ui.spansX, this.ui.spansY, this.ui.colB, this.ui.colH,
      this.ui.beamB, this.ui.beamH, this.ui.fck, this.ui.fy, this.ui.rho,
    ];
    presetResetFields.forEach(el => {
      if (!el) return;
      el.addEventListener("input", () => {
        if (this.ui.buildingPreset && this.ui.buildingPreset.value !== "custom") {
          this.ui.buildingPreset.value = "custom";
          if (this.ui.presetDescLine) this.ui.presetDescLine.textContent = "Preset: uses manual settings.";
        }
      });
    });

    if (this.ui.defectPreset) {
      this.ui.defectPreset.addEventListener("change", () => this.applyDefectPreset(true));
    }
    [this.ui.stirrupFault, this.ui.concreteVariance, this.ui.segregationLevel, this.ui.rebarDeficit, this.ui.cutGroundColumns].forEach((el) => {
      if (!el) {
        return;
      }
      el.addEventListener("change", () => {
        if (this.ui.defectPreset) {
          this.ui.defectPreset.value = "custom";
        }
        this.updateDefectLinePreview(true);
        this.updatePlanView();
      });
    });

    if (this.ui.quakeDir) {
      this.ui.quakeDir.addEventListener("input", () => this.setQuakeDirectionFromInput(false));
    }

    [
      this.ui.spansX,
      this.ui.spansY,
      this.ui.floors,
      this.ui.basements,
      this.ui.deadLoad,
      this.ui.liveLoad,
      this.ui.wallCount,
      this.ui.wallOrientation,
      this.ui.autoBasementWalls,
      this.ui.useCore,
      this.ui.coreSizeX,
      this.ui.coreSizeY,
      this.ui.isolatorType,
      this.ui.isolatorPeriod,
      this.ui.isolatorDamping,
      this.ui.defectPreset,
      this.ui.stirrupFault,
      this.ui.concreteVariance,
      this.ui.segregationLevel,
      this.ui.rebarDeficit,
      this.ui.cutGroundColumns,
      this.ui.quakeRecord,
    ].forEach((el) => {
      el.addEventListener("change", () => {
        this.updateAxisInfoLine();
        this.buildActiveWallColumnsPreview();
        this.syncSelectedColumnEditor();
        this.updatePlanView();
      });
    });

    [
      this.ui.layerFoundation,
      this.ui.layerFrame,
      this.ui.layerEdges,
      this.ui.wireframeMode,
      this.ui.layerShearWalls,
      this.ui.layerRebar,
      this.ui.layerSlabs,
      this.ui.layerRoof,
      this.ui.layerWalls,
      this.ui.layerWindows,
      this.ui.layerBalconies,
      this.ui.layerGround,
    ].filter(Boolean).forEach((el) => el.addEventListener("change", () => this.applyLayerVisibility()));

    this.planCanvas.addEventListener("click", (ev) => this.onPlanClick(ev));
    this.planCanvas.addEventListener("mousedown", (ev) => this.onPlanPointerDown(ev));
    this.planCanvas.addEventListener("mousemove", (ev) => this.onPlanPointerMove(ev));
    this.planCanvas.addEventListener("mouseleave", (ev) => this.onPlanPointerUp(ev));
    window.addEventListener("mouseup", (ev) => this.onPlanPointerUp(ev));
    this.canvas.addEventListener("click", (ev) => this.onSceneClick(ev));

    window.addEventListener("resize", () => {
      this.onResize();
      this.updatePlanView();
    });
  }

  getPlanPointer(event) {
    if (!this.planCanvas) {
      return { x: 0, y: 0 };
    }
    const rect = this.planCanvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * (this.planCanvas.width / rect.width);
    const y = (event.clientY - rect.top) * (this.planCanvas.height / rect.height);
    return { x, y };
  }

  detectPlanGumballHit(pt) {
    if (!this.planGumball) {
      return null;
    }
    const g = this.planGumball;
    const dCenter = Math.hypot(pt.x - g.cx, pt.y - g.cy);
    if (dCenter <= g.handleR + 2) {
      return "move";
    }
    if (Math.hypot(pt.x - g.bx, pt.y - g.by) <= g.handleR + 2) {
      return "resizeB";
    }
    if (Math.hypot(pt.x - g.hx, pt.y - g.hy) <= g.handleR + 2) {
      return "resizeH";
    }
    if (Math.abs(dCenter - g.ringR) <= 7) {
      return "rotate";
    }
    return null;
  }

  onPlanPointerDown(event) {
    if (!this.selectionMode || this.mainViewMode !== "plan" || this.planEditMode !== "column" || !this.selectedColumnKey) {
      return;
    }

    const pt = this.getPlanPointer(event);
    const mode = this.detectPlanGumballHit(pt);
    if (!mode) {
      return;
    }

    const g = this.planGumball;
    const o = this.getColumnOverride(this.selectedColumnKey);
    this.planDragState = {
      mode,
      key: this.selectedColumnKey,
      startX: pt.x,
      startY: pt.y,
      start: { ...o },
      centerX: g.cx,
      centerY: g.cy,
      startAngle: Math.atan2(pt.y - g.cy, pt.x - g.cx),
      ux: { ...g.ux },
      uy: { ...g.uy },
      pxPerM: Math.max(g.pxPerM, 1e-6),
      pyPerM: Math.max(g.pyPerM, 1e-6),
    };
    this.planDragConsumed = false;
    event.preventDefault();
  }

  onPlanPointerMove(event) {
    if (!this.planDragState) {
      if (this.mainViewMode === "plan" && this.planEditMode === "column" && this.selectionMode && this.selectedColumnKey) {
        const mode = this.detectPlanGumballHit(this.getPlanPointer(event));
        if (mode === "move") {
          this.planCanvas.style.cursor = "move";
        } else if (mode === "resizeB" || mode === "resizeH") {
          this.planCanvas.style.cursor = "ew-resize";
        } else if (mode === "rotate") {
          this.planCanvas.style.cursor = "crosshair";
        } else {
          this.planCanvas.style.cursor = "default";
        }
      } else if (this.planCanvas) {
        this.planCanvas.style.cursor = "default";
      }
      return;
    }

    const st = this.planDragState;
    const pt = this.getPlanPointer(event);
    let b = st.start.b;
    let h = st.start.h;
    let dx = st.start.dx;
    let dz = st.start.dz;
    let theta = st.start.theta;

    const dpx = pt.x - st.startX;
    const dpy = pt.y - st.startY;

    if (st.mode === "move") {
      dx = st.start.dx + dpx / st.pxPerM;
      dz = st.start.dz - dpy / st.pyPerM;
    } else if (st.mode === "resizeB") {
      const proj = dpx * st.ux.x + dpy * st.ux.y;
      b = st.start.b + (2 * proj) / st.pxPerM;
    } else if (st.mode === "resizeH") {
      const proj = -(dpx * st.uy.x + dpy * st.uy.y);
      h = st.start.h + (2 * proj) / st.pyPerM;
    } else if (st.mode === "rotate") {
      const ang = Math.atan2(pt.y - st.centerY, pt.x - st.centerX);
      const deltaDeg = ((ang - st.startAngle) * 180) / Math.PI;
      theta = st.start.theta - deltaDeg;
    }

    this.upsertColumnOverride(st.key, { b, h, dx, dz, theta });
    if (st.key === this.selectedColumnKey) {
      const o = this.getColumnOverride(st.key);
      if (this.ui.singleColB) this.ui.singleColB.value = o.b.toFixed(2);
      if (this.ui.singleColH) this.ui.singleColH.value = o.h.toFixed(2);
      if (this.ui.singleColDx) this.ui.singleColDx.value = o.dx.toFixed(2);
      if (this.ui.singleColDz) this.ui.singleColDz.value = o.dz.toFixed(2);
      if (this.ui.singleColRot) this.ui.singleColRot.value = o.theta.toFixed(0);
    }
    this.planDragConsumed = true;
    this.updatePlanView();
    if (this.planCanvas) {
      this.planCanvas.style.cursor = st.mode === "move" ? "move" : st.mode === "rotate" ? "crosshair" : "ew-resize";
    }
    event.preventDefault();
  }

  onPlanPointerUp() {
    if (!this.planDragState) {
      return;
    }
    const consumed = this.planDragConsumed;
    const key = this.planDragState.key;
    this.planDragState = null;
    if (this.planCanvas) {
      this.planCanvas.style.cursor = "default";
    }
    if (!consumed) {
      return;
    }
    this.syncSelectedColumnEditor();
    this.buildModel();
    this.setStatus(`Column ${key} updated via gumball.`);
  }

  onPlanClick(event) {
    if (this.planDragConsumed) {
      this.planDragConsumed = false;
      return;
    }

    if (!this.selectionMode) {
      return;
    }

    const pt = this.getPlanPointer(event);
    const x = pt.x;
    const y = pt.y;

    if (this.planEditMode === "beam") {
      if (this.planBeamHits.length === 0) {
        return;
      }

      let best = null;
      let bestDist = 1e9;
      for (const seg of this.planBeamHits) {
        const d = this.pointSegmentDistance(x, y, seg.x1, seg.y1, seg.x2, seg.y2);
        if (d < bestDist) {
          bestDist = d;
          best = seg;
        }
      }

      if (!best || bestDist > 12) {
        return;
      }

      const wasDisabled = this.disabledBeams.has(best.key);
      if (wasDisabled) {
        this.disabledBeams.delete(best.key);
      } else {
        this.disabledBeams.add(best.key);
      }

      this.buildModel();
      this.setStatus(wasDisabled ? `Beam ${best.key} restored.` : `Beam ${best.key} removed.`);
      return;
    }

    if (this.planHitPoints.length === 0) {
      return;
    }

    let best = null;
    let bestDist = 1e9;

    for (const pt of this.planHitPoints) {
      const d = Math.hypot(x - pt.px, y - pt.py);
      if (d < bestDist) {
        bestDist = d;
        best = pt;
      }
    }

    const hitTol = this.planEditMode === "column" ? 24 : 14;
    if (!best || bestDist > hitTol) {
      return;
    }

    if (this.planEditMode === "column") {
      this.selectColumnForEditing(best.key, true);
      return;
    }

    const added = this.toggleManualWallByKey(best.key);
    this.buildActiveWallColumnsPreview();
    this.updateWallSelectionInfo();
    this.buildModel();
    this.setStatus(added ? `Plan selection: ${best.key} converted to a shear wall.` : `Plan selection: ${best.key} restored to a column.`);
  }

  syncAutoUIState() {
    const auto = this.ui.autoQuake.checked;
    this.ui.pga.disabled = auto;
    this.ui.quakeT.disabled = auto;
    this.ui.damping.disabled = auto;
    this.ui.duration.disabled = auto;
    if (this.ui.quakeRecord) {
      this.ui.quakeRecord.disabled = auto;
    }
  }

  syncSoilPreset(emitStatus) {
    const presetKey = this.ui.soilPreset.value;

    if (presetKey !== "custom") {
      const s = SOIL_PRESETS[presetKey] || SOIL_PRESETS.medium;
      this.ui.soilAllow.value = s.qAllow.toFixed(0);
      this.ui.soilVs.value = s.vs30.toFixed(0);
      this.ui.soilAllow.disabled = true;
      this.ui.soilVs.disabled = true;

      this.ui.soilPresetLine.textContent = `Preset: ${s.name} (q_allow=${s.qAllow} kPa, Vs30=${s.vs30} m/s)`;

      if (emitStatus) {
        this.setStatus(`${s.name} preset values applied.`);
      }
      return;
    }

    this.ui.soilAllow.disabled = false;
    this.ui.soilVs.disabled = false;
    const vsVal = Number.parseFloat(this.ui.soilVs.value) || 360;
    const sc = getTBDYSoilClass(vsVal);
    this.ui.soilPresetLine.textContent = `Custom soil — TBDY-2018: ${sc.cls} (${sc.label}, FS=${sc.FS.toFixed(2)})`;

    if (emitStatus) {
      this.setStatus(`Custom soil mode active. TBDY-2018 class: ${sc.cls}`);
    }
  }

  updateIsolatorLinePreview() {
    if (!this.ui.isolatorLine) {
      return;
    }
    const type = this.ui.isolatorType?.value || "none";
    const m = this.getIsolatorModel(type);
    const t = clamp(Number.parseFloat(this.ui.isolatorPeriod?.value) || 2.2, 0.8, 4.0);
    const d = clamp(Number.parseFloat(this.ui.isolatorDamping?.value) || 0.18, 0.05, 0.35);
    if (type === "none") {
      this.ui.isolatorLine.textContent = "Isolator: Off";
      return;
    }
    this.ui.isolatorLine.textContent = `Isolator: ${m.name} | T=${t.toFixed(2)}s | ξ=${d.toFixed(2)}`;
  }

  getEarthquakeRecord(key) {
    return EARTHQUAKE_RECORDS[key] || EARTHQUAKE_RECORDS.synthetic;
  }

  syncQuakeRecordPreset(emitStatus, setDefaults = true) {
    if (!this.ui.quakeRecord) {
      return;
    }

    const key = this.ui.quakeRecord.value || "synthetic";
    const rec = this.getEarthquakeRecord(key);

    if (this.ui.quakeRecordLine) {
      this.ui.quakeRecordLine.textContent = `Record: ${rec.name}`;
    }

    if (setDefaults && key !== "synthetic") {
      // Tarihsel deprem secildi — autoQuake kapat, kayit parametrelerini yukle
      if (this.ui.autoQuake?.checked) {
        this.ui.autoQuake.checked = false;
        this.syncAutoUIState();
      }
      this.ui.pga.value = rec.defaultPga.toFixed(2);
      this.ui.quakeT.value = rec.defaultT.toFixed(2);
      this.ui.duration.value = rec.defaultDuration.toFixed(1);
      this.ui.damping.value = rec.defaultDamping.toFixed(3);
      if (this.ui.autoLine) {
        this.ui.autoLine.textContent = `${rec.shortName} synthetic (record-inspired) waveform loaded.`;
      }
    } else if (setDefaults && key === "synthetic") {
      // Sentetik'e geri donuldu — autoQuake tekrar ac
      if (this.ui.autoQuake && !this.ui.autoQuake.checked) {
        this.ui.autoQuake.checked = true;
        this.syncAutoUIState();
        this.applyAutoQuakeFromInputs(false);
      }
    }

    if (emitStatus) {
      this.setStatus(key === "synthetic" ? "Synthetic quake wave mode active." : `${rec.shortName} synthetic (record-inspired) waveform active.`);
    }
  }

  // ============ FAZ G.4: Bina Ön Tanımlıları (Kolay/Uzman Modu) ============

  applyBuildingPreset(autoBuild) {
    if (!this.ui.buildingPreset) return;
    const key = this.ui.buildingPreset.value;
    if (key === "custom") {
      if (this.ui.presetDescLine) this.ui.presetDescLine.textContent = "Preset: uses manual settings.";
      return;
    }

    const BUILDING_PRESETS = {
      apt5_standard: {
        desc: "5-story standard RC apartment, medium soil.",
        floors: 5, basements: 1, storyHeight: 3.0, groundFloorHeight: 3.0,
        spansX: "4.0, 4.5, 4.0", spansY: "4.0, 4.0",
        colB: 0.40, colH: 0.40, beamB: 0.30, beamH: 0.55,
        fck: 30, fy: 420, rho: 1.4, deadLoad: 6.5, liveLoad: 2.0,
        wallThickness: 0.25, wallCount: 2, wallOrientation: "auto",
        useCore: true, coreSizeX: 3.5, coreSizeY: 2.8,
        useBalcony: true, balconyDepth: 1.4, balconySide: "frontBack",
        soilPreset: "medium", foundationType: "raft", isolatorType: "none",
        defectPreset: "none", magnitude: 6.7, proximity: "medium",
      },
      apt8_strong: {
        desc: "8-story strong RC building, large columns, with core.",
        floors: 8, basements: 2, storyHeight: 3.0, groundFloorHeight: 3.5,
        spansX: "4.5, 5.0, 5.0, 4.5", spansY: "4.5, 4.5",
        colB: 0.55, colH: 0.55, beamB: 0.35, beamH: 0.65,
        fck: 45, fy: 420, rho: 2.0, deadLoad: 7.0, liveLoad: 2.0,
        wallThickness: 0.30, wallCount: 6, wallOrientation: "mixed",
        useCore: true, coreSizeX: 4.5, coreSizeY: 3.5,
        useBalcony: true, balconyDepth: 1.6, balconySide: "frontBack",
        soilPreset: "medium", foundationType: "raft", isolatorType: "none",
        defectPreset: "none", magnitude: 7.0, proximity: "medium",
      },
      apt3_weak: {
        desc: "3-story older building, weak concrete, insufficient reinforcement.",
        floors: 3, basements: 0, storyHeight: 2.8, groundFloorHeight: 3.5,
        spansX: "3.5, 4.0, 3.5", spansY: "3.5, 3.5",
        colB: 0.30, colH: 0.30, beamB: 0.25, beamH: 0.45,
        fck: 20, fy: 420, rho: 0.8, deadLoad: 7.5, liveLoad: 2.0,
        wallThickness: 0.20, wallCount: 0, wallOrientation: "auto",
        useCore: false, coreSizeX: 3.0, coreSizeY: 2.5,
        useBalcony: true, balconyDepth: 1.2, balconySide: "front",
        soilPreset: "soft", foundationType: "isolated", isolatorType: "none",
        defectPreset: "siteMedium", magnitude: 6.5, proximity: "near",
      },
      apt12_highrise: {
        desc: "12-story high-rise, wall-dominant, strong foundation.",
        floors: 12, basements: 2, storyHeight: 3.0, groundFloorHeight: 4.0,
        spansX: "5.0, 5.5, 5.5, 5.0", spansY: "5.0, 5.0, 5.0",
        colB: 0.60, colH: 0.70, beamB: 0.35, beamH: 0.70,
        fck: 50, fy: 420, rho: 2.2, deadLoad: 7.5, liveLoad: 2.5,
        wallThickness: 0.35, wallCount: 8, wallOrientation: "mixed",
        useCore: true, coreSizeX: 5.0, coreSizeY: 4.0,
        useBalcony: true, balconyDepth: 1.4, balconySide: "frontBack",
        soilPreset: "rock", foundationType: "pile", isolatorType: "none",
        defectPreset: "none", magnitude: 7.2, proximity: "medium",
      },
      shop2_lowrise: {
        desc: "2-story shop building, long spans, tall ground floor.",
        floors: 2, basements: 0, storyHeight: 3.0, groundFloorHeight: 4.5,
        spansX: "5.0, 5.5, 5.0", spansY: "6.0",
        colB: 0.40, colH: 0.50, beamB: 0.30, beamH: 0.60,
        fck: 30, fy: 420, rho: 1.2, deadLoad: 5.5, liveLoad: 3.5,
        wallThickness: 0.25, wallCount: 2, wallOrientation: "y",
        useCore: false, coreSizeX: 3.0, coreSizeY: 2.5,
        useBalcony: false, balconyDepth: 1.0, balconySide: "front",
        soilPreset: "medium", foundationType: "raft", isolatorType: "none",
        defectPreset: "none", magnitude: 6.5, proximity: "medium",
      },
      office6_mid: {
        desc: "6-story office building, regular grid, with core.",
        floors: 6, basements: 1, storyHeight: 3.2, groundFloorHeight: 4.0,
        spansX: "5.0, 5.0, 5.0, 5.0", spansY: "5.0, 5.0",
        colB: 0.50, colH: 0.50, beamB: 0.30, beamH: 0.60,
        fck: 40, fy: 420, rho: 1.8, deadLoad: 6.0, liveLoad: 3.0,
        wallThickness: 0.30, wallCount: 4, wallOrientation: "mixed",
        useCore: true, coreSizeX: 4.0, coreSizeY: 3.5,
        useBalcony: false, balconyDepth: 1.0, balconySide: "front",
        soilPreset: "medium", foundationType: "raft", isolatorType: "none",
        defectPreset: "none", magnitude: 7.0, proximity: "medium",
      },
      scenario_collapse: {
        desc: "Collapse scenario: weak concrete, missing rebar, soft soil.",
        floors: 5, basements: 0, storyHeight: 2.8, groundFloorHeight: 4.0,
        spansX: "4.0, 4.5, 4.0", spansY: "4.0, 4.0",
        colB: 0.30, colH: 0.30, beamB: 0.25, beamH: 0.45,
        fck: 20, fy: 420, rho: 0.7, deadLoad: 8.0, liveLoad: 2.0,
        wallThickness: 0.20, wallCount: 0, wallOrientation: "auto",
        useCore: false, coreSizeX: 3.0, coreSizeY: 2.5,
        useBalcony: true, balconyDepth: 1.8, balconySide: "all",
        soilPreset: "soft", foundationType: "isolated", isolatorType: "none",
        defectPreset: "collapseRisk", magnitude: 7.4, proximity: "near",
      },
      scenario_isolated: {
        desc: "Strong base-isolated building: best case, seismic isolation.",
        floors: 8, basements: 2, storyHeight: 3.0, groundFloorHeight: 3.5,
        spansX: "4.5, 5.0, 5.0, 4.5", spansY: "4.5, 4.5",
        colB: 0.55, colH: 0.55, beamB: 0.35, beamH: 0.65,
        fck: 50, fy: 420, rho: 2.2, deadLoad: 7.0, liveLoad: 2.0,
        wallThickness: 0.30, wallCount: 6, wallOrientation: "mixed",
        useCore: true, coreSizeX: 4.5, coreSizeY: 3.5,
        useBalcony: true, balconyDepth: 1.4, balconySide: "frontBack",
        soilPreset: "rock", foundationType: "raft", isolatorType: "lrb",
        defectPreset: "none", magnitude: 7.5, proximity: "near",
      },
    };

    const preset = BUILDING_PRESETS[key];
    if (!preset) return;

    // Geometri
    this.ui.floors.value = preset.floors;
    this.ui.basements.value = preset.basements;
    this.ui.storyHeight.value = preset.storyHeight;
    if (this.ui.groundFloorHeight) this.ui.groundFloorHeight.value = preset.groundFloorHeight;
    this.ui.spansX.value = preset.spansX;
    this.ui.spansY.value = preset.spansY;

    // Taşıyıcı
    this.ui.colB.value = preset.colB;
    this.ui.colH.value = preset.colH;
    this.ui.beamB.value = preset.beamB;
    this.ui.beamH.value = preset.beamH;
    this.ui.fck.value = preset.fck;
    this.ui.fy.value = preset.fy;
    this.ui.rho.value = preset.rho;
    this.ui.deadLoad.value = preset.deadLoad;
    this.ui.liveLoad.value = preset.liveLoad;
    this.ui.wallThickness.value = preset.wallThickness;
    if (this.ui.wallCount) this.ui.wallCount.value = preset.wallCount;
    this.ui.wallOrientation.value = preset.wallOrientation;
    this.ui.useCore.checked = preset.useCore;
    this.ui.coreSizeX.value = preset.coreSizeX;
    this.ui.coreSizeY.value = preset.coreSizeY;

    // Mimari
    this.ui.useBalcony.checked = preset.useBalcony;
    this.ui.balconyDepth.value = preset.balconyDepth;
    this.ui.balconySide.value = preset.balconySide;

    // Zemin + Temel
    this.ui.soilPreset.value = preset.soilPreset;
    this.ui.foundationType.value = preset.foundationType;
    this.ui.isolatorType.value = preset.isolatorType;

    // Deprem
    this.ui.magnitude.value = preset.magnitude;
    this.ui.proximity.value = preset.proximity;

    // Hata ön tanımlısı
    if (this.ui.defectPreset) {
      this.ui.defectPreset.value = preset.defectPreset;
      this.applyDefectPreset(false);
    }

    // Zemin preset güncelle
    this.syncSoilPreset(false);
    this.updateIsolatorLinePreview();
    this.syncAutoUIState();
    this.applyAutoQuakeFromInputs(false);
    this.updateAxisInfoLine();
    this.buildActiveWallColumnsPreview();

    // Açıklama güncelle
    if (this.ui.presetDescLine) {
      this.ui.presetDescLine.textContent = `Preset: ${preset.desc}`;
    }

    // Manuel seçimleri sıfırla
    this.manualWallColumns.clear();
    this.columnOverrides.clear();
    this.columnWallOrientation.clear();
    this.disabledBeams.clear();
    this.selectedColumnKey = null;
    this.syncSelectedColumnEditor();

    if (autoBuild) {
      this.buildModel();
      this.setStatus(`Preset applied: ${preset.desc}`);
    }
  }

  applyDefectPreset(emitStatus) {
    if (!this.ui.defectPreset) {
      return;
    }

    const presetKey = this.ui.defectPreset.value || "none";
    if (presetKey === "custom") {
      this.updateDefectLinePreview(emitStatus);
      return;
    }

    const preset = DEFECT_PRESETS[presetKey] || DEFECT_PRESETS.none;
    this.ui.stirrupFault.value = preset.stirrupFault;
    this.ui.concreteVariance.value = preset.concreteVariance;
    this.ui.segregationLevel.value = preset.segregationLevel;
    if (this.ui.rebarDeficit) {
      this.ui.rebarDeficit.value = preset.rebarDeficit || "none";
    }
    this.ui.cutGroundColumns.value = String(preset.cutGroundColumns);
    this.updateDefectLinePreview(emitStatus);
  }

  getDefectModel(stirrupFault, concreteVariance, segregationLevel, rebarDeficit = "none") {
    const stirrupMap = {
      normal: { shear: 1.00, ductility: 1.00, confinement: 1.00, label: "Proper stirrups" },
      fault1: { shear: 0.86, ductility: 0.88, confinement: 0.90, label: "Defect level 1" },
      fault2: { shear: 0.70, ductility: 0.72, confinement: 0.76, label: "Defect level 2" },
      fault3: { shear: 0.52, ductility: 0.56, confinement: 0.62, label: "Defect level 3" },
    };
    const concreteMap = {
      uniform: { mean: 1.00, variation: 0.04, stiffness: 1.00, label: "Low concrete variance" },
      moderate: { mean: 0.92, variation: 0.11, stiffness: 0.91, label: "Medium concrete variance" },
      high: { mean: 0.82, variation: 0.20, stiffness: 0.80, label: "High concrete variance" },
    };
    const segregationMap = {
      none: { strength: 1.00, stiffness: 1.00, label: "No segregation" },
      medium: { strength: 0.86, stiffness: 0.90, label: "Medium segregation" },
      high: { strength: 0.72, stiffness: 0.80, label: "High segregation" },
    };
    const rebarMap = {
      none: { flexure: 1.00, shear: 1.00, axial: 1.00, ductility: 1.00, label: "No missing rebar" },
      medium: { flexure: 0.85, shear: 0.88, axial: 0.90, ductility: 0.86, label: "Moderate missing rebar" },
      high: { flexure: 0.68, shear: 0.74, axial: 0.80, ductility: 0.70, label: "Severe missing rebar" },
    };

    const stirrup = stirrupMap[stirrupFault] || stirrupMap.normal;
    const concrete = concreteMap[concreteVariance] || concreteMap.uniform;
    const segreg = segregationMap[segregationLevel] || segregationMap.none;
    const rebar = rebarMap[rebarDeficit] || rebarMap.none;

    const flexure = clamp(concrete.mean * segreg.strength * rebar.flexure * (0.93 + 0.07 * stirrup.confinement), 0.35, 1.05);
    const shear = clamp(stirrup.shear * concrete.mean * segreg.strength * rebar.shear, 0.30, 1.00);
    const axial = clamp(concrete.mean * segreg.strength * rebar.axial, 0.35, 1.00);
    const stiffness = clamp(concrete.stiffness * segreg.stiffness * (0.90 + 0.10 * stirrup.confinement), 0.40, 1.00);
    const ductility = clamp(stirrup.ductility * rebar.ductility * (0.90 + 0.10 * segreg.strength), 0.32, 1.00);
    const globalResistance = clamp(0.40 * flexure + 0.35 * shear + 0.25 * axial, 0.25, 1.00);

    return {
      stirrup,
      concrete,
      segreg,
      rebar,
      flexure,
      shear,
      axial,
      stiffness,
      ductility,
      globalResistance,
      meanQuality: concrete.mean,
      variationAmp: concrete.variation,
      summary: `${stirrup.label} | ${concrete.label} | ${segreg.label} | ${rebar.label}`,
    };
  }

  updateDefectLinePreview(emitStatus) {
    if (!this.ui.defectLine) {
      return;
    }

    const model = this.getDefectModel(
      this.ui.stirrupFault?.value || "normal",
      this.ui.concreteVariance?.value || "uniform",
      this.ui.segregationLevel?.value || "none",
      this.ui.rebarDeficit?.value || "none",
    );
    const cut = clamp(Number.parseInt(this.ui.cutGroundColumns?.value, 10) || 0, 0, 6);
    this.ui.defectLine.textContent =
      `Defect impact: R~${model.globalResistance.toFixed(2)} | shear ${model.shear.toFixed(2)} | ductility ${model.ductility.toFixed(2)} | rebar ${model.rebar.label} | cut columns ${cut}`;

    if (emitStatus) {
      this.setStatus("Construction-defect profile updated.");
    }
  }

  sampleMaterialQualityFactor(story, ix, iy, salt = 0) {
    const d = this.params?.defectModel;
    if (!d) {
      return 1;
    }
    const noise = Math.sin((story + 1.7) * 12.9898 + (ix + 2.3) * 78.233 + (iy + 0.9) * 37.719 + salt * 11.417) * 43758.5453;
    const rnd = noise - Math.floor(noise);
    const centered = (rnd - 0.5) * 2;
    return clamp(d.meanQuality + centered * d.variationAmp, 0.45, 1.08);
  }

  getSoilData(preset, qAllow, vs) {
    if (preset !== "custom") {
      return SOIL_PRESETS[preset] || SOIL_PRESETS.medium;
    }

    // TBDY-2018: Vs30'dan zemin sınıfı ve amplifikasyon katsayısı belirle
    const q = clamp(qAllow, 60, 900);
    const v = clamp(vs, 120, 1200);
    const sc = getTBDYSoilClass(v);

    return {
      name: `Custom soil (${sc.cls} - ${sc.label})`,
      qAllow: q,
      vs30: v,
      amp: sc.FS,
      dampingAdd: sc.dampingAdd,
      tbdySoilClass: sc.cls,
    };
  }

  parseSpans(text, fallback = [4, 4, 4]) {
    const vals = String(text)
      .split(",")
      .map((s) => Number.parseFloat(s.trim()))
      .filter((v) => Number.isFinite(v));

    if (vals.length === 0) {
      return fallback;
    }

    return vals.map((v) => clamp(v, 2.0, 12.0));
  }

  spansToCoords(spans) {
    const total = spans.reduce((a, b) => a + b, 0);
    const start = -total * 0.5;
    const coords = [start];
    for (const s of spans) {
      coords.push(coords[coords.length - 1] + s);
    }
    return coords;
  }

  getFoundationModel(type) {
    return FOUNDATION_MODELS[type] || FOUNDATION_MODELS.raft;
  }

  computeAutoQuake({ magnitude, proximity, soilAmp, foundationType, soilDampingAdd }) {
    const r = PROXIMITY_KM[proximity] || PROXIMITY_KM.medium;
    const f = this.getFoundationModel(foundationType);
    const mNorm = clamp((magnitude - 5) / 3.5, 0, 1.25);
    const attenuation = 1 / (1 + r / 24);

    const pga = clamp(0.07 + 0.70 * mNorm * attenuation * soilAmp * f.autoPgaFactor, 0.05, 1.40);
    const quakeT = clamp(0.26 + 0.45 * soilAmp + 0.05 * (magnitude - 5) + 0.003 * r, 0.15, 3);
    const damping = clamp(0.045 + f.dampingAdd + soilDampingAdd, 0.02, 0.25);
    const duration = clamp(8 + 2.8 * magnitude + 0.09 * r, 5, 120);

    return { distanceKm: r, pga, quakeT, damping, duration };
  }

  applyAutoQuakeFromInputs(emitStatus) {
    if (!this.ui.autoQuake.checked) {
      this.ui.autoLine.textContent = "Auto quake: Off";
      return;
    }

    if (this.ui.quakeRecord && this.ui.quakeRecord.value !== "synthetic") {
      this.ui.quakeRecord.value = "synthetic";
      this.syncQuakeRecordPreset(false, false);
    }

    const mag = clamp(Number.parseFloat(this.ui.magnitude.value) || 6.7, 5, 8.5);
    const qAllow = clamp(Number.parseFloat(this.ui.soilAllow.value) || 220, 60, 900);
    const vs = clamp(Number.parseFloat(this.ui.soilVs.value) || 360, 120, 1200);
    const soil = this.getSoilData(this.ui.soilPreset.value, qAllow, vs);

    const aq = this.computeAutoQuake({
      magnitude: mag,
      proximity: this.ui.proximity.value,
      soilAmp: soil.amp,
      foundationType: this.ui.foundationType.value,
      soilDampingAdd: soil.dampingAdd,
    });

    this.ui.pga.value = aq.pga.toFixed(2);
    this.ui.quakeT.value = aq.quakeT.toFixed(2);
    this.ui.damping.value = aq.damping.toFixed(3);
    this.ui.duration.value = aq.duration.toFixed(1);

    const soilCls = getTBDYSoilClass(Number.parseFloat(this.ui.soilVs.value) || 360);
    this.ui.autoLine.textContent = `Auto: Mw${mag.toFixed(1)} R${aq.distanceKm}km PGA${aq.pga.toFixed(2)}g | ${soilCls.cls} (approx. GMPE)`;

    if (emitStatus) {
      this.setStatus("Earthquake parameters auto-updated.");
    }
  }

  updateAxisInfoLine() {
    const sx = this.parseSpans(this.ui.spansX.value);
    const sy = this.parseSpans(this.ui.spansY.value);
    this.ui.axisInfoLine.textContent = `Axes: X ${sx.length} spans, Y ${sy.length} spans`;
  }

  buildActiveWallColumnsPreview() {
    const sx = this.parseSpans(this.ui.spansX.value);
    const sy = this.parseSpans(this.ui.spansY.value);

    const keys = [];
    for (let ix = 0; ix <= sx.length; ix += 1) {
      for (let iy = 0; iy <= sy.length; iy += 1) {
        keys.push(key2(ix, iy));
      }
    }

    const centerIx = sx.length * 0.5;
    const centerIy = sy.length * 0.5;

    for (const k of Array.from(this.manualWallColumns)) {
      if (!keys.includes(k)) {
        this.manualWallColumns.delete(k);
      }
    }
    for (const k of Array.from(this.columnOverrides.keys())) {
      if (!keys.includes(k)) {
        this.columnOverrides.delete(k);
      }
    }
    for (const k of Array.from(this.columnWallOrientation.keys())) {
      if (!keys.includes(k)) {
        this.columnWallOrientation.delete(k);
      }
    }
    if (this.selectedColumnKey && !keys.includes(this.selectedColumnKey)) {
      this.selectedColumnKey = null;
      this.syncSelectedColumnEditor();
    }

    const manual = Array.from(this.manualWallColumns).filter((k) => keys.includes(k));

    const countTarget = clamp(Number.parseInt(this.ui.wallCount.value, 10) || 0, 0, keys.length);

    const sortByCenter = [...keys].sort((a, b) => {
      const [aix, aiy] = a.split("_").map(Number);
      const [bix, biy] = b.split("_").map(Number);
      const da = Math.hypot(aix - centerIx, aiy - centerIy);
      const db = Math.hypot(bix - centerIx, biy - centerIy);
      return da - db;
    });

    const active = new Set(manual);

    for (const k of sortByCenter) {
      if (active.size >= countTarget) {
        break;
      }
      active.add(k);
    }

    this.activeWallColumns = active;
    this.updateWallSelectionInfo();
  }

  updateWallSelectionInfo() {
    let xCount = 0;
    let yCount = 0;
    for (const key of this.activeWallColumns) {
      const ori = this.resolveWallOrientationForKey(key, this.ui.wallOrientation.value);
      if (ori === "x") {
        xCount += 1;
      } else {
        yCount += 1;
      }
    }
    this.ui.wallSelectionLine.textContent = `Selected column: ${this.manualWallColumns.size} | Active wall columns: ${this.activeWallColumns.size} (X:${xCount} Y:${yCount})`;
  }

  readParams() {
    // A cleared or non-numeric field must never reach the model: clamp() lets
    // NaN through unchanged, so a single empty input would otherwise turn every
    // derived quantity (stiffness, period, base shear) into NaN silently while
    // the HUD kept showing its last good numbers. Fall back to the input's own
    // HTML default, then to `min`, and write the resolved value back so the
    // panel shows what the analysis actually used.
    const readNumeric = (el, min, max, parse) => {
      let v = parse(el.value);
      if (!Number.isFinite(v)) {
        v = parse(el.defaultValue);
        if (!Number.isFinite(v)) {
          v = min;
        }
        el.value = String(clamp(v, min, max));
      }
      return clamp(v, min, max);
    };

    const num = (el, min, max) => readNumeric(el, min, max, Number.parseFloat);
    const int = (el, min, max) => readNumeric(el, min, max, (s) => Number.parseInt(s, 10));

    const spansX = this.parseSpans(this.ui.spansX.value);
    const spansY = this.parseSpans(this.ui.spansY.value);

    const p = {
      floors: int(this.ui.floors, 1, 35),
      basements: int(this.ui.basements, 0, 8),
      storyHeight: num(this.ui.storyHeight, 2.2, 5),
      groundFloorHeight: this.ui.groundFloorHeight ? num(this.ui.groundFloorHeight, 2.5, 6) : num(this.ui.storyHeight, 2.2, 5),
      spansX,
      spansY,
      xCoords: this.spansToCoords(spansX),
      yCoords: this.spansToCoords(spansY),
      colB: num(this.ui.colB, 0.25, 1.0),
      colH: num(this.ui.colH, 0.25, 1.0),
      beamB: num(this.ui.beamB, 0.2, 1.0),
      beamH: num(this.ui.beamH, 0.3, 1.2),
      fck: num(this.ui.fck, 20, 80),
      fy: num(this.ui.fy, 220, 600),
      rho: num(this.ui.rho, 0.6, 4),
      deadLoad: num(this.ui.deadLoad, 2.0, 20.0),
      liveLoad: num(this.ui.liveLoad, 0.5, 12.0),
      wallThickness: num(this.ui.wallThickness, 0.20, 0.60),
      wallOrientation: this.ui.wallOrientation.value,
      autoBasementWalls: this.ui.autoBasementWalls.checked,
      useCore: this.ui.useCore.checked,
      coreSizeX: num(this.ui.coreSizeX, 2, 14),
      coreSizeY: num(this.ui.coreSizeY, 2, 14),
      slabType: this.ui.slabType.value,
      useBalcony: this.ui.useBalcony.checked,
      balconyDepth: num(this.ui.balconyDepth, 0.8, 2.4),
      balconySide: this.ui.balconySide.value,
      soilPreset: this.ui.soilPreset.value,
      soilAllow: num(this.ui.soilAllow, 60, 900),
      soilVs: num(this.ui.soilVs, 120, 1200),
      foundationType: this.ui.foundationType.value,
      isolatorType: this.ui.isolatorType.value,
      isolatorPeriod: num(this.ui.isolatorPeriod, 0.8, 4.0),
      isolatorDamping: num(this.ui.isolatorDamping, 0.05, 0.35),
      autoQuake: this.ui.autoQuake.checked,
      magnitude: num(this.ui.magnitude, 5, 8.5),
      proximity: this.ui.proximity.value,
      pga: num(this.ui.pga, 0.05, 1.40),
      quakeT: num(this.ui.quakeT, 0.15, 3),
      damping: num(this.ui.damping, 0.01, 0.25),
      duration: num(this.ui.duration, 5, 120),
      quakeRecord: this.ui.quakeRecord.value,
      quakeDir: num(this.ui.quakeDir, 0, 360),
      defectPreset: this.ui.defectPreset.value,
      stirrupFault: this.ui.stirrupFault.value,
      concreteVariance: this.ui.concreteVariance.value,
      segregationLevel: this.ui.segregationLevel.value,
      rebarDeficit: this.ui.rebarDeficit.value,
      cutGroundColumns: int(this.ui.cutGroundColumns, 0, 6),
    };

    p.foundationModel = this.getFoundationModel(p.foundationType);
    p.isolatorModel = this.getIsolatorModel(p.isolatorType);
    p.soil = this.getSoilData(p.soilPreset, p.soilAllow, p.soilVs);
    p.defectModel = this.getDefectModel(p.stirrupFault, p.concreteVariance, p.segregationLevel, p.rebarDeficit);

    if (p.autoQuake && p.quakeRecord !== "synthetic") {
      p.quakeRecord = "synthetic";
      if (this.ui.quakeRecord) {
        this.ui.quakeRecord.value = "synthetic";
      }
    }
    p.recordModel = this.getEarthquakeRecord(p.quakeRecord);

    if (p.autoQuake) {
      const aq = this.computeAutoQuake({
        magnitude: p.magnitude,
        proximity: p.proximity,
        soilAmp: p.soil.amp,
        foundationType: p.foundationType,
        soilDampingAdd: p.soil.dampingAdd,
      });

      p.pga = aq.pga;
      p.quakeT = aq.quakeT;
      p.damping = aq.damping;
      p.duration = aq.duration;
      p.distanceKm = aq.distanceKm;

      this.ui.pga.value = p.pga.toFixed(2);
      this.ui.quakeT.value = p.quakeT.toFixed(2);
      this.ui.damping.value = p.damping.toFixed(3);
      this.ui.duration.value = p.duration.toFixed(1);

      this.ui.autoLine.textContent =
        `Auto quake: Mw ${p.magnitude.toFixed(1)}, R ${aq.distanceKm} km, ${p.soil.name} -> PGA ${p.pga.toFixed(2)} g`;
    }

    p.totalStories = p.floors + p.basements;
    p.totalLevels = p.totalStories;
    p.groundLevel = p.basements;
    p.Ec = 4700 * Math.sqrt(p.fck) * 1e6;
    p.EcBase = p.Ec;
    p.liveLoadCombo = LIVE_LOAD_COMBO_FACTOR;

    this.setQuakeDirectionFromInput(false);

    this.buildActiveWallColumnsPreview();
    p.columnOverrides = new Map(this.columnOverrides);
    p.columnWallOrientation = new Map(this.columnWallOrientation);
    p.disabledBeams = new Set(this.disabledBeams);
    p.activeWallColumns = new Set(this.activeWallColumns);

    if (this.ui.isolatorLine) {
      if (p.isolatorType === "none") {
        this.ui.isolatorLine.textContent = "Isolator: Off";
      } else {
        this.ui.isolatorLine.textContent = `Isolator: ${p.isolatorModel.name} | T=${p.isolatorPeriod.toFixed(2)}s | ξ=${p.isolatorDamping.toFixed(2)}`;
      }
    }
    if (this.ui.quakeRecordLine) {
      this.ui.quakeRecordLine.textContent = `Ground motion: ${p.recordModel.name}`;
    }
    if (this.ui.defectLine) {
      this.ui.defectLine.textContent =
        `Defect impact: R~${p.defectModel.globalResistance.toFixed(2)} | shear ${p.defectModel.shear.toFixed(2)} | ductility ${p.defectModel.ductility.toFixed(2)} | rebar ${p.defectModel.rebar.label} | cut columns ${p.cutGroundColumns}`;
    }

    return p;
  }

  levelToY(level) {
    const p = this.params;
    const groundLevel = p.basements; // Zemin kat seviyesi (0-based)
    const gfh = p.groundFloorHeight || p.storyHeight;
    const sh = p.storyHeight;

    if (level <= groundLevel) {
      // Bodrum katlar ve zemin kat tabanı: standart yükseklik
      return (level - groundLevel) * sh;
    } else if (level === groundLevel + 1) {
      // Zemin kat tavanı = zemin kat yüksekliği
      return gfh;
    } else {
      // Üst katlar: zemin kat yüksekliği + (kalan katlar * standart yükseklik)
      return gfh + (level - groundLevel - 1) * sh;
    }
  }

  isPerimeterColumn(ix, iy, p) {
    return ix === 0 || iy === 0 || ix === p.xCoords.length - 1 || iy === p.yCoords.length - 1;
  }

  getBasementWallOrientation(ix, iy, p) {
    if (iy === 0 || iy === p.yCoords.length - 1) {
      return "x";
    }
    if (ix === 0 || ix === p.xCoords.length - 1) {
      return "y";
    }
    return "auto";
  }

  pickGroundCutColumns(p) {
    const target = clamp(p.cutGroundColumns || 0, 0, 6);
    if (target <= 0) {
      return new Set();
    }

    const candidates = [];
    for (let ix = 0; ix < p.xCoords.length; ix += 1) {
      for (let iy = 0; iy < p.yCoords.length; iy += 1) {
        const k = key2(ix, iy);
        const wallBySelection = p.activeWallColumns.has(k);
        const wallByBasement = p.autoBasementWalls && p.basements >= 1 && this.isPerimeterColumn(ix, iy, p);
        if (wallBySelection || wallByBasement) {
          continue;
        }
        candidates.push(k);
      }
    }

    if (candidates.length === 0) {
      return new Set();
    }

    for (let i = candidates.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.randomLayout() * (i + 1));
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
    }

    return new Set(candidates.slice(0, Math.min(target, candidates.length)));
  }

  addGroundCutMarker(ix, iy, b, h) {
    const p = this.params;
    const pos = this.getColumnPlanPosition(ix, iy, p.xCoords, p.yCoords);
    const yBase = this.levelToY(0) + 0.10;

    const marker = new THREE.Mesh(
      this.box,
      new THREE.MeshStandardMaterial({ color: 0x8f1f1f, roughness: 0.56, metalness: 0.05, transparent: true, opacity: 0.92 }),
    );
    this.registerSurfaceMesh(marker, { edgeColor: 0x3f0d0d, edgeOpacity: 0.88, edgeScale: 1.003, stressRole: "frame", stressWeight: 1.2 });
    marker.scale.set(b * 1.10, 0.20, h * 1.10);
    marker.position.set(pos.x, yBase, pos.z);
    this.foundationGroup.add(marker);
  }

  clearModel() {
    this.columns = [];
    this.beams = [];
    this.walls = [];
    this.nodes = [];
    this.slabs = [];
    this.slabBodies = [];
    this.looseBodies = [];
    this.floorAttachments = [];

    this.storyColumns = [];
    this.storyBeams = [];
    this.storyWalls = [];
    this.groundCutColumns = new Set();
    this.surfaceMeshes = [];
    this.edgeLines = [];

    this.foundationGroup.clear();
    this.isolationGroup.clear();
    this.frameGroup.clear();
    this.wallGroup.clear();
    this.rebarGroup.clear();
    this.slabGroup.clear();
    this.roofGroup.clear();
    this.envelopeGroup.clear();
    this.windowGroup.clear();
    this.balconyGroup.clear();
    this.terrainGroup.clear();
    this.resetDust();
  }

  registerAttachment(mesh, level) {
    this.floorAttachments.push({
      mesh,
      level,
      basePos: mesh.position.clone(),
      baseRotX: mesh.rotation.x,
      baseRotY: mesh.rotation.y,
      baseRotZ: mesh.rotation.z,
    });
  }

  registerSlabBody(mesh, level) {
    mesh.userData.isSlabBody = true;
    mesh.userData.falling = false;

    this.slabBodies.push({
      mesh,
      level: level ?? -1,
      falling: false,
      collapseDelay: 0,
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
    });
  }

  registerLooseBody(mesh) {
    mesh.userData.isLooseBody = true;
    mesh.userData.falling = false;

    this.looseBodies.push({
      mesh,
      falling: false,
      collapseDelay: 0,
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
    });
  }

  buildModel() {
    this.randomLayout = mulberry32(parseSeed(this.seedInput.value));
    this.params = this.readParams();
    this.clearModel();
    this.resetSimState();

    const p = this.params;
    const nodeMap = new Map();

    for (let level = 0; level <= p.totalLevels; level += 1) {
      for (let ix = 0; ix < p.xCoords.length; ix += 1) {
        for (let iy = 0; iy < p.yCoords.length; iy += 1) {
          const colKey = key2(ix, iy);
          const colOver = p.columnOverrides.get(colKey);
          const node = {
            id: `${level}_${ix}_${iy}`,
            level,
            ix,
            iy,
            x: p.xCoords[ix] + (colOver?.dx ?? 0),
            y: this.levelToY(level),
            z: p.yCoords[iy] + (colOver?.dz ?? 0),
          };
          this.nodes.push(node);
          nodeMap.set(node.id, node);
        }
      }
    }

    this.storyColumns = Array.from({ length: p.totalStories }, () => []);
    this.storyBeams = Array.from({ length: p.totalStories }, () => []);
    this.storyWalls = Array.from({ length: p.totalStories }, () => []);
    p.cutGroundColumnKeys = this.pickGroundCutColumns(p);
    this.groundCutColumns = new Set(p.cutGroundColumnKeys);

    const getNode = (level, ix, iy) => nodeMap.get(`${level}_${ix}_${iy}`);

    for (let story = 1; story <= p.totalStories; story += 1) {
      for (let ix = 0; ix < p.xCoords.length; ix += 1) {
        for (let iy = 0; iy < p.yCoords.length; iy += 1) {
          const colKey = key2(ix, iy);
          const isWallCol = p.activeWallColumns.has(colKey);
          const basementAutoWall = p.autoBasementWalls && story <= p.basements && this.isPerimeterColumn(ix, iy, p);
          const colOver = p.columnOverrides.get(colKey);
          const colB = clamp(colOver?.b ?? p.colB, 0.25, 1.0);
          const colH = clamp(colOver?.h ?? p.colH, 0.25, 1.0);
          const colTheta = clamp(colOver?.theta ?? 0, -180, 180);
          const cutAtGround = story === 1 && p.cutGroundColumnKeys.has(colKey) && !isWallCol && !basementAutoWall;

          if (cutAtGround) {
            this.addGroundCutMarker(ix, iy, colB, colH);
            continue;
          }

          if (!isWallCol && !basementAutoWall) {
            this.addFrameMember("column", getNode(story - 1, ix, iy), getNode(story, ix, iy), story, colB, colH, colTheta);
          } else {
            const wallOrientation = basementAutoWall ? this.getBasementWallOrientation(ix, iy, p) : p.wallOrientation;
            const source = basementAutoWall ? "basement" : "column";
            this.addWallPier({ story, ix, iy, orientation: wallOrientation, source });
          }
        }
      }
    }

    for (let story = 1; story <= p.totalStories; story += 1) {
      for (let ix = 0; ix < p.xCoords.length - 1; ix += 1) {
        for (let iy = 0; iy < p.yCoords.length; iy += 1) {
          const beamKey = this.getBeamKey("x", ix, iy);
          if (p.disabledBeams.has(beamKey)) {
            continue;
          }
          this.addFrameMember("beam", getNode(story, ix, iy), getNode(story, ix + 1, iy), story, p.beamB, p.beamH);
        }
      }

      for (let ix = 0; ix < p.xCoords.length; ix += 1) {
        for (let iy = 0; iy < p.yCoords.length - 1; iy += 1) {
          const beamKey = this.getBeamKey("y", ix, iy);
          if (p.disabledBeams.has(beamKey)) {
            continue;
          }
          this.addFrameMember("beam", getNode(story, ix, iy), getNode(story, ix, iy + 1), story, p.beamB, p.beamH);
        }
      }
    }

    if (p.useCore) {
      this.createCoreWalls();
    }

    this.createFoundation();
    this.createIsolators();
    this.createBasementPerimeterWalls();
    this.createSlabs();
    this.createEnvelope();
    this.createRoof();
    this.createBalconies();
    this.createTerrainGeometry();
    this.updateBrandLabelPosition();

    this.buildDynamicModel();
    this.applyStructureModePalette();
    this.applyLayerVisibility();
    this.fitCamera();
    this.updateQuakeDirectionViz();
    this.updateMemberTransforms();
    this.updatePlanView();
    this.updateHUD();
    this.updateLiveOverlay();
    this.drawCapacityChart();
    this.updateQuakeTint();
    this.updateGroundGridVisual();
    this.syncSelectedColumnEditor();
    this.updateSelectionModeButtonText();

    this.ui.pauseBtn.textContent = "Pause";
    const cutInfo = this.groundCutColumns.size > 0 ? ` At ground level, ${this.groundCutColumns.size} column cuts were simulated.` : "";
    this.setStatus(`Structure built. Ready for the quake test.${cutInfo}`);
  }

  addFrameMember(type, n1, n2, story, b, h, theta = 0) {
    const len = new THREE.Vector3(n2.x - n1.x, n2.y - n1.y, n2.z - n1.z).length();
    const baseColor = new THREE.Color(this.T()[type === "column" ? "elColumn" : "elSurface"]);
    const sx = type === "beam" ? 0.5 * (n1.ix + n2.ix) : n1.ix;
    const sy = type === "beam" ? 0.5 * (n1.iy + n2.iy) : n1.iy;
    const qualityFactor = this.sampleMaterialQualityFactor(story, sx, sy, type === "beam" ? 1 : 0);
    const defectStiff = this.params.defectModel?.stiffness ?? 1;
    const eScale = defectStiff * clamp(0.76 + 0.24 * qualityFactor, 0.50, 1.06);

    const mesh = new THREE.Mesh(
      this.box,
      new THREE.MeshStandardMaterial({ color: baseColor, roughness: 0.62, metalness: 0.07, transparent: true, opacity: 1.0 }),
    );
    this.registerSurfaceMesh(mesh, { edgeColor: 0x202a36, edgeOpacity: 0.84, edgeScale: 1.0015, stressRole: "frame" });

    const member = {
      id: `${type}_${type === "column" ? this.columns.length : this.beams.length}`,
      type,
      story,
      n1,
      n2,
      b,
      h,
      theta: type === "column" ? clamp(theta, -180, 180) : 0,
      len,
      mesh,
      baseColor,
      defaultBaseColor: baseColor.clone(),
      qualityFactor,
      E: this.params.EcBase * eScale,
      capacity: this.computeMemberCapacity(type, b, h, qualityFactor),
      damage: 0,
      heat: 0,
      instRatio: 0,
      failed: false,
      falling: false,
      collapseDelay: 0,
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
      rebar: this.createRebarLines(),
    };

    if (type === "column") {
      mesh.userData.selectKey = key2(n1.ix, n1.iy);
      mesh.userData.selectType = "column";
    }

    this.frameGroup.add(mesh);

    if (type === "column") {
      this.columns.push(member);
      this.storyColumns[story - 1].push(member);
    } else {
      this.beams.push(member);
      this.storyBeams[story - 1].push(member);
    }
  }

  addWallPier({ story, ix, iy, orientation, source }) {
    const p = this.params;
    const colKey = key2(ix, iy);
    const ori = this.resolveWallOrientationForKey(colKey, orientation);
    const pos = this.getColumnPlanPosition(ix, iy, p.xCoords, p.yCoords);
    const qualityFactor = this.sampleMaterialQualityFactor(story, ix, iy, 2);
    const defectStiff = p.defectModel?.stiffness ?? 1;
    const eScale = defectStiff * clamp(0.78 + 0.22 * qualityFactor, 0.52, 1.05);
    const x = pos.x;
    const z = pos.z;

    const spanRefX = ix < p.spansX.length ? p.spansX[ix] : p.spansX[Math.max(ix - 1, 0)];
    const spanRefY = iy < p.spansY.length ? p.spansY[iy] : p.spansY[Math.max(iy - 1, 0)];

    const length = ori === "x" ? clamp(spanRefX * 0.7, 2.2, 6.8) : clamp(spanRefY * 0.7, 2.2, 6.8);

    const mesh = new THREE.Mesh(
      this.box,
      new THREE.MeshStandardMaterial({ color: 0xe2e9f3, roughness: 0.70, metalness: 0.04, transparent: true, opacity: 0.94 }),
    );
    this.registerSurfaceMesh(mesh, { edgeColor: 0x2b3441, edgeOpacity: 0.78, edgeScale: 1.0012, stressRole: "wall" });

    const wall = {
      id: `wall_${this.walls.length}`,
      story,
      source,
      orientation: ori,
      centerX: x,
      centerZ: z,
      length,
      thickness: p.wallThickness,
      mesh,
      qualityFactor,
      E: p.EcBase * eScale,
      capacity: this.computeWallCapacity(length, p.wallThickness, qualityFactor),
      baseColor: new THREE.Color(this.T().elWall),
      defaultBaseColor: new THREE.Color("#e2e9f3"),
      damage: 0,
      heat: 0,
      instRatio: 0,
      failed: false,
      falling: false,
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
      collapseDelay: 0,
    };

    if (source === "column") {
      mesh.userData.selectKey = key2(ix, iy);
      mesh.userData.selectType = "wallColumn";
    }

    this.walls.push(wall);
    this.storyWalls[story - 1].push(wall);
    this.wallGroup.add(mesh);
  }

  createCoreWalls() {
    const p = this.params;
    const cx = 0;
    const cz = 0;
    const t = p.wallThickness;
    const lx = clamp(p.coreSizeX, 2, p.spansX.reduce((a, b) => a + b, 0) * 0.9);
    const ly = clamp(p.coreSizeY, 2, p.spansY.reduce((a, b) => a + b, 0) * 0.9);

    for (let story = 1; story <= p.totalStories; story += 1) {
      this.addCoreWallElement(story, "x", cx, cz + ly * 0.5, lx, t);
      this.addCoreWallElement(story, "x", cx, cz - ly * 0.5, lx, t);
      this.addCoreWallElement(story, "y", cx + lx * 0.5, cz, ly, t);
      this.addCoreWallElement(story, "y", cx - lx * 0.5, cz, ly, t);
    }
  }

  addCoreWallElement(story, orientation, x, z, length, t) {
    const qualityFactor = this.sampleMaterialQualityFactor(story, Math.abs(x) * 0.2, Math.abs(z) * 0.2, 4);
    const defectStiff = this.params.defectModel?.stiffness ?? 1;
    const eScale = defectStiff * clamp(0.80 + 0.20 * qualityFactor, 0.54, 1.04);
    const mesh = new THREE.Mesh(
      this.box,
      new THREE.MeshStandardMaterial({ color: 0xd7e5f6, roughness: 0.70, metalness: 0.05, transparent: true, opacity: 0.94 }),
    );
    this.registerSurfaceMesh(mesh, { edgeColor: 0x2b3441, edgeOpacity: 0.78, edgeScale: 1.0012, stressRole: "wall" });

    const wall = {
      id: `wall_${this.walls.length}`,
      story,
      source: "core",
      orientation,
      centerX: x,
      centerZ: z,
      length,
      thickness: t,
      mesh,
      qualityFactor,
      E: this.params.EcBase * eScale,
      capacity: this.computeWallCapacity(length, t, qualityFactor),
      baseColor: new THREE.Color(this.T().elWall),
      defaultBaseColor: new THREE.Color("#d7e5f6"),
      damage: 0,
      heat: 0,
      instRatio: 0,
      failed: false,
      falling: false,
      velocity: new THREE.Vector3(),
      angularVelocity: new THREE.Vector3(),
      collapseDelay: 0,
    };

    this.walls.push(wall);
    this.storyWalls[story - 1].push(wall);
    this.wallGroup.add(mesh);
  }

  createRebarLines() {
    const pos = new Float32Array(24);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const lines = new THREE.LineSegments(geo, this.rebarMaterial);
    this.rebarGroup.add(lines);
    return { pos, geo, lines };
  }

  updateMemberRebar(member, p1, p2) {
    const dir = new THREE.Vector3().subVectors(p2, p1);
    const len = dir.length();

    if (len < 1e-6) {
      return;
    }

    dir.normalize();

    const temp = Math.abs(dir.dot(this.yAxis)) > 0.88 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const u = new THREE.Vector3().crossVectors(dir, temp).normalize();
    const v = new THREE.Vector3().crossVectors(dir, u).normalize();

    const ox = member.b * 0.28;
    const oz = member.h * 0.28;

    const offsets = [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ];

    let k = 0;
    for (const [sx, sz] of offsets) {
      const off = u.clone().multiplyScalar(ox * sx).add(v.clone().multiplyScalar(oz * sz));
      const q1 = p1.clone().add(off);
      const q2 = p2.clone().add(off);

      member.rebar.pos[k++] = q1.x;
      member.rebar.pos[k++] = q1.y;
      member.rebar.pos[k++] = q1.z;

      member.rebar.pos[k++] = q2.x;
      member.rebar.pos[k++] = q2.y;
      member.rebar.pos[k++] = q2.z;
    }

    member.rebar.geo.attributes.position.needsUpdate = true;
  }

  computeMemberCapacity(type, b, h, qualityFactor = 1) {
    const p = this.params;
    const d = p.defectModel || this.getDefectModel("normal", "uniform", "none");
    const quality = clamp(qualityFactor, 0.45, 1.10);
    const strengthScale = clamp(quality * d.flexure, 0.30, 1.10);
    const fckEff = clamp(p.fck * strengthScale, 12, 90);
    const fyEff = p.fy * clamp(0.88 + 0.12 * d.ductility, 0.70, 1.00);
    const rho = p.rho / 100;
    const A = b * h;
    const As = clamp(A * rho, 1e-6, A * 0.04);

    const effD = 0.86 * h;
    const a = Math.min((As * fyEff) / (0.85 * fckEff * b), 0.8 * effD);

    // Kapasite azaltma katsayıları — ACI 318 φ yaklaşımı kullanılmaktadır.
    // TS 500/TBDY-2018: γc=1.5, γs=1.15 (malzeme güvenliği zaten fctd/fyd'de).
    // Eğilme φ=0.90 ≈ 1/(γc^0.3 × γs^0.5) — ön tasarım için kabul edilebilir yaklaşıklık.
    const MnRaw = 0.9 * As * fyEff * 1e6 * Math.max(effD - 0.5 * a, 0.25 * h);

    // TS 500 kesme kapasitesi: Vcr = 0.65 * fctd * bw * d * (1 + gamma_n * Nd/(Ac*fctd))
    // fctd = 0.35 * sqrt(fck) / gamma_c  (gamma_c = 1.5)
    // gamma_n = 0.07 (basınç için)
    // Nd (eksenel yük) burada bilinmediğinden, baz kapasite (Nd=0) hesaplanır;
    // eksenel yük artırımı memberInteractionRatio içinde uygulanır.
    const fctd = (0.35 * Math.sqrt(fckEff)) / 1.5; // MPa
    const VcBase = 0.65 * fctd * 1e6 * b * effD; // N — TS 500 baz kesme (Nd=0)
    const Vs_min = 0.33 * VcBase;
    const VnRaw = 0.75 * (VcBase + Vs_min); // Kesme φ=0.75 (ACI) — TS 500 eşdeğeri: Vd = Vcr/1.0 (γc fctd'de)
    const PnRaw = 0.65 * (0.85 * fckEff * 1e6 * Math.max(A - As, 1e-6) + fyEff * 1e6 * As); // Basınç φ=0.65
    const Mn = MnRaw * clamp(d.flexure * (type === "beam" ? d.ductility : 1.0), 0.28, 1.04);
    const Vn = VnRaw * clamp(d.shear, 0.26, 1.00);
    const Pn = PnRaw * clamp(d.axial, 0.28, 1.00);

    // fctd ve kesit alanını sakla — memberInteractionRatio'da eksenel yük artırımı için
    const memberData = { M: Math.max(Mn, 1), V: Math.max(Vn, 1), N: Math.max(Pn, 1), fctd, bw: b, d: effD, Ac: A };

    if (type === "beam") {
      memberData.M = Mn;
      memberData.N = Math.max(Pn * 0.05, 1);
      return memberData;
    }

    return memberData;
  }

  computeWallCapacity(length, thickness, qualityFactor = 1) {
    const p = this.params;
    const d = p.defectModel || this.getDefectModel("normal", "uniform", "none");
    const quality = clamp(qualityFactor, 0.45, 1.10);
    const fck = clamp(p.fck * quality * d.flexure, 12, 90);
    const Acv = thickness * length;
    const Vc = 0.20 * Math.sqrt(fck) * 1e6 * Acv;
    const Vs_min = 0.0025 * p.fy * 1e6 * Acv;
    const Vn = 0.75 * (Vc + Vs_min) * clamp(d.shear, 0.25, 1.0);
    const H_total = p.floors * p.storyHeight;
    const hw_lw = H_total / Math.max(length, 0.3);
    const driftYield = clamp((0.002 + 0.001 * hw_lw) * clamp(d.ductility, 0.45, 1.0), 0.0022, 0.008);
    const driftUltimate = clamp((0.008 + 0.003 * hw_lw) * clamp(d.ductility, 0.40, 1.0), 0.008, 0.025);
    return {
      V: Math.max(Vn, 1),
      driftYield,
      driftUltimate,
    };
  }

  // Bodrum çevre perde duvarları — tüm yapıyı duvar gibi çevreler
  createBasementPerimeterWalls() {
    const p = this.params;
    if (!p.autoBasementWalls || p.basements < 1) return;

    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const sizeY = p.spansY.reduce((a, b) => a + b, 0);
    const wallT = p.wallThickness || 0.30;
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0xb8c0cc, roughness: 0.82, metalness: 0.02,
      transparent: true, opacity: 0.75,
    });

    for (let story = 1; story <= p.basements; story++) {
      const yBot = this.levelToY(story - 1);
      const yTop = this.levelToY(story);
      const wallH = yTop - yBot;
      const yCenter = yBot + wallH * 0.5;

      // Ön duvar (Z+ tarafı)
      const front = new THREE.Mesh(this.box, wallMat);
      this.registerSurfaceMesh(front, { edgeColor: 0x3a4858, edgeOpacity: 0.55 });
      front.scale.set(sizeX + wallT, wallH, wallT);
      front.position.set(0, yCenter, sizeY * 0.5 + wallT * 0.5);
      this.wallGroup.add(front);
      this.registerAttachment(front, story);

      // Arka duvar (Z- tarafı)
      const back = new THREE.Mesh(this.box, wallMat);
      this.registerSurfaceMesh(back, { edgeColor: 0x3a4858, edgeOpacity: 0.55 });
      back.scale.set(sizeX + wallT, wallH, wallT);
      back.position.set(0, yCenter, -sizeY * 0.5 - wallT * 0.5);
      this.wallGroup.add(back);
      this.registerAttachment(back, story);

      // Sol duvar (X- tarafı)
      const left = new THREE.Mesh(this.box, wallMat);
      this.registerSurfaceMesh(left, { edgeColor: 0x3a4858, edgeOpacity: 0.55 });
      left.scale.set(wallT, wallH, sizeY + wallT * 2);
      left.position.set(-sizeX * 0.5 - wallT * 0.5, yCenter, 0);
      this.wallGroup.add(left);
      this.registerAttachment(left, story);

      // Sağ duvar (X+ tarafı)
      const right = new THREE.Mesh(this.box, wallMat);
      this.registerSurfaceMesh(right, { edgeColor: 0x3a4858, edgeOpacity: 0.55 });
      right.scale.set(wallT, wallH, sizeY + wallT * 2);
      right.position.set(sizeX * 0.5 + wallT * 0.5, yCenter, 0);
      this.wallGroup.add(right);
      this.registerAttachment(right, story);
    }
  }

  createFoundation() {
    const p = this.params;
    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const sizeY = p.spansY.reduce((a, b) => a + b, 0);
    const y0 = this.levelToY(0);

    if (p.foundationType === "raft") {
      const t = 0.7;
      const raft = new THREE.Mesh(
        this.box,
        new THREE.MeshStandardMaterial({ color: 0xd3dce8, roughness: 0.74, metalness: 0.02, transparent: true, opacity: 0.80 }),
      );
      this.registerSurfaceMesh(raft, { edgeColor: 0x27313d, edgeOpacity: 0.72 });
      raft.scale.set(sizeX + 1.2, t, sizeY + 1.2);
      raft.position.set(0, y0 - t * 0.5, 0);
      this.foundationGroup.add(raft);
      return;
    }

    if (p.foundationType === "pile") {
      const cap = new THREE.Mesh(
        this.box,
        new THREE.MeshStandardMaterial({ color: 0xd5deea, roughness: 0.74, metalness: 0.02, transparent: true, opacity: 0.80 }),
      );
      this.registerSurfaceMesh(cap, { edgeColor: 0x27313d, edgeOpacity: 0.72 });
      cap.scale.set(sizeX + 1.0, 0.52, sizeY + 1.0);
      cap.position.set(0, y0 - 0.26, 0);
      this.foundationGroup.add(cap);

      const pileDepth = p.storyHeight * (1.2 + 0.2 * p.basements);
      for (let ix = 0; ix < p.xCoords.length; ix += 1) {
        for (let iy = 0; iy < p.yCoords.length; iy += 1) {
          const pos = this.getColumnPlanPosition(ix, iy, p.xCoords, p.yCoords);
          const pile = new THREE.Mesh(
            this.cyl,
            new THREE.MeshStandardMaterial({ color: 0xcbd4e1, roughness: 0.82, metalness: 0.02, transparent: true, opacity: 0.72 }),
          );
          this.registerSurfaceMesh(pile, { edgeColor: 0x27313d, edgeOpacity: 0.65 });
          pile.scale.set(0.45, pileDepth, 0.45);
          pile.position.set(pos.x, y0 - 0.52 - pileDepth * 0.5, pos.z);
          this.foundationGroup.add(pile);
        }
      }
      return;
    }

    const t = 0.50;
    const fx = clamp(sizeX / (p.spansX.length + 0.6), 1.2, 3.6);
    const fy = clamp(sizeY / (p.spansY.length + 0.6), 1.2, 3.6);

    for (let ix = 0; ix < p.xCoords.length; ix += 1) {
      for (let iy = 0; iy < p.yCoords.length; iy += 1) {
        const pos = this.getColumnPlanPosition(ix, iy, p.xCoords, p.yCoords);
        const footing = new THREE.Mesh(
          this.box,
          new THREE.MeshStandardMaterial({ color: 0xd9e1eb, roughness: 0.76, metalness: 0.02, transparent: true, opacity: 0.78 }),
        );
        this.registerSurfaceMesh(footing, { edgeColor: 0x27313d, edgeOpacity: 0.72 });
        footing.scale.set(fx, t, fy);
        footing.position.set(pos.x, y0 - 0.5 * t, pos.z);
        this.foundationGroup.add(footing);
      }
    }
  }

  createIsolators() {
    const p = this.params;
    if (!p || p.isolatorType === "none") {
      return;
    }

    const y0 = this.levelToY(0);
    const bodyColor =
      p.isolatorType === "lrb"
        ? 0x64d39d
        : p.isolatorType === "fps"
          ? 0x7cbcff
          : 0xa7c6d9;
    const coreColor = p.isolatorType === "lrb" ? 0xd46f6f : 0x9fd8f7;

    const h = clamp(0.12 + 0.09 * (p.isolatorPeriod - 1), 0.12, 0.34);
    const plateT = 0.035;
    const baseY = y0 + 0.008;

    for (let ix = 0; ix < p.xCoords.length; ix += 1) {
      for (let iy = 0; iy < p.yCoords.length; iy += 1) {
        const key = key2(ix, iy);
        const over = p.columnOverrides.get(key);
        const cb = clamp(over?.b ?? p.colB, 0.25, 1.0);
        const ch = clamp(over?.h ?? p.colH, 0.25, 1.0);
        const r = clamp(Math.max(cb, ch) * 0.62, 0.17, 0.44);
        const plateW = r * 2.2;
        const plateH = r * 2.2;
        const pos = this.getColumnPlanPosition(ix, iy, p.xCoords, p.yCoords);

        const bottomPlate = new THREE.Mesh(
          this.box,
          new THREE.MeshStandardMaterial({
            color: 0xc9d5e2,
            roughness: 0.58,
            metalness: 0.24,
            transparent: true,
            opacity: 0.92,
          }),
        );
        this.registerSurfaceMesh(bottomPlate, { edgeColor: 0x253243, edgeOpacity: 0.74, stressRole: "isolator", stressWeight: 0.8 });
        bottomPlate.scale.set(plateW, plateT, plateH);
        bottomPlate.position.set(pos.x, baseY + plateT * 0.5, pos.z);
        this.isolationGroup.add(bottomPlate);

        const body = new THREE.Mesh(
          new THREE.CylinderGeometry(r * 0.98, r * 1.03, h, 18),
          new THREE.MeshStandardMaterial({
            color: bodyColor,
            roughness: 0.44,
            metalness: 0.20,
            transparent: true,
            opacity: 0.94,
          }),
        );
        this.registerSurfaceMesh(body, { edgeColor: 0x223240, edgeOpacity: 0.74, stressRole: "isolator", stressWeight: 0.95 });
        body.position.set(pos.x, baseY + plateT + h * 0.5, pos.z);
        this.isolationGroup.add(body);

        const core = new THREE.Mesh(
          this.cyl,
          new THREE.MeshStandardMaterial({
            color: coreColor,
            roughness: 0.46,
            metalness: 0.15,
            transparent: true,
            opacity: 0.92,
          }),
        );
        this.registerSurfaceMesh(core, { edgeColor: 0x2a3948, edgeOpacity: 0.68, stressRole: "isolator", stressWeight: 0.7 });
        core.scale.set(r * 0.36, h * 0.86, r * 0.36);
        core.position.set(pos.x, baseY + plateT + h * 0.5, pos.z);
        this.isolationGroup.add(core);

        const topPlate = new THREE.Mesh(
          this.box,
          new THREE.MeshStandardMaterial({
            color: 0xc9d5e2,
            roughness: 0.58,
            metalness: 0.24,
            transparent: true,
            opacity: 0.92,
          }),
        );
        this.registerSurfaceMesh(topPlate, { edgeColor: 0x253243, edgeOpacity: 0.74, stressRole: "isolator", stressWeight: 0.8 });
        topPlate.scale.set(plateW, plateT, plateH);
        topPlate.position.set(pos.x, baseY + plateT + h + plateT * 0.5, pos.z);
        this.isolationGroup.add(topPlate);
      }
    }
  }

  createSlabs() {
    const p = this.params;
    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const sizeY = p.spansY.reduce((a, b) => a + b, 0);

    for (let level = 1; level <= p.totalLevels; level += 1) {
      const isBasement = level <= p.basements;
      const mat = new THREE.MeshStandardMaterial({
        color: p.slabType === "kaset" ? 0xe1ca7c : 0xeddc8f,
        transparent: true,
        opacity: isBasement ? 0.56 : 0.82,
        roughness: 0.78,
        metalness: 0.04,
        side: THREE.DoubleSide,
      });

      const slabGeo = new THREE.PlaneGeometry(sizeX, sizeY, 8, 8);
      const slab = new THREE.Mesh(slabGeo, mat);
      this.registerSurfaceMesh(slab, { edgeColor: 0x3f3e1f, edgeOpacity: 0.82, edgeScale: 1.0008 });
      slab.rotation.x = -Math.PI / 2;
      slab.position.y = this.levelToY(level);
      slab.userData.slabLevel = level;
      slab.userData.slabSag = 0;
      slab.userData.slabHalfX = sizeX * 0.5;
      slab.userData.slabHalfY = sizeY * 0.5;
      this.slabs.push(slab);
      this.slabGroup.add(slab);
      this.registerAttachment(slab, level);
      this.registerSlabBody(slab, level);

      if (p.slabType === "kaset") {
        const ribMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(this.T().elSurface), transparent: true, opacity: isBasement ? 0.48 : 0.68, roughness: 0.82, metalness: 0.03 });

        for (let ix = 0; ix < p.spansX.length; ix += 1) {
          const rib = new THREE.Mesh(this.box, ribMat);
          this.registerSurfaceMesh(rib, { edgeColor: 0x4a4825, edgeOpacity: 0.70, edgeScale: 1.0012 });
          rib.scale.set(0.14, 0.20, sizeY);
          rib.position.set(p.xCoords[ix] + p.spansX[ix] * 0.5, this.levelToY(level) - 0.10, 0);
          this.slabGroup.add(rib);
          this.registerAttachment(rib, level);
          this.registerSlabBody(rib, level);
        }

        for (let iy = 0; iy < p.spansY.length; iy += 1) {
          const rib = new THREE.Mesh(this.box, ribMat);
          this.registerSurfaceMesh(rib, { edgeColor: 0x4a4825, edgeOpacity: 0.70, edgeScale: 1.0012 });
          rib.scale.set(sizeX, 0.20, 0.14);
          rib.position.set(0, this.levelToY(level) - 0.10, p.yCoords[iy] + p.spansY[iy] * 0.5);
          this.slabGroup.add(rib);
          this.registerAttachment(rib, level);
          this.registerSlabBody(rib, level);
        }
      }
    }
  }

  createEnvelope() {
    const p = this.params;
    const xMin = p.xCoords[0];
    const xMax = p.xCoords[p.xCoords.length - 1];
    const yMin = p.yCoords[0];
    const yMax = p.yCoords[p.yCoords.length - 1];

    const t = 0.16;
    const clearH = p.storyHeight * 0.75;

    const wallMat = new THREE.MeshStandardMaterial({ color: 0xecf2f8, transparent: true, opacity: 0.78, roughness: 0.78, metalness: 0.03 });
    const glassMat = new THREE.MeshPhysicalMaterial({ color: 0xd8ecff, transparent: true, opacity: 0.46, transmission: 0.64, roughness: 0.10, metalness: 0.02, thickness: 0.16 });
    // Faz 7: Pencere çerçeve malzemesi
    const frameMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(this.T().surface4), roughness: 0.9, metalness: 0.0, transparent: true, opacity: 0.90 });
    const frameT = 0.03; // Çerçeve kalınlığı

    const addPanel = (x, y, z, sx, sy, sz, level, axis, levelIdx) => {
      // Faz 7: Cephe renk varyasyonu — kat bazında hafif renk değişimi
      const variation = 0.96 + 0.04 * Math.sin(levelIdx * 0.7);
      const wallColor = new THREE.Color(0xecf2f8).multiplyScalar(variation);
      const panelMat = wallMat.clone();
      panelMat.color.copy(wallColor);

      // Pencere boyutları
      const winSX = axis === "x" ? sx * 0.58 : sx * 0.75;
      const winSY = sy * 0.50;
      const winSZ = axis === "x" ? sz * 0.75 : sz * 0.58;
      const winCY = y + sy * 0.03; // pencere merkez Y
      const recess = 0.05; // pencere niş derinliği

      // Duvarı pencere etrafında 4 parçaya böl (üst şerit, alt şerit, sol şerit, sağ şerit)
      const topH = (y + sy * 0.5) - (winCY + winSY * 0.5);
      const botH = (winCY - winSY * 0.5) - (y - sy * 0.5);
      if (axis === "x") {
        const leftW = (sx - winSX) * 0.5;
        // Üst şerit — tam genişlik
        if (topH > 0.01) {
          const wt = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wt, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wt.scale.set(sx, topH, sz);
          wt.position.set(x, winCY + winSY * 0.5 + topH * 0.5, z);
          this.envelopeGroup.add(wt);
          this.registerAttachment(wt, level);
        }
        // Alt şerit — tam genişlik
        if (botH > 0.01) {
          const wb = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wb, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wb.scale.set(sx, botH, sz);
          wb.position.set(x, winCY - winSY * 0.5 - botH * 0.5, z);
          this.envelopeGroup.add(wb);
          this.registerAttachment(wb, level);
        }
        // Sol şerit — pencere yüksekliğinde
        if (leftW > 0.01) {
          const wl = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wl, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wl.scale.set(leftW, winSY, sz);
          wl.position.set(x - winSX * 0.5 - leftW * 0.5, winCY, z);
          this.envelopeGroup.add(wl);
          this.registerAttachment(wl, level);
        }
        // Sağ şerit — pencere yüksekliğinde
        if (leftW > 0.01) {
          const wr = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wr, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wr.scale.set(leftW, winSY, sz);
          wr.position.set(x + winSX * 0.5 + leftW * 0.5, winCY, z);
          this.envelopeGroup.add(wr);
          this.registerAttachment(wr, level);
        }
      } else {
        const leftW = (sz - winSZ) * 0.5;
        // Üst şerit
        if (topH > 0.01) {
          const wt = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wt, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wt.scale.set(sx, topH, sz);
          wt.position.set(x, winCY + winSY * 0.5 + topH * 0.5, z);
          this.envelopeGroup.add(wt);
          this.registerAttachment(wt, level);
        }
        // Alt şerit
        if (botH > 0.01) {
          const wb = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wb, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wb.scale.set(sx, botH, sz);
          wb.position.set(x, winCY - winSY * 0.5 - botH * 0.5, z);
          this.envelopeGroup.add(wb);
          this.registerAttachment(wb, level);
        }
        // Sol şerit
        if (leftW > 0.01) {
          const wl = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wl, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wl.scale.set(sx, winSY, leftW);
          wl.position.set(x, winCY, z - winSZ * 0.5 - leftW * 0.5);
          this.envelopeGroup.add(wl);
          this.registerAttachment(wl, level);
        }
        // Sağ şerit
        if (leftW > 0.01) {
          const wr = new THREE.Mesh(this.box, panelMat);
          this.registerSurfaceMesh(wr, { edgeColor: 0x2b3340, edgeOpacity: 0.70 });
          wr.scale.set(sx, winSY, leftW);
          wr.position.set(x, winCY, z + winSZ * 0.5 + leftW * 0.5);
          this.envelopeGroup.add(wr);
          this.registerAttachment(wr, level);
        }
      }

      // Cam panel — niş efekti: camı duvardan biraz içeri al
      const win = new THREE.Mesh(this.box, glassMat);
      this.registerSurfaceMesh(win, { edgeColor: 0x2c4258, edgeOpacity: 0.48, edgeScale: 1.001, stressRole: "window", stressWeight: 0.45 });
      win.scale.set(winSX, winSY, winSZ);
      if (axis === "x") {
        win.position.set(x, winCY, z > 0 ? z - recess : z + recess);
      } else {
        win.position.set(x > 0 ? x - recess : x + recess, winCY, z);
      }
      this.windowGroup.add(win);
      this.registerAttachment(win, level);

      // Pencere çerçevesi (4 kenar)
      const fz = axis === "x" ? (z > 0 ? z - recess : z + recess) : z;
      const fx = axis === "x" ? x : (x > 0 ? x - recess : x + recess);
      // Üst çerçeve
      const ftop = new THREE.Mesh(this.box, frameMat);
      ftop.scale.set(winSX + frameT * 2, frameT, axis === "x" ? frameT : winSZ + frameT * 2);
      ftop.position.set(fx, winCY + winSY * 0.5 + frameT * 0.5, fz);
      this.windowGroup.add(ftop);
      this.registerAttachment(ftop, level);
      // Alt çerçeve
      const fbot = new THREE.Mesh(this.box, frameMat);
      fbot.scale.set(winSX + frameT * 2, frameT, axis === "x" ? frameT : winSZ + frameT * 2);
      fbot.position.set(fx, winCY - winSY * 0.5 - frameT * 0.5, fz);
      this.windowGroup.add(fbot);
      this.registerAttachment(fbot, level);
      // Sol çerçeve
      const fleft = new THREE.Mesh(this.box, frameMat);
      if (axis === "x") {
        fleft.scale.set(frameT, winSY, frameT);
        fleft.position.set(fx - winSX * 0.5 - frameT * 0.5, winCY, fz);
      } else {
        fleft.scale.set(frameT, winSY, frameT);
        fleft.position.set(fx, winCY, fz - winSZ * 0.5 - frameT * 0.5);
      }
      this.windowGroup.add(fleft);
      this.registerAttachment(fleft, level);
      // Sağ çerçeve
      const fright = new THREE.Mesh(this.box, frameMat);
      if (axis === "x") {
        fright.scale.set(frameT, winSY, frameT);
        fright.position.set(fx + winSX * 0.5 + frameT * 0.5, winCY, fz);
      } else {
        fright.scale.set(frameT, winSY, frameT);
        fright.position.set(fx, winCY, fz + winSZ * 0.5 + frameT * 0.5);
      }
      this.windowGroup.add(fright);
      this.registerAttachment(fright, level);
    };

    for (let level = p.basements + 1; level <= p.totalLevels; level += 1) {
      const y = this.levelToY(level - 1) + clearH * 0.5 + 0.12;
      const lvlIdx = level - p.basements - 1;

      for (let ix = 0; ix < p.spansX.length; ix += 1) {
        const x = p.xCoords[ix] + p.spansX[ix] * 0.5;
        addPanel(x, y, yMax + t * 0.5, p.spansX[ix] * 0.92, clearH, t, level, "x", lvlIdx);
        addPanel(x, y, yMin - t * 0.5, p.spansX[ix] * 0.92, clearH, t, level, "x", lvlIdx);
      }

      for (let iy = 0; iy < p.spansY.length; iy += 1) {
        const z = p.yCoords[iy] + p.spansY[iy] * 0.5;
        addPanel(xMax + t * 0.5, y, z, t, clearH, p.spansY[iy] * 0.92, level, "y", lvlIdx);
        addPanel(xMin - t * 0.5, y, z, t, clearH, p.spansY[iy] * 0.92, level, "y", lvlIdx);
      }
    }
  }

  createRoof() {
    const p = this.params;
    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const sizeY = p.spansY.reduce((a, b) => a + b, 0);
    const y = this.levelToY(p.totalLevels);

    // --- Kırma çatı (hip roof) ---
    const overhang = 1.2;
    const roofW = sizeX + overhang * 2;
    const roofD = sizeY + overhang * 2;
    const ridgeH = Math.min(roofW, roofD) * 0.15 + 0.3; // Mahya yüksekliği (~%15 eğim)
    const baseY = y + 0.12;

    // Roof planes. Two tonal steps of the surface token rather than a tile
    // hue: the pitch reads from the tone break and the ridge line, the way
    // it would on a drawn elevation.
    const roofTone = new THREE.Color(this.T().elSurface);
    const roofToneDark = roofTone.clone().multiplyScalar(0.74);
    const tileMat = new THREE.MeshStandardMaterial({
      color: roofTone, roughness: 0.9, metalness: 0.0,
      transparent: true, opacity: 0.92, side: THREE.DoubleSide,
    });
    const tileDarkMat = new THREE.MeshStandardMaterial({
      color: roofToneDark, roughness: 0.9, metalness: 0.0,
      transparent: true, opacity: 0.90, side: THREE.DoubleSide,
    });

    // Mahya (ridge) — uzun kenar boyunca
    const ridgeLen = Math.max(roofW - roofD, 0);
    const halfW = roofW * 0.5;
    const halfD = roofD * 0.5;

    // 4 yüzey: Ön, arka, sol, sağ eğimli yüzeyler
    // Kırma çatı geometrisi — BufferGeometry ile üçgenler

    // Ön yüzey (Z+ tarafı)
    const frontGeo = new THREE.BufferGeometry();
    const fv = new Float32Array([
      -halfW, baseY, halfD,     // sol alt
       halfW, baseY, halfD,     // sağ alt
       ridgeLen * 0.5, baseY + ridgeH, 0,  // sağ üst (mahya)
      -ridgeLen * 0.5, baseY + ridgeH, 0,  // sol üst (mahya)
    ]);
    frontGeo.setAttribute("position", new THREE.BufferAttribute(fv, 3));
    frontGeo.setIndex([0, 1, 2, 0, 2, 3]);
    frontGeo.computeVertexNormals();
    const frontMesh = new THREE.Mesh(frontGeo, tileMat);
    this.roofGroup.add(frontMesh);
    this.registerAttachment(frontMesh, p.totalLevels);
    this.registerLooseBody(frontMesh);

    // Arka yüzey (Z- tarafı)
    const backGeo = new THREE.BufferGeometry();
    const bv = new Float32Array([
       halfW, baseY, -halfD,
      -halfW, baseY, -halfD,
      -ridgeLen * 0.5, baseY + ridgeH, 0,
       ridgeLen * 0.5, baseY + ridgeH, 0,
    ]);
    backGeo.setAttribute("position", new THREE.BufferAttribute(bv, 3));
    backGeo.setIndex([0, 1, 2, 0, 2, 3]);
    backGeo.computeVertexNormals();
    const backMesh = new THREE.Mesh(backGeo, tileMat);
    this.roofGroup.add(backMesh);
    this.registerAttachment(backMesh, p.totalLevels);
    this.registerLooseBody(backMesh);

    // Sol yüzey (X- tarafı) — üçgen
    const leftGeo = new THREE.BufferGeometry();
    const lv = new Float32Array([
      -halfW, baseY, -halfD,
      -halfW, baseY,  halfD,
      -ridgeLen * 0.5, baseY + ridgeH, 0,
    ]);
    leftGeo.setAttribute("position", new THREE.BufferAttribute(lv, 3));
    leftGeo.setIndex([0, 1, 2]);
    leftGeo.computeVertexNormals();
    const leftMesh = new THREE.Mesh(leftGeo, tileDarkMat);
    this.roofGroup.add(leftMesh);
    this.registerAttachment(leftMesh, p.totalLevels);
    this.registerLooseBody(leftMesh);

    // Sağ yüzey (X+ tarafı) — üçgen
    const rightGeo = new THREE.BufferGeometry();
    const rv = new Float32Array([
       halfW, baseY,  halfD,
       halfW, baseY, -halfD,
       ridgeLen * 0.5, baseY + ridgeH, 0,
    ]);
    rightGeo.setAttribute("position", new THREE.BufferAttribute(rv, 3));
    rightGeo.setIndex([0, 1, 2]);
    rightGeo.computeVertexNormals();
    const rightMesh = new THREE.Mesh(rightGeo, tileDarkMat);
    this.roofGroup.add(rightMesh);
    this.registerAttachment(rightMesh, p.totalLevels);
    this.registerLooseBody(rightMesh);

    // Mahya çubuğu (ridge beam)
    const ridgeMat = new THREE.MeshStandardMaterial({
      color: roofTone.clone().multiplyScalar(0.56), roughness: 0.9, metalness: 0.0,
    });
    if (ridgeLen > 0.1) {
      const ridge = new THREE.Mesh(this.box, ridgeMat);
      ridge.scale.set(ridgeLen + 0.2, 0.10, 0.10);
      ridge.position.set(0, baseY + ridgeH + 0.02, 0);
      this.roofGroup.add(ridge);
      this.registerAttachment(ridge, p.totalLevels);
      this.registerLooseBody(ridge);
    }

    // Çatı kalınlığı (soffit) — alt yüzeyler + fascia kenar şeritleri
    const roofThickness = 0.15;
    const soffitY = baseY - roofThickness;
    const soffitMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(this.T().elSurface).multiplyScalar(0.62), roughness: 0.9, metalness: 0.0,
      transparent: true, opacity: 0.90, side: THREE.DoubleSide,
    });

    // Ön soffit (Z+ alt yüzey) — ters winding
    const sfGeo = new THREE.BufferGeometry();
    sfGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
       halfW, soffitY, halfD,
      -halfW, soffitY, halfD,
      -ridgeLen * 0.5, soffitY + ridgeH, 0,
       ridgeLen * 0.5, soffitY + ridgeH, 0,
    ]), 3));
    sfGeo.setIndex([0, 1, 2, 0, 2, 3]);
    sfGeo.computeVertexNormals();
    const sfMesh = new THREE.Mesh(sfGeo, soffitMat);
    this.roofGroup.add(sfMesh);
    this.registerAttachment(sfMesh, p.totalLevels);
    this.registerLooseBody(sfMesh);

    // Arka soffit (Z- alt yüzey) — ters winding
    const sbGeo = new THREE.BufferGeometry();
    sbGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
      -halfW, soffitY, -halfD,
       halfW, soffitY, -halfD,
       ridgeLen * 0.5, soffitY + ridgeH, 0,
      -ridgeLen * 0.5, soffitY + ridgeH, 0,
    ]), 3));
    sbGeo.setIndex([0, 1, 2, 0, 2, 3]);
    sbGeo.computeVertexNormals();
    const sbMesh = new THREE.Mesh(sbGeo, soffitMat);
    this.roofGroup.add(sbMesh);
    this.registerAttachment(sbMesh, p.totalLevels);
    this.registerLooseBody(sbMesh);

    // Sol soffit (X- alt üçgen)
    const slGeo = new THREE.BufferGeometry();
    slGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
      -halfW, soffitY,  halfD,
      -halfW, soffitY, -halfD,
      -ridgeLen * 0.5, soffitY + ridgeH, 0,
    ]), 3));
    slGeo.setIndex([0, 1, 2]);
    slGeo.computeVertexNormals();
    const slMesh = new THREE.Mesh(slGeo, soffitMat);
    this.roofGroup.add(slMesh);
    this.registerAttachment(slMesh, p.totalLevels);
    this.registerLooseBody(slMesh);

    // Sağ soffit (X+ alt üçgen)
    const srGeo = new THREE.BufferGeometry();
    srGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
       halfW, soffitY, -halfD,
       halfW, soffitY,  halfD,
       ridgeLen * 0.5, soffitY + ridgeH, 0,
    ]), 3));
    srGeo.setIndex([0, 1, 2]);
    srGeo.computeVertexNormals();
    const srMesh = new THREE.Mesh(srGeo, soffitMat);
    this.roofGroup.add(srMesh);
    this.registerAttachment(srMesh, p.totalLevels);
    this.registerLooseBody(srMesh);

    // Fascia (kenar şeritleri) — 4 kenar, üst-alt yüzey arası
    const fasciaMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(this.T().elSurface).multiplyScalar(0.86), roughness: 0.9, metalness: 0.0,
      transparent: true, opacity: 0.88, side: THREE.DoubleSide,
    });

    // Ön fascia (Z+ kenar)
    const ffGeo = new THREE.BufferGeometry();
    ffGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
      -halfW, baseY, halfD,
       halfW, baseY, halfD,
       halfW, soffitY, halfD,
      -halfW, soffitY, halfD,
    ]), 3));
    ffGeo.setIndex([0, 1, 2, 0, 2, 3]);
    ffGeo.computeVertexNormals();
    this.roofGroup.add(new THREE.Mesh(ffGeo, fasciaMat));

    // Arka fascia (Z- kenar)
    const fbGeo = new THREE.BufferGeometry();
    fbGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
       halfW, baseY, -halfD,
      -halfW, baseY, -halfD,
      -halfW, soffitY, -halfD,
       halfW, soffitY, -halfD,
    ]), 3));
    fbGeo.setIndex([0, 1, 2, 0, 2, 3]);
    fbGeo.computeVertexNormals();
    this.roofGroup.add(new THREE.Mesh(fbGeo, fasciaMat));

    // Sol fascia (X- kenar)
    const flGeo = new THREE.BufferGeometry();
    flGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
      -halfW, baseY, -halfD,
      -halfW, baseY,  halfD,
      -halfW, soffitY,  halfD,
      -halfW, soffitY, -halfD,
    ]), 3));
    flGeo.setIndex([0, 1, 2, 0, 2, 3]);
    flGeo.computeVertexNormals();
    this.roofGroup.add(new THREE.Mesh(flGeo, fasciaMat));

    // Sağ fascia (X+ kenar)
    const frGeo = new THREE.BufferGeometry();
    frGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
       halfW, baseY,  halfD,
       halfW, baseY, -halfD,
       halfW, soffitY, -halfD,
       halfW, soffitY,  halfD,
    ]), 3));
    frGeo.setIndex([0, 1, 2, 0, 2, 3]);
    frGeo.computeVertexNormals();
    this.roofGroup.add(new THREE.Mesh(frGeo, fasciaMat));

    // Saçak bandı — çatı tabanında koyu şerit (soffit seviyesine ayarlı)
    const eaveH = 0.08;
    const eaveMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(this.T().surface4), roughness: 0.9, metalness: 0.0, transparent: true, opacity: 0.88 });
    const eave = new THREE.Mesh(this.box, eaveMat);
    eave.scale.set(roofW + 0.2, eaveH, roofD + 0.2);
    eave.position.set(0, soffitY - 0.04, 0);
    this.roofGroup.add(eave);
    this.registerAttachment(eave, p.totalLevels);
    this.registerLooseBody(eave);
  }

  createBalconies() {
    const p = this.params;
    if (!p.useBalcony) {
      return;
    }

    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const sizeY = p.spansY.reduce((a, b) => a + b, 0);

    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(this.T().elSurface), transparent: true, opacity: 0.82, roughness: 0.9, metalness: 0.0 });
    // Faz 7: Korkuluk malzemesi
    const railMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(this.T().surface4), roughness: 0.9, metalness: 0.0, transparent: true, opacity: 0.85 });
    const railH = 1.0;   // Korkuluk yüksekliği
    const railT = 0.04;  // Korkuluk kalınlığı
    const postSpacing = 1.5; // Dikme aralığı

    // Helper: korkuluk ekle (konum, boyut, yön)
    const addRailing = (bx, by, bz, rWidth, rDir, level) => {
      // Üst korkuluk çubuğu
      const topRail = new THREE.Mesh(this.box, railMat);
      if (rDir === "z") {
        topRail.scale.set(rWidth, railT, railT);
        topRail.position.set(bx, by + railH, bz);
      } else {
        topRail.scale.set(railT, railT, rWidth);
        topRail.position.set(bx, by + railH, bz);
      }
      this.balconyGroup.add(topRail);
      this.registerAttachment(topRail, level);

      // Dikey dikmeler
      const count = Math.max(2, Math.floor(rWidth / postSpacing) + 1);
      for (let j = 0; j < count; j++) {
        const t = count > 1 ? j / (count - 1) : 0.5;
        const post = new THREE.Mesh(this.box, railMat);
        post.scale.set(railT, railH, railT);
        if (rDir === "z") {
          post.position.set(bx - rWidth * 0.5 + t * rWidth, by + railH * 0.5, bz);
        } else {
          post.position.set(bx, by + railH * 0.5, bz - rWidth * 0.5 + t * rWidth);
        }
        this.balconyGroup.add(post);
        this.registerAttachment(post, level);
      }
    };

    // Çatı katında (en üst kat) balkon ve korkuluk olmamalı
    const topLevel = p.totalLevels;
    for (let level = p.basements + 1; level <= p.totalLevels; level += 1) {
      const y = this.levelToY(level);
      const isTopFloor = level === topLevel;

      if (p.balconySide === "front" || p.balconySide === "frontBack" || p.balconySide === "all") {
        const b = new THREE.Mesh(this.box, mat);
        this.registerSurfaceMesh(b, { edgeColor: 0x2e3947, edgeOpacity: 0.66 });
        b.scale.set(sizeX * 0.86, 0.14, p.balconyDepth);
        b.position.set(0, y - 0.07, sizeY * 0.5 + p.balconyDepth * 0.5);
        this.balconyGroup.add(b);
        this.registerAttachment(b, level);
        this.registerLooseBody(b);
        // Faz 7: Ön balkon korkuluğu — çatı katı hariç
        if (!isTopFloor) {
          addRailing(0, y - 0.07, sizeY * 0.5 + p.balconyDepth, sizeX * 0.86, "z", level);
        }
      }

      if (p.balconySide === "frontBack" || p.balconySide === "all") {
        const b = new THREE.Mesh(this.box, mat);
        this.registerSurfaceMesh(b, { edgeColor: 0x2e3947, edgeOpacity: 0.66 });
        b.scale.set(sizeX * 0.86, 0.14, p.balconyDepth);
        b.position.set(0, y - 0.07, -sizeY * 0.5 - p.balconyDepth * 0.5);
        this.balconyGroup.add(b);
        this.registerAttachment(b, level);
        this.registerLooseBody(b);
        // Faz 7: Arka balkon korkuluğu — çatı katı hariç
        if (!isTopFloor) {
          addRailing(0, y - 0.07, -sizeY * 0.5 - p.balconyDepth, sizeX * 0.86, "z", level);
        }
      }

      if (p.balconySide === "all") {
        const bx = new THREE.Mesh(this.box, mat);
        this.registerSurfaceMesh(bx, { edgeColor: 0x2e3947, edgeOpacity: 0.66 });
        bx.scale.set(p.balconyDepth, 0.14, sizeY * 0.60);
        bx.position.set(sizeX * 0.5 + p.balconyDepth * 0.5, y - 0.07, 0);
        this.balconyGroup.add(bx);
        this.registerAttachment(bx, level);
        this.registerLooseBody(bx);
        // Faz 7: Sağ balkon korkuluğu — çatı katı hariç
        if (!isTopFloor) {
          addRailing(sizeX * 0.5 + p.balconyDepth, y - 0.07, 0, sizeY * 0.60, "x", level);
        }

        const bx2 = new THREE.Mesh(this.box, mat);
        this.registerSurfaceMesh(bx2, { edgeColor: 0x2e3947, edgeOpacity: 0.66 });
        bx2.scale.set(p.balconyDepth, 0.14, sizeY * 0.60);
        bx2.position.set(-sizeX * 0.5 - p.balconyDepth * 0.5, y - 0.07, 0);
        this.balconyGroup.add(bx2);
        this.registerAttachment(bx2, level);
        this.registerLooseBody(bx2);
        // Faz 7: Sol balkon korkuluğu — çatı katı hariç
        if (!isTopFloor) {
          addRailing(-sizeX * 0.5 - p.balconyDepth, y - 0.07, 0, sizeY * 0.60, "x", level);
        }
      }
    }
  }

  // ═══════════════ Faz 3: Toprak Kesiti ve Kazı Görünümü ═══════════════
  createTerrainGeometry() {
    this.terrainGroup.clear();
    const p = this.params;
    if (!p || p.basements <= 0) return; // Bodrum yoksa toprak kesit gereksiz

    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const sizeZ = p.spansY.reduce((a, b) => a + b, 0);
    const groundY = 0; // levelToY(basements) = 0
    const basementDepth = p.basements * p.storyHeight;
    const extraDepth = 2.5; // Temel altına ek derinlik
    const totalDepth = basementDepth + extraDepth;
    const margin = 3.0; // Bina kenarından dışa doğru uzantı
    const slopeRun = 2.5; // Kazı kenar eğimi (45° yakın)

    // Toprak katmanları (üstten alta)
    const layers = [
      { name: "topsoil",  color: 0x4a3728, thickness: 0.5 },  // Bitkisel toprak
      { name: "clay",     color: 0x8B7355, thickness: 2.0 },  // Kil/silt
      { name: "sand",     color: 0xC4A569, thickness: 2.0 },  // Kum
      { name: "bedrock",  color: 0x7a7a78, thickness: totalDepth }, // Anakaya (geri kalan)
    ];

    // Kazı açık yüzler: ön (Z+) ve sağ (X+)
    // Kapalı toprak duvarı: arka (Z-) ve sol (X-)

    // --- Arka duvar (Z- tarafı) ---
    this._createTerrainWall(
      -(sizeX / 2 + margin), sizeX / 2 + margin, // X aralığı
      -(sizeZ / 2 + margin),                       // Z konumu (sabit)
      groundY, totalDepth, layers, "back"
    );

    // --- Sol duvar (X- tarafı) ---
    this._createTerrainWall(
      -(sizeZ / 2 + margin), sizeZ / 2 + margin, // Z aralığı (duvar boyunca)
      -(sizeX / 2 + margin),                       // X konumu (sabit)
      groundY, totalDepth, layers, "left"
    );

    // --- Kazı eğimli kenarlar (ön Z+ ve sağ X+) ---
    this._createExcavationSlope(
      -(sizeX / 2 + margin), sizeX / 2 + margin,
      sizeZ / 2 + margin, slopeRun,
      groundY, totalDepth, layers, "front"
    );
    this._createExcavationSlope(
      -(sizeZ / 2 + margin), sizeZ / 2 + margin,
      sizeX / 2 + margin, slopeRun,
      groundY, totalDepth, layers, "right"
    );

    // --- Taban düzlemi (kazı tabanı) ---
    const floorGeo = new THREE.PlaneGeometry(
      sizeX + margin * 2, sizeZ + margin * 2
    );
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x7a7a78, // Anakaya rengi
      transparent: true,
      opacity: 0.55,
      roughness: 0.95,
      metalness: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, groundY - totalDepth, 0);
    floor.renderOrder = -1;
    this.terrainGroup.add(floor);

    // Zemin toggle durumuna bağlı görünürlük
    this.terrainGroup.visible = this.ui.layerGround?.checked || false;
  }

  _createTerrainWall(spanMin, spanMax, fixedCoord, groundY, totalDepth, layers, side) {
    const width = spanMax - spanMin;
    let yTop = groundY;

    for (const layer of layers) {
      if (yTop <= groundY - totalDepth) break;
      const h = Math.min(layer.thickness, yTop - (groundY - totalDepth));
      if (h <= 0) break;

      const segsW = Math.max(2, Math.ceil(width / 1.5));
      const segsH = Math.max(2, Math.ceil(h / 0.8));
      const geo = new THREE.PlaneGeometry(width, h, segsW, segsH);
      const posAttr = geo.attributes.position;
      const colors = new Float32Array(posAttr.count * 3);
      const baseR = ((layer.color >> 16) & 0xFF) / 255;
      const baseG = ((layer.color >> 8) & 0xFF) / 255;
      const baseB = (layer.color & 0xFF) / 255;

      for (let i = 0; i < posAttr.count; i++) {
        const px = posAttr.getX(i);
        const py = posAttr.getY(i);
        const n = Math.sin(px * 2.1 + py * 3.7) * 0.04
                + Math.sin(px * 5.3 - py * 2.1 + 0.8) * 0.025
                + Math.sin((px * 1.4 + py * 1.9) * 2.2) * 0.018;
        colors[i * 3 + 0] = clamp(baseR + n, 0, 1);
        colors[i * 3 + 1] = clamp(baseG + n * 0.85, 0, 1);
        colors[i * 3 + 2] = clamp(baseB + n * 0.7, 0, 1);
      }
      geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.82,
        roughness: 0.92,
        metalness: 0.01,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);

      const yCenter = yTop - h / 2;

      if (side === "back") {
        mesh.position.set((spanMin + spanMax) / 2, yCenter, fixedCoord);
      } else {
        mesh.rotation.y = Math.PI / 2;
        mesh.position.set(fixedCoord, yCenter, (spanMin + spanMax) / 2);
      }

      mesh.renderOrder = -1;
      this.terrainGroup.add(mesh);
      yTop -= h;
    }
  }

  _createExcavationSlope(spanMin, spanMax, fixedCoord, slopeRun, groundY, totalDepth, layers, side) {
    // Eğimli kazı kenarı — üstte zemin seviyesinde, altta kazı tabanında
    const width = spanMax - spanMin;
    const slopeH = totalDepth;
    const slopeLen = Math.hypot(slopeRun, slopeH);
    const angle = Math.atan2(slopeH, slopeRun);

    // Basitleştirilmiş tek parça eğim — üst renk toprak, alt renk anakaya
    const geo = new THREE.PlaneGeometry(width, slopeLen, 1, 8);
    const posAttr = geo.attributes.position;
    const colors = new Float32Array(posAttr.count * 3);

    // Katman renkleri (normalleştirilmiş)
    const layerColors = [
      { r: 0x4a / 255, g: 0x37 / 255, b: 0x28 / 255, end: 0.07 },  // topsoil
      { r: 0x8B / 255, g: 0x73 / 255, b: 0x55 / 255, end: 0.35 },  // clay
      { r: 0xC4 / 255, g: 0xA5 / 255, b: 0x69 / 255, end: 0.65 },  // sand
      { r: 0x7a / 255, g: 0x7a / 255, b: 0x78 / 255, end: 1.0 },   // bedrock
    ];

    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i); // -slopeLen/2 ... +slopeLen/2
      const xPos = posAttr.getX(i);
      const t = clamp(0.5 - y / slopeLen, 0, 1); // 0=üst, 1=alt
      let lr = layerColors[layerColors.length - 1];
      for (const lc of layerColors) {
        if (t <= lc.end) { lr = lc; break; }
      }
      // Toprak noise pattern — gerçekçi doku
      const n1 = Math.sin(xPos * 2.3 + t * 7.1) * 0.035;
      const n2 = Math.sin(xPos * 5.7 - t * 4.3 + 1.2) * 0.025;
      const n3 = Math.sin((xPos + t * 3.0) * 1.8) * 0.020;
      const noise = n1 + n2 + n3;
      colors[i * 3 + 0] = clamp(lr.r + noise, 0, 1);
      colors[i * 3 + 1] = clamp(lr.g + noise * 0.85, 0, 1);
      colors[i * 3 + 2] = clamp(lr.b + noise * 0.7, 0, 1);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.75,
      roughness: 0.94,
      metalness: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);

    // Eğimi konumlandır
    const yCenter = groundY - slopeH / 2;
    if (side === "front") {
      // Z+ kenarı — X boyunca uzanır, Z'ye doğru eğimli
      mesh.rotation.x = -(Math.PI / 2 - angle);
      mesh.position.set(
        (spanMin + spanMax) / 2,
        yCenter,
        fixedCoord + slopeRun / 2
      );
    } else {
      // X+ kenarı — Z boyunca uzanır, X'e doğru eğimli
      mesh.rotation.y = Math.PI / 2;
      mesh.rotation.x = -(Math.PI / 2 - angle);
      mesh.position.set(
        fixedCoord + slopeRun / 2,
        yCenter,
        (spanMin + spanMax) / 2
      );
    }

    mesh.renderOrder = -1;
    this.terrainGroup.add(mesh);
  }

  buildDynamicModel() {
    const p = this.params;
    const n = p.totalStories;

    const area = p.spansX.reduce((a, b) => a + b, 0) * p.spansY.reduce((a, b) => a + b, 0);
    const floorGravityLoadNm2 = (p.deadLoad + p.liveLoad * p.liveLoadCombo) * 1000;
    const baseFloorW = area * floorGravityLoadNm2;

    this.sim.mass = [];
    const levelW = [];

    for (let i = 0; i < n; i += 1) {
      const isBasement = i < p.basements;
      const w = baseFloorW * (isBasement ? 1.14 : 1.0);
      this.sim.mass.push(w / G);
      levelW.push(w);
    }

    const totalWeight = levelW.reduce((a, b) => a + b, 0);

    this.sim.axialPerColumn = [];
    for (let s = 0; s < n; s += 1) {
      let above = 0;
      for (let j = s; j < n; j += 1) {
        above += levelW[j];
      }
      const colsAtStory = Math.max(this.storyColumns[s]?.length || 0, 1);
      this.sim.axialPerColumn.push(above / colsAtStory);
    }

    const contactArea = Math.max(area * p.foundationModel.contactRatio, area * 0.2);
    const qDemand = totalWeight / contactArea / 1000;
    const utilization = qDemand / Math.max(p.soil.qAllow, 1);

    const stressPenalty = clamp(1 - Math.max(0, utilization - 1) * 0.34, 0.40, 1.25);
    const isolatorKScale =
      p.isolatorType === "none"
        ? 1
        : clamp(p.isolatorModel.kFactor * clamp(1.05 - Math.max(0, p.isolatorPeriod - 1.2) * 0.06, 0.68, 1.05), 0.38, 0.95);
    const workmanshipK = clamp(p.defectModel?.stiffness || 1, 0.45, 1.0) ** 0.30;
    const foundationK = p.foundationModel.kFactor * stressPenalty * isolatorKScale * workmanshipK;

    const baseColKX = [];
    const baseColKY = [];
    const baseWallKX = [];
    const baseWallKY = [];

    for (let s = 0; s < n; s += 1) {
      let colKX = 0;
      let colKY = 0;

      for (const col of this.storyColumns[s]) {
        const Iy = (col.b * col.h ** 3) / 12;
        const Iz = (col.h * col.b ** 3) / 12;
        const crackedCol = 0.70; // TBDY-2018 Tablo 4.2 – kolon çatlak kesit katsayısı
        colKX += (12 * col.E * Iz * crackedCol) / col.len ** 3;
        colKY += (12 * col.E * Iy * crackedCol) / col.len ** 3;
      }

      let wallKX = 0;
      let wallKY = 0;

      for (const wall of this.storyWalls[s]) {
        const I = (wall.thickness * wall.length ** 3) / 12;
        const hw_lw = p.storyHeight / Math.max(wall.length, 0.3);
        const shearFlex = 1 / (1 + 3.6 * hw_lw * hw_lw);
        const crackedSection = 0.50;
        const k = (12 * wall.E * I * crackedSection * shearFlex) / p.storyHeight ** 3;

        // A wall's length runs along its orientation axis (see addWallPier,
        // createCoreWalls and updateWallTransforms), and `I` above is the
        // in-plane second moment of that length. A shear wall resists load in
        // its own plane, so the full stiffness belongs to the orientation axis;
        // the out-of-plane direction keeps a nominal 25% share.
        if (wall.orientation === "x") {
          wallKX += k;
          wallKY += 0.25 * k;
        } else {
          wallKY += k;
          wallKX += 0.25 * k;
        }
      }

      const expBeamX = Math.max((p.xCoords.length - 1) * p.yCoords.length, 0);
      const expBeamY = Math.max(p.xCoords.length * (p.yCoords.length - 1), 0);
      const expBeamTot = Math.max(expBeamX + expBeamY, 1);
      const beamPresence = clamp(this.storyBeams[s].length / expBeamTot, 0, 1);
      const Ib = (p.beamB * p.beamH ** 3) / 12 * 0.35; // TBDY-2018 Tablo 4.2 – kiriş çatlak kesit katsayısı
      const Ic = (p.colB * p.colH ** 3) / 12 * 0.70; // TBDY-2018 Tablo 4.2 – kolon çatlak kesit katsayısı
      const avgSpanX = p.spansX.reduce((a, b) => a + b, 0) / Math.max(p.spansX.length, 1);
      const avgSpanY = p.spansY.reduce((a, b) => a + b, 0) / Math.max(p.spansY.length, 1);
      const colLen = p.storyHeight;
      const rhoX = (Ib / avgSpanX) / Math.max(Ic / colLen, 1e-12);
      const rhoY = (Ib / avgSpanY) / Math.max(Ic / colLen, 1e-12);
      const alphaX = clamp((6 * rhoX) / (6 + rhoX), 0.25, 1.0);
      const alphaY = clamp((6 * rhoY) / (6 + rhoY), 0.25, 1.0);
      colKX *= beamPresence * alphaX + (1 - beamPresence) * 0.25;
      colKY *= beamPresence * alphaY + (1 - beamPresence) * 0.25;

      // Bodrum katlarda çevre perde ve zemin etkisi ile rijitlik artar
      // NOT: Gerçekte 2-5× olabilir; 1.20 konservatif alt sınır yaklaşımıdır.
      const basementFactor = s < p.basements ? 1.20 : 1.0;

      baseColKX.push(Math.max(colKX * foundationK * basementFactor, 1e4));
      baseColKY.push(Math.max(colKY * foundationK * basementFactor, 1e4));
      baseWallKX.push(Math.max(wallKX * foundationK * basementFactor, 0));
      baseWallKY.push(Math.max(wallKY * foundationK * basementFactor, 0));
    }

    const isoDampingBoost =
      p.isolatorType === "none"
        ? 0
        : clamp(p.isolatorModel.dampingAdd + Math.max(0, p.isolatorDamping - 0.05) * 0.50, 0.03, 0.30);
    const effDamping = clamp(
      p.damping + p.foundationModel.dampingAdd + p.soil.dampingAdd + Math.max(0, utilization - 1) * 0.014 + isoDampingBoost,
      0.02,
      0.38,
    );

    this.sim.baseColKX = baseColKX;
    this.sim.baseColKY = baseColKY;
    this.sim.baseWallKX = baseWallKX;
    this.sim.baseWallKY = baseWallKY;

    this.sim.colKX = [...baseColKX];
    this.sim.colKY = [...baseColKY];
    this.sim.wallKX = [...baseWallKX];
    this.sim.wallKY = [...baseWallKY];
    this.sim.storyKX = baseColKX.map((v, i) => v + baseWallKX[i]);
    this.sim.storyKY = baseColKY.map((v, i) => v + baseWallKY[i]);

    // Faz 6: Kat bazında izleme dizileri
    this.sim.eventLog = [];
    this.sim.storyMaxDrift = new Array(n).fill(0);
    this.sim.storyDamageState = new Array(n).fill("Elastic");

    this.sim.cX = [];
    this.sim.cY = [];

    for (let i = 0; i < n; i += 1) {
      const kx = this.sim.storyKX[i] + (i < n - 1 ? this.sim.storyKX[i + 1] : 0);
      const ky = this.sim.storyKY[i] + (i < n - 1 ? this.sim.storyKY[i + 1] : 0);
      const wx = Math.sqrt(kx / Math.max(this.sim.mass[i], 1));
      const wy = Math.sqrt(ky / Math.max(this.sim.mass[i], 1));
      this.sim.cX.push(2 * effDamping * this.sim.mass[i] * wx);
      this.sim.cY.push(2 * effDamping * this.sim.mass[i] * wy);
    }
    this.sim.maxOmega = this.computeMaxOmega();

    const totalHeight = p.floors * p.storyHeight;
    const epsilonY = p.fy / 200000;
    const avgSpan =
      (p.spansX.reduce((a, b) => a + b, 0) + p.spansY.reduce((a, b) => a + b, 0)) /
      Math.max(p.spansX.length + p.spansY.length, 1);
    const thetaY_frame = (0.5 * epsilonY * avgSpan) / Math.max(p.beamH, 0.1);
    const H_eff = 0.64 * totalHeight;
    const wallKTotal = baseWallKX.reduce((a, b) => a + b, 0) + baseWallKY.reduce((a, b) => a + b, 0);
    const colKTotal = baseColKX.reduce((a, b) => a + b, 0) + baseColKY.reduce((a, b) => a + b, 0);
    const wallShare = wallKTotal / Math.max(wallKTotal + colKTotal, 1);
    const maxWallLen = Math.max(...((this.storyWalls[0] || []).map((w) => w.length)), p.colH);
    const thetaY_wall = (0.33 * epsilonY * totalHeight) / maxWallLen;
    const yieldDisp_base = (1 - wallShare) * thetaY_frame * H_eff + wallShare * thetaY_wall * H_eff;
    const yieldDisp = yieldDisp_base * clamp(1 + Math.max(0, utilization - 1) * 0.23, 1, 1.35);
    const yieldShear = 0.10 * totalWeight * foundationK;
    const postK = (yieldShear / Math.max(yieldDisp, 1e-4)) * 0.07;
    const nRatio_avg = clamp(
      totalWeight / Math.max((this.storyColumns[0] || []).length * p.colB * p.colH * 0.85 * p.fck * 1e6, 1),
      0,
      0.8,
    );
    const workmanshipDuctility = clamp(p.defectModel?.ductility || 1, 0.35, 1.0);
    const ductility = clamp((2.0 + 3.0 * (1 - nRatio_avg)) * workmanshipDuctility, 1.2, 6.0);
    const ultimateDisp = yieldDisp * ductility * clamp(1 + Math.max(0, utilization - 1) * 0.40, 1, 1.4);
    const ultimateShear = yieldShear + postK * (ultimateDisp - yieldDisp);

    this.sim.duration = p.duration;
    this.sim.foundationDemandKPa = qDemand;
    this.sim.foundationUtilization = utilization;
    this.sim.foundationStiffnessFactor = foundationK;
    const periodTune = p.isolatorType === "none" ? 1 : clamp(p.quakeT / Math.max(p.isolatorPeriod, 0.8), 0.58, 1.0);
    const pgaReduceRaw =
      p.isolatorType === "none"
        ? 1
        : p.isolatorModel.pgaFactor * periodTune * clamp(1 - Math.max(0, p.isolatorDamping - 0.05) * 0.58, 0.62, 1);
    this.sim.isolationPgaFactor = clamp(pgaReduceRaw, 0.45, 1);
    this.sim.isolationText =
      p.isolatorType === "none"
        ? "Isolator off"
        : `${p.isolatorModel.name} active (PGA factor ${this.sim.isolationPgaFactor.toFixed(2)})`;
    this.sim.foundationRocking =
      p.foundationModel.rocking *
      clamp(1 + Math.max(0, utilization - 1) * 0.45, 1, 1.75) *
      (p.isolatorType === "none" ? 1 : 0.68);
    this.sim.fragilityIndex =
      (p.floors / 8) *
      (0.40 / p.colB) *
      (0.40 / p.colH) *
      (1.5 / p.rho) *
      p.soil.amp *
      (p.foundationType === "isolated" ? 1.12 : p.foundationType === "pile" ? 0.9 : 1.0) *
      (p.isolatorType === "none" ? 1.0 : clamp(0.78 + 0.30 * this.sim.isolationPgaFactor, 0.60, 0.92));
    this.sim.fragilityIndex *= 1 / clamp(p.defectModel?.globalResistance || 1, 0.35, 1.0);
    this.sim.defectSummary = p.defectModel?.summary || "Standard construction";

    this.sim.curve = { yieldDisp, yieldShear, ultimateDisp, ultimateShear };
    this.updateWeakAxisAndResonance();

    if (utilization <= 0.75) {
      this.ui.soilLine.textContent =
        `Soil check: q_d = ${qDemand.toFixed(0)} kPa <= q_allow ${p.soil.qAllow.toFixed(0)} kPa (safe)`;
    } else if (utilization <= 1.0) {
      this.ui.soilLine.textContent = `Soil check: q_d = ${qDemand.toFixed(0)} kPa, near the limit`;
    } else {
      this.ui.soilLine.textContent =
        `Soil check: q_d = ${qDemand.toFixed(0)} kPa > q_allow ${p.soil.qAllow.toFixed(0)} kPa (at risk)`;
    }

    this.prepareRunState();
  }

  prepareRunState() {
    const seed = parseSeed(this.seedInput.value);
    this.randomVisual = mulberry32(seed ^ 0x13b4a9d7);
    this.randomDebris = mulberry32(seed ^ 0x537a06e1);
    this.physicsRemainder = 0;
    const n = this.params.totalStories;

    this.sim.uX = Array.from({ length: n }, () => 0);
    this.sim.vX = Array.from({ length: n }, () => 0);
    this.sim.aX = Array.from({ length: n }, () => 0);
    this.sim.uY = Array.from({ length: n }, () => 0);
    this.sim.vY = Array.from({ length: n }, () => 0);
    this.sim.aY = Array.from({ length: n }, () => 0);

    this.sim.colKX = [...this.sim.baseColKX];
    this.sim.colKY = [...this.sim.baseColKY];
    this.sim.wallKX = [...this.sim.baseWallKX];
    this.sim.wallKY = [...this.sim.baseWallKY];
    this.sim.storyKX = this.sim.colKX.map((v, i) => v + this.sim.wallKX[i]);
    this.sim.storyKY = this.sim.colKY.map((v, i) => v + this.sim.wallKY[i]);

    // Scalar run counters live in resetSimState() so the two reset paths cannot
    // drift apart; only the extras a full rebuild needs are added here.
    this.resetSimState();
    this.sim.responseTrace = [{ x: 0, y: 0, t: 0, signal: 0, ratio: 0 }];
    this.sim.groundTrace = [{ t: 0, ag: 0, wave: "-" }];

    this.rootTilt.x = 0;
    this.rootTilt.z = 0;
    this.sim._liqTiltAccum = 0;
    this.sim._liqSinkAccum = 0;
    this._rootSinkY = 0;
    this.buildingRoot.position.y = 0;

    for (const mesh of this.surfaceMeshes) {
      if (mesh?.material?.color && mesh.userData?.stressBaseColor) {
        mesh.material.color.copy(mesh.userData.stressBaseColor);
      }
      if (mesh?.material?.emissive) {
        mesh.material.emissive.set("#000000");
      }
      mesh.userData.stressHeat = 0;
    }

    for (const col of this.columns) {
      col.damage = 0;
      col.heat = 0;
      col.instRatio = 0;
      col.failed = false;
      col.falling = false;
      col.velocity.set(0, 0, 0);
      col.angularVelocity.set(0, 0, 0);
      col.mesh.visible = true;
      col.mesh.material.color.copy(col.baseColor);
      col.mesh.material.emissive.set("#000000");
      col.rebar.lines.visible = true;
    }

    for (const beam of this.beams) {
      beam.damage = 0;
      beam.heat = 0;
      beam.instRatio = 0;
      beam.failed = false;
      beam.falling = false;
      beam.velocity.set(0, 0, 0);
      beam.angularVelocity.set(0, 0, 0);
      beam.mesh.visible = true;
      beam.mesh.material.color.copy(beam.baseColor);
      beam.mesh.material.emissive.set("#000000");
      beam.rebar.lines.visible = true;
    }

    for (const wall of this.walls) {
      wall.damage = 0;
      wall.heat = 0;
      wall.instRatio = 0;
      wall.failed = false;
      wall.falling = false;
      wall.velocity.set(0, 0, 0);
      wall.angularVelocity.set(0, 0, 0);
      wall.mesh.visible = true;
      wall.mesh.material.color.copy(wall.baseColor);
      wall.mesh.material.emissive.set("#000000");
    }

    for (const slab of this.slabBodies) {
      slab.falling = false;
      slab.collapseDelay = 0;
      slab.velocity.set(0, 0, 0);
      slab.angularVelocity.set(0, 0, 0);
      slab.mesh.visible = true;
      slab.mesh.userData.falling = false;
      slab.mesh.userData.dustHit = false;
    }

    for (const body of this.looseBodies) {
      body.falling = false;
      body.collapseDelay = 0;
      body.velocity.set(0, 0, 0);
      body.angularVelocity.set(0, 0, 0);
      body.mesh.visible = true;
      body.mesh.userData.falling = false;
      body.mesh.userData.dustHit = false;
    }

    this.resetDust();
    this.clearDamageLabels(); // Faz 3: Hasar etiketlerini temizle
    this.applyLayerVisibility();
  }

  resetSimState() {
    this.sim.running = false;
    this.sim.paused = false;
    this.sim.time = 0;
    this.sim.globalCollapse = false;
    this.sim.collapseStartTime = null;
    this.sim.maxDrift = 0;
    this.sim.maxDemandRatio = 0;
    this.sim.failedMembers = 0;
    this.sim.failedWalls = 0;
    this.sim.lastAgX = 0;
    this.sim.lastAgY = 0;
    this.sim.lastRoofDisp = 0;
    this.sim.maxRoofDisp = 0;
    this.sim.lastBaseShear = 0;
    this.sim.maxBaseShear = 0;
    this.sim.lastStepDrift = 0;
    this.sim.tintLevel = 0;
    this.sim.maxAg = 0;
    this.sim.ariasIntensity = 0;
    this.sim.liquefactionIndex = 0;
    this.sim.liquefied = false;
    this.sim.soilBlueLevel = 0;
    this.sim.responseState = "Elastic";
    this.sim.lastInstantDemand = 0;
    this.sim.lastRoofSignalCm = 0;
    this.sim.lastTraceSampleTime = -1;
    this.sim.responseTrace = [];
    this.sim.groundTrace = [];
    this.sim.architectVerdict = "Standby";
    this.sim.defectSummary = this.params?.defectModel?.summary || "Standard construction";
    // Faz 1: Plastik geçiş ve pushover sıfırlama
    this.sim.plasticTransitionShown = false;
    this.sim.plasticTransitionTime = null;
    this.sim.plasticFlashTimer = 0;
    this.sim.lastPushoverUpdate = 0;
    this.currentWaveLabel = "-";
    this.updateTimers.hud = 0;
    this.updateTimers.chart = 0;
    this.updateTimers.quake = 0;
    this.updateTimers.grid = 0;

    // Hasar dashboard'unu temizle ve gizle
    const ddList = document.getElementById("ddList");
    const ddCount = document.getElementById("ddCount");
    const ddPanel = document.getElementById("damageDashboard");
    if (ddList) ddList.innerHTML = "";
    if (ddCount) ddCount.textContent = "0";
    if (ddPanel) ddPanel.classList.add("hidden");
  }

  runQuickArchitectTest() {
    this.hideFinalReport();
    this.ui.autoQuake.checked = true;
    this.syncAutoUIState();

    this.ui.floors.value = "8";
    this.ui.basements.value = "1";
    this.ui.spansX.value = "4.0, 4.5, 4.0";
    this.ui.spansY.value = "4.0, 4.0";

    this.ui.colB.value = "0.40";
    this.ui.colH.value = "0.40";
    this.ui.rho.value = "1.6";
    this.ui.deadLoad.value = DEFAULT_DEAD_LOAD_KN_M2.toFixed(1);
    this.ui.liveLoad.value = DEFAULT_LIVE_LOAD_KN_M2.toFixed(1);
    this.ui.wallCount.value = "4";
    this.ui.wallOrientation.value = "auto";
    this.ui.autoBasementWalls.checked = true;

    this.ui.useCore.checked = true;
    this.ui.coreSizeX.value = "4.0";
    this.ui.coreSizeY.value = "3.2";

    this.ui.slabType.value = "normal";
    this.ui.useBalcony.checked = true;
    this.ui.balconyDepth.value = "1.4";
    this.ui.balconySide.value = "frontBack";

    this.ui.soilPreset.value = "medium";
    this.syncSoilPreset(false);
    this.ui.foundationType.value = "raft";
    this.ui.isolatorType.value = "none";
    this.ui.isolatorPeriod.value = "2.20";
    this.ui.isolatorDamping.value = "0.18";

    this.ui.magnitude.value = "6.7";
    this.ui.proximity.value = "medium";
    this.ui.quakeRecord.value = "synthetic";
    this.ui.quakeDir.value = "15";
    this.setQuakeDirectionFromInput(false);
    this.syncQuakeRecordPreset(false, false);

    this.ui.defectPreset.value = "none";
    this.applyDefectPreset(false);
    if (this.ui.rebarDeficit) {
      this.ui.rebarDeficit.value = "none";
    }

    this.manualWallColumns.clear();
    this.columnOverrides.clear();
    this.columnWallOrientation.clear();
    this.disabledBeams.clear();
    this.selectedColumnKey = null;
    this.syncSelectedColumnEditor();
    this.setPlanEditMode("wall", false);
    this.applyAutoQuakeFromInputs(false);
    this.buildModel();
    this.startEarthquake();

    this.setStatus("Quick assessment started (medium soil, Mw 6.7, mid-range distance).");
  }

  startEarthquake() {
    this.hideFinalReport();

    if (this.sim.running && this.sim.paused) {
      this.sim.paused = false;
      this.ui.pauseBtn.textContent = "Pause";
      this.setStatus("Simulation resumed.");
      this.updateOverlayStartButton();
      return;
    }

    if (this.sim.running) {
      return;
    }

    // Her test baslatmada modeli guncelle — deprem kaydi/parametreleri
    // degistirilmis olabilir (Quick Bar, panel degisiklikleri vs.)
    this.buildModel();

    if (this.ui.autoQuake.checked) {
      this.applyAutoQuakeFromInputs(false);
    }

    this.prepareRunState();
    this.sim.running = true;
    this.ui.pauseBtn.textContent = "Pause";
    this.updateOverlayStartButton();

    if (this.sim.foundationUtilization > 1.0) {
      this.setStatus("Earthquake started. Risk is high: allowable bearing stress already exceeded.");
    } else {
      this.setStatus("Earthquake started. Monitoring response...");
    }
  }

  groundAcceleration(t) {
    const isoFactor = clamp(this.sim.isolationPgaFactor || 1, 0.45, 1);
    const pga = this.params.pga * isoFactor * G;
    const w = (2 * Math.PI) / this.params.quakeT;
    const rec = this.getEarthquakeRecord(this.params.quakeRecord || "synthetic");
    const wave = sampleRecordWave(rec.style, t, w, this.params.duration, isoFactor);
    return {
      ax: clamp(pga * wave.x, -2.8 * G, 2.8 * G),
      ay: clamp(pga * wave.y, -2.8 * G, 2.8 * G),
    };
  }

  computeMaxOmega() {
    if (!this.sim.storyKX || !this.sim.storyKY || !this.sim.mass) {
      return 12;
    }

    let maxW = 6;
    for (let i = 0; i < this.sim.mass.length; i += 1) {
      const mi = Math.max(this.sim.mass[i], 1);
      const kx = this.sim.storyKX[i] + (i < this.sim.mass.length - 1 ? this.sim.storyKX[i + 1] : 0);
      const ky = this.sim.storyKY[i] + (i < this.sim.mass.length - 1 ? this.sim.storyKY[i + 1] : 0);
      const wx = Math.sqrt(Math.max(kx, 1) / mi);
      const wy = Math.sqrt(Math.max(ky, 1) / mi);
      maxW = Math.max(maxW, wx, wy);
    }
    return clamp(maxW, 6, 180);
  }

  simulateStep(dt) {
    if (!this.sim.running || this.sim.paused) {
      return;
    }

    const stopAt =
      this.sim.globalCollapse && this.sim.collapseStartTime !== null
        ? Math.max(this.sim.duration, this.sim.collapseStartTime + 4.5)
        : this.sim.duration;

    if (this.sim.time >= stopAt) {
      this.sim.running = false;
      this.sim.paused = false;
      this.ui.pauseBtn.textContent = "Pause";
      this.sim.architectVerdict = this.getArchitectVerdict();
      const sf = this.getSafetyFactor().toFixed(2);
      this.setStatus(this.sim.globalCollapse ? `Test finished: structure collapsed. Safety factor=${sf}` : `Test finished: structure survived. Safety factor=${sf}`);
      this.showFinalReport();
      this.updateOverlayStartButton();
      return;
    }

    const ag = this.groundAcceleration(this.sim.time);
    this.sim.lastAgX = ag.ax;
    this.sim.lastAgY = ag.ay;

    integrateDirection(this.sim.uX, this.sim.vX, this.sim.aX, this.sim.mass, this.sim.cX, this.sim.storyKX, ag.ax, dt, this.params.storyHeight * 1.6);
    integrateDirection(this.sim.uY, this.sim.vY, this.sim.aY, this.sim.mass, this.sim.cY, this.sim.storyKY, ag.ay, dt, this.params.storyHeight * 1.6);

    this.evaluateDamage(dt);
    this.updateCollapseProgression();
    this.updateFallingMembers(dt);

    // --- Faz 1: Dinamik pushover eğrisi güncelleme (her 0.5 saniyede) ---
    if (this.sim.time - this.sim.lastPushoverUpdate >= 0.5) {
      this.sim.lastPushoverUpdate = this.sim.time;
      this.updatePushoverCurve();
    }

    this.sim.time += dt;
  }

  evaluateDamage(dt) {
    const p = this.params;
    const n = p.totalStories;

    let maxStepDrift = 0;
    let baseVx = 0;
    let baseVy = 0;
    let maxInstRatio = 0;

    // Bearing utilization nudges member demand. The old code clamped twice
    // ([0.92,1.60] then [0.95,1.15] at each use site); the inner range is a
    // subset, so a single clamp gives identical numbers.
    const foundationStress = clamp(this.sim.foundationUtilization, 0.95, 1.15);

    for (let s = 0; s < n; s += 1) {
      const uxTop = this.sim.uX[s];
      const uxBot = s > 0 ? this.sim.uX[s - 1] : 0;
      const uyTop = this.sim.uY[s];
      const uyBot = s > 0 ? this.sim.uY[s - 1] : 0;

      const dx = uxTop - uxBot;
      const dy = uyTop - uyBot;
      const drift = Math.hypot(dx, dy) / p.storyHeight;
      maxStepDrift = Math.max(maxStepDrift, drift);
      // Faz 6: Kat bazında maks drift izleme
      if (this.sim.storyMaxDrift[s] !== undefined) {
        this.sim.storyMaxDrift[s] = Math.max(this.sim.storyMaxDrift[s], drift);
      }

      const Vx = this.sim.storyKX[s] * dx;
      const Vy = this.sim.storyKY[s] * dy;

      if (s === 0) {
        baseVx = Vx;
        baseVy = Vy;
      }

      const columns = this.storyColumns[s];
      const beams = this.storyBeams[s];
      const walls = this.storyWalls[s];

      for (const col of columns) {
        if (col.failed) {
          continue;
        }

        const ratio = columnDemandRatio(col, dx, dy, p.storyHeight, this.sim.axialPerColumn[s], p.rho, foundationStress);
        accumulateLegacyDamage(col, ratio, dt, 0.18);
        this.sim.maxDemandRatio = Math.max(this.sim.maxDemandRatio, ratio);
        maxInstRatio = Math.max(maxInstRatio, ratio);

        // Hasar popup etiketleri
        if (col.damage > 0.8 && !col.labelShown_crack) {
          col.labelShown_crack = true;
          this.spawnDamageLabel(`Column crack (drift ${(this.sim.maxDrift * 100).toFixed(2)}%)`, this.T().markWarn, col.mesh.position);
          this.logSimEvent("crack", `First column crack (drift ${(this.sim.maxDrift * 100).toFixed(2)}%)`, "warning");
        }
        if (col.damage > 2.0 && !col.labelShown_severe) {
          col.labelShown_severe = true;
          this.spawnDamageLabel(`Severe damage (IR=${col.instRatio.toFixed(2)})`, this.T().markWarn, col.mesh.position);
          this.logSimEvent("severe", `Column severe damage (IR=${col.instRatio.toFixed(2)})`, "danger");
        }

        if (col.damage >= 3.0) {
          if (!col.labelShown_collapse) {
            col.labelShown_collapse = true;
            this.spawnDamageLabel(`Column collapsed (IR=${col.instRatio.toFixed(2)})`, this.T().markDanger, col.mesh.position);
            this.logSimEvent("collapse", `Column collapse (IR=${col.instRatio.toFixed(2)})`, "critical");
          }
          this.failMember(col);
        }
      }

      // Faz 6: Kat bazında hasar durumu — kolon IR ve damage bazlı
      if (this.sim.storyDamageState && columns.length > 0) {
        let maxColDamage = 0;
        let maxColIR = 0;
        let failedCount = 0;
        for (const col of columns) {
          maxColDamage = Math.max(maxColDamage, col.damage || 0);
          maxColIR = Math.max(maxColIR, col.instRatio || 0);
          if (col.failed) failedCount++;
        }
        const failRatio = failedCount / columns.length;
        let state = "Elastic";
        if (failRatio > 0.5 || maxColDamage >= 3.0) state = "Collapse";
        else if (maxColDamage > 2.0 || maxColIR > 1.8) state = "Severe Damage";
        else if (maxColDamage > 0.8 || maxColIR > 1.2) state = "Significant Damage";
        else if (maxColDamage > 0.3 || maxColIR > 0.7) state = "Limited Damage";
        const _rank = { "Elastic": 0, "Limited Damage": 1, "Significant Damage": 2, "Severe Damage": 3, "Collapse": 4 };
        if ((_rank[state] || 0) > (_rank[this.sim.storyDamageState[s]] || 0)) {
          this.sim.storyDamageState[s] = state;
        }

        // Kattaki kolonların %40+'ı çökmüşse o katın döşemelerini de düşür
        if (failRatio >= 0.4) {
          const slabLevel = s + 1; // story 0-based → level 1-based
          for (const slab of this.slabBodies) {
            if (slab.level === slabLevel && !slab.falling) {
              slab.falling = true;
              slab.mesh.userData.falling = true;
              slab.collapseDelay = 0;
              slab.velocity.set(
                (this.randomDebris() - 0.5) * 0.3,
                -0.8 - this.randomDebris() * 1.0,
                (this.randomDebris() - 0.5) * 0.3
              );
              slab.angularVelocity.set(
                (this.randomDebris() - 0.5) * 0.8,
                (this.randomDebris() - 0.5) * 0.4,
                (this.randomDebris() - 0.5) * 0.8
              );
            }
          }
        }
      }

      const spanEq =
        0.5 *
        ((p.spansX.reduce((a, b) => a + b, 0) / p.spansX.length + p.spansY.reduce((a, b) => a + b, 0) / p.spansY.length));

      for (const beam of beams) {
        if (beam.failed) {
          continue;
        }

        const ratio = beamDemandRatio(beam, dx, dy, this.sim.colKX[s], this.sim.colKY[s], beams.length, spanEq, p.rho, foundationStress);
        accumulateLegacyDamage(beam, ratio, dt, 0.15);
        this.sim.maxDemandRatio = Math.max(this.sim.maxDemandRatio, ratio);
        maxInstRatio = Math.max(maxInstRatio, ratio);

        // Faz 3: Kiriş hasar popup etiketi
        if (beam.damage > 0.8 && !beam.labelShown_crack) {
          beam.labelShown_crack = true;
          this.spawnDamageLabel("Beam damage", this.T().markWarn, beam.mesh.position);
          this.logSimEvent("beam_crack", `Beam crack (damage: ${beam.damage.toFixed(2)})`, "warning");
        }

        if (beam.damage >= 3.0) {
          this.logSimEvent("beam_collapse", `Beam collapse`, "critical");
          this.failMember(beam);
        }
      }

      for (const wall of walls) {
        if (wall.failed) {
          continue;
        }

        const ratio = wallDemandRatio(wall, dx, dy, drift, p.storyHeight);
        accumulateLegacyDamage(wall, ratio, dt, 0.14);
        this.sim.maxDemandRatio = Math.max(this.sim.maxDemandRatio, ratio);
        maxInstRatio = Math.max(maxInstRatio, ratio);

        // Faz 3: Duvar hasar popup etiketleri
        if (wall.damage > 0.8 && !wall.labelShown_crack) {
          wall.labelShown_crack = true;
          this.spawnDamageLabel("Wall cracking", this.T().markWarn, wall.mesh.position);
          this.logSimEvent("wall_crack", `Wall crack (damage: ${wall.damage.toFixed(2)})`, "warning");
        }

        if (wall.damage >= 2.8 || drift > wall.capacity.driftUltimate * 1.9) {
          if (!wall.labelShown_collapse) {
            wall.labelShown_collapse = true;
            this.spawnDamageLabel("Shear-wall failure", this.T().markDanger, wall.mesh.position);
            this.logSimEvent("wall_collapse", `Shear-wall failure`, "critical");
          }
          this.failWall(wall);
        }
      }

      // --- Faz 1: Kademeli rijitlik azalması (damage-based integrity) ---
      // Binary yerine sürekli hasar tabanlı integrity hesabı
      const colInt = memberIntegrity(columns, 3.0);
      const wallInt = memberIntegrity(walls, 2.8);

      // --- Faz 1: Yük yeniden dağılımı — göçen kolon payının %65'i perdelere ---
      const failedColCount = columns.filter((c) => c.failed).length;
      const totalColCount = columns.length;
      const liveWallCount = walls.filter((w) => !w.failed).length;
      let wallRedistFactor = 1.0;
      if (failedColCount > 0 && liveWallCount > 0 && totalColCount > 0) {
        const failedFraction = failedColCount / totalColCount;
        const wallK = this.sim.wallKX[s] + this.sim.wallKY[s];
        const colK = this.sim.colKX[s] + this.sim.colKY[s];
        const wallShare = wallK / Math.max(wallK + colK, 1);
        const colShare = 1 - wallShare;
        wallRedistFactor = 1 + 0.65 * failedFraction * colShare / Math.max(wallShare, 0.05);
        wallRedistFactor = clamp(wallRedistFactor, 1.0, 2.8);
      }

      // Yumuşak üs: 1.7 → 1.3 (daha gerçekçi geçiş)
      this.sim.colKX[s] = Math.max(this.sim.baseColKX[s] * (0.10 + 0.90 * colInt ** 1.3), this.sim.baseColKX[s] * 0.04);
      this.sim.colKY[s] = Math.max(this.sim.baseColKY[s] * (0.10 + 0.90 * colInt ** 1.3), this.sim.baseColKY[s] * 0.04);
      this.sim.wallKX[s] = Math.max(this.sim.baseWallKX[s] * (0.12 + 0.88 * wallInt ** 1.3) * wallRedistFactor, this.sim.baseWallKX[s] * 0.03);
      this.sim.wallKY[s] = Math.max(this.sim.baseWallKY[s] * (0.12 + 0.88 * wallInt ** 1.3) * wallRedistFactor, this.sim.baseWallKY[s] * 0.03);

      this.sim.storyKX[s] = this.sim.colKX[s] + this.sim.wallKX[s];
      this.sim.storyKY[s] = this.sim.colKY[s] + this.sim.wallKY[s];

      // Kat bazlı integrity kaydet — döşeme sehimi için
      if (!this.sim.storyColInt) this.sim.storyColInt = [];
      this.sim.storyColInt[s] = colInt;

      if (colInt < 0.25 && wallInt < 0.30 && maxStepDrift > 0.015 && !this.sim.globalCollapse) {
        this.triggerGlobalCollapse(`Story ${s + 1} structural system exceeded its capacity.`);
      }
      // Kattaki kolonların %60'ından fazlası çökmüşse → global göçme
      if (!this.sim.globalCollapse && columns.length > 0) {
        let _fc = 0;
        for (const c of columns) if (c.failed) _fc++;
        if (_fc / columns.length >= 0.6) {
          this.triggerGlobalCollapse(`Story ${s + 1}: ${Math.round(_fc / columns.length * 100)}% of columns collapsed — loss of the structural system.`);
        }
      }
    }

    this.sim.maxDrift = Math.max(this.sim.maxDrift, maxStepDrift);
    this.sim.lastStepDrift = maxStepDrift;
    this.sim.lastBaseShear = Math.hypot(baseVx, baseVy);
    const roofUx = this.sim.uX[n - 1] || 0;
    const roofUy = this.sim.uY[n - 1] || 0;
    const agMag = Math.hypot(this.sim.lastAgX, this.sim.lastAgY);
    const agNorm = agMag / G;
    this.sim.lastRoofDisp = Math.hypot(roofUx, roofUy);
    this.sim.lastRoofSignalCm =
      agMag > 1e-8 ? ((roofUx * this.sim.lastAgX + roofUy * this.sim.lastAgY) / agMag) * 100 : roofUx * 100;
    this.sim.lastInstantDemand = maxInstRatio;
    this.sim.maxAg = Math.max(this.sim.maxAg, agNorm);
    this.sim.maxRoofDisp = Math.max(this.sim.maxRoofDisp, this.sim.lastRoofDisp);
    this.sim.maxBaseShear = Math.max(this.sim.maxBaseShear, this.sim.lastBaseShear);

    /* ── Liquefaction screening ──────────────────────────────────────────────
       Arias intensity (Arias 1970) of the input motion, integrated over the run:
           Ia = (pi / 2g) * INTEGRAL a(t)^2 dt        [m/s]
       Kayen & Mitchell (1997) relate Ia to liquefaction triggering in saturated
       loose sands, so the dose is a function of the ground motion alone. That
       is the correct causal direction: triggering is a free-field soil
       phenomenon. The previous formulation scaled the accumulation by the
       building's own interstory drift, member demand/capacity ratio and
       foundation bearing utilization, which let a flexible or overloaded
       structure liquefy the ground underneath it.

       LIMITATION -- this is a screening indicator, NOT a triggering analysis,
       and it must not be read as one. A defensible factor of safety
       (FS = CRR/CSR, Seed & Idriss / Boulanger & Idriss) needs site data
       AfterShock never collects: groundwater depth, SPT-N or CPT resistance,
       fines content, unit weights, and the depth of the critical layer. Only
       the site class is available here, so the entire soil resistance is
       collapsed into LIQUEFACTION_ARIAS_THRESHOLD scaled by Vs30. A
       geotechnical engineer must replace that threshold with borehole-derived
       CRR before any of this informs a decision.

       Soils not flagged `liquefactionProne` are never liquefied: rock, dense,
       dry and cohesive deposits cannot liquefy at any level of shaking, and
       the old code happily reported liquefaction on ZB rock. */
    this.sim.ariasIntensity += ((Math.PI / (2 * G)) * (this.sim.lastAgX ** 2 + this.sim.lastAgY ** 2)) * dt;

    if (p.soil.liquefactionProne) {
      // Looser deposits (lower Vs30) reach triggering at a smaller Arias dose.
      const resistance = LIQUEFACTION_ARIAS_THRESHOLD * clamp(p.soil.vs30 / 180, 0.45, 2.0);
      this.sim.liquefactionIndex = clamp(this.sim.ariasIntensity / resistance, 0, 1.6);
    } else {
      this.sim.liquefactionIndex = 0;
    }

    const wasLiquefied = this.sim.liquefied;
    this.sim.liquefied = this.sim.liquefactionIndex >= 1.0;
    if (this.sim.liquefied && !wasLiquefied) {
      this.logSimEvent("liquefaction", "Liquefaction has begun", "danger");
    }
    this.sim.maxOmega = this.computeMaxOmega();

    this.updateResponseState();

    // --- Global göçme tetikleyicileri: yalnızca fiziksel metrikler ---
    // 1. Aşırı kat ötelemesi (drift > %5) — yapısal stabilite kaybı
    if (this.sim.maxDrift > 0.05 && !this.sim.globalCollapse) {
      this.triggerGlobalCollapse("Excessive interstory drift (> 5%).");
    }

    // 2. Zemin taşıma kapasitesi aşımı + anlamlı öteleme
    if (this.sim.foundationUtilization > 1.45 && this.sim.maxDrift > 0.03 && !this.sim.globalCollapse) {
      this.triggerGlobalCollapse("Foundation stability loss: allowable bearing stress exceeded.");
    }

    // 3. Sıvılaşma + öteleme — temel rijitliği kaybı
    if (this.sim.liquefactionIndex > 1.12 && this.sim.maxDrift > 0.02 && !this.sim.globalCollapse) {
      this.triggerGlobalCollapse("Foundation stiffness dropped rapidly due to liquefaction.");
    }

    // 4. Yumuşak kat mekanizması — bir kattaki drift diğer katların 2.5+ katına ulaştığında
    if (!this.sim.globalCollapse && this.sim.storyMaxDrift.length > 1) {
      const drifts = this.sim.storyMaxDrift;
      const avgDrift = drifts.reduce((a, b) => a + b, 0) / drifts.length;
      for (let s = 0; s < drifts.length; s++) {
        if (drifts[s] > 0.025 && avgDrift > 0.001 && drifts[s] > avgDrift * 2.5) {
          const p = this.params;
          const label = s < (p?.basements || 0) ? `B${(p?.basements || 0) - s}` : `${s - (p?.basements || 0) + 1}F`;
          this.triggerGlobalCollapse(`Soft-story mechanism: ${label} drift exceeded 2.5x the other stories.`);
          break;
        }
      }
    }
  }


  updateResponseState() {
    const roofCm = this.sim.lastRoofDisp * 100;
    const shearKN = this.sim.lastBaseShear / 1000;
    const shouldSample =
      this.sim.lastTraceSampleTime < 0 || this.sim.time - this.sim.lastTraceSampleTime >= this.sim.traceSampleDt;

    if (shouldSample) {
      this.sim.lastTraceSampleTime = this.sim.time;
      this.sim.responseTrace.push({
        x: roofCm,
        y: shearKN,
        t: this.sim.time,
        signal: this.sim.lastRoofSignalCm,
        ratio: this.sim.lastInstantDemand,
      });
      const agDir =
        (this.sim.lastAgX * (this.fixedQuakeDir?.x ?? 1) + this.sim.lastAgY * (this.fixedQuakeDir?.z ?? 0)) /
        G;
      this.sim.groundTrace.push({
        t: this.sim.time,
        ag: agDir,
        wave: this.currentWaveLabel,
      });
    } else if (this.sim.responseTrace.length > 0) {
      const last = this.sim.responseTrace[this.sim.responseTrace.length - 1];
      last.x = roofCm;
      last.y = shearKN;
      last.t = this.sim.time;
      last.signal = this.sim.lastRoofSignalCm;
      last.ratio = this.sim.lastInstantDemand;
      if (this.sim.groundTrace.length > 0) {
        const gLast = this.sim.groundTrace[this.sim.groundTrace.length - 1];
        gLast.t = this.sim.time;
        gLast.ag =
          (this.sim.lastAgX * (this.fixedQuakeDir?.x ?? 1) + this.sim.lastAgY * (this.fixedQuakeDir?.z ?? 0)) /
          G;
        gLast.wave = this.currentWaveLabel;
      }
    }

    if (this.sim.responseTrace.length > 12000) {
      this.sim.responseTrace.splice(0, this.sim.responseTrace.length - 12000);
    }
    if (this.sim.groundTrace.length > 12000) {
      this.sim.groundTrace.splice(0, this.sim.groundTrace.length - 12000);
    }

    if (this.sim.globalCollapse || this.sim.lastRoofDisp >= this.sim.curve.ultimateDisp || this.sim.maxDrift > 0.05) {
      this.sim.responseState = "Collapse";
      return;
    }

    if (this.sim.lastRoofDisp >= this.sim.curve.yieldDisp || this.sim.maxDrift > 0.015 || this.sim.maxDemandRatio >= 0.90) {
      // --- Faz 1: Plastik geçiş tespiti ve görselliği ---
      const wasPrevState = this.sim.responseState;
      this.sim.responseState = "Plastic";
      if (wasPrevState === "Elastic" && !this.sim.plasticTransitionShown) {
        this.sim.plasticTransitionShown = true;
        this.sim.plasticTransitionTime = this.sim.time;
        // Plastik geçiş emissive flash tetikle
        this.triggerPlasticFlash();
        // Faz 3: Plastik geçiş popup etiketi — binanın ortasında
        const bldgCenter = new THREE.Vector3(0, (this.params?.floors || 5) * (this.params?.storyHeight || 3) * 0.5, 0);
        this.spawnDamageLabel("Plastic deformation", this.T().markWarn, bldgCenter);
      }
      return;
    }

    this.sim.responseState = "Elastic";
  }

  // --- Faz 1: Plastik geçiş emissive flash efekti ---
  triggerPlasticFlash() {
    // Tüm kolon ve kirişlerde kısa süreli emissive flash
    this.sim.plasticFlashTimer = 0.6; // 0.6 saniye sürecek
    for (const m of [...this.columns, ...this.beams]) {
      if (!m.failed) {
        m.mesh.material.emissive.setRGB(0.35, 0.20, 0.02);
      }
    }
    for (const w of this.walls) {
      if (!w.failed) {
        w.mesh.material.emissive.setRGB(0.25, 0.15, 0.02);
      }
    }
  }

  // --- Faz 1: Dinamik pushover eğrisi güncelleme ---
  // Simülasyon sırasında mevcut storyKX/KY ile eğriyi yeniden hesaplar
  updatePushoverCurve() {
    const p = this.params;
    if (!p || !this.sim.curve) return;

    const totalHeight = p.floors * p.storyHeight;
    const totalWeight = this.sim.mass.reduce((a, b) => a + b, 0) * G;
    const epsilonY = p.fy / 200000;
    const avgSpan =
      (p.spansX.reduce((a, b) => a + b, 0) + p.spansY.reduce((a, b) => a + b, 0)) /
      Math.max(p.spansX.length + p.spansY.length, 1);
    const thetaY_frame = (0.5 * epsilonY * avgSpan) / Math.max(p.beamH, 0.1);
    const H_eff = 0.64 * totalHeight;

    // Güncel rijitliklerden perde/kolon payını hesapla
    const wallKTotal = this.sim.wallKX.reduce((a, b) => a + b, 0) + this.sim.wallKY.reduce((a, b) => a + b, 0);
    const colKTotal = this.sim.colKX.reduce((a, b) => a + b, 0) + this.sim.colKY.reduce((a, b) => a + b, 0);
    const wallShare = wallKTotal / Math.max(wallKTotal + colKTotal, 1);
    const maxWallLen = Math.max(...((this.storyWalls[0] || []).map((w) => w.length)), p.colH);
    const thetaY_wall = (0.33 * epsilonY * totalHeight) / maxWallLen;
    const utilization = clamp(this.sim.foundationUtilization, 0.92, 1.60);

    const yieldDisp_base = (1 - wallShare) * thetaY_frame * H_eff + wallShare * thetaY_wall * H_eff;
    const yieldDisp = yieldDisp_base * clamp(1 + Math.max(0, utilization - 1) * 0.23, 1, 1.35);

    // Güncel toplam rijitlikten yieldShear hesapla
    const currentKTotal = colKTotal + wallKTotal;
    const baseKTotal = this.sim.baseColKX.reduce((a, b) => a + b, 0) + this.sim.baseColKY.reduce((a, b) => a + b, 0)
      + this.sim.baseWallKX.reduce((a, b) => a + b, 0) + this.sim.baseWallKY.reduce((a, b) => a + b, 0);
    const stiffnessRatio = clamp(currentKTotal / Math.max(baseKTotal, 1), 0.1, 1.0);

    const foundationK = clamp(this.sim.foundationStiffnessFactor, 0.55, 1.0);
    const yieldShear = 0.10 * totalWeight * foundationK * stiffnessRatio;
    const postK = (yieldShear / Math.max(yieldDisp, 1e-4)) * 0.07;

    const nRatio_avg = clamp(
      totalWeight / Math.max((this.storyColumns[0] || []).length * p.colB * p.colH * 0.85 * p.fck * 1e6, 1),
      0, 0.8,
    );
    const workmanshipDuctility = clamp(p.defectModel?.ductility || 1, 0.35, 1.0);
    const ductility = clamp((2.0 + 3.0 * (1 - nRatio_avg)) * workmanshipDuctility, 1.2, 6.0);
    const ultimateDisp = yieldDisp * ductility * clamp(1 + Math.max(0, utilization - 1) * 0.40, 1, 1.4);
    const ultimateShear = yieldShear + postK * (ultimateDisp - yieldDisp);

    this.sim.curve = { yieldDisp, yieldShear, ultimateDisp, ultimateShear };
  }

  failMember(member) {
    if (member.failed) {
      return;
    }

    member.failed = true;
    member.falling = true;
    this.sim.failedMembers += 1;

    member.mesh.material.color.set("#802323");
    member.mesh.material.emissive.set("#330000");

    member.velocity.set((this.randomDebris() - 0.5) * 0.9, -1.0 - this.randomDebris() * 1.4, (this.randomDebris() - 0.5) * 0.9);
    member.angularVelocity.set((this.randomDebris() - 0.5) * 1.7, (this.randomDebris() - 0.5) * 1.2, (this.randomDebris() - 0.5) * 1.7);
    member.rebar.lines.visible = false;
  }

  failWall(wall) {
    if (wall.failed) {
      return;
    }

    wall.failed = true;
    wall.falling = true;
    this.sim.failedWalls += 1;

    wall.mesh.material.color.set("#8c2a2a");
    wall.mesh.material.emissive.set("#2a0000");
    wall.mesh.material.opacity = this.ui.layerRebar.checked ? 0.20 : 0.35;
    wall.velocity.set((this.randomDebris() - 0.5) * 0.8, -0.9 - this.randomDebris() * 1.3, (this.randomDebris() - 0.5) * 0.8);
    wall.angularVelocity.set((this.randomDebris() - 0.5) * 1.4, (this.randomDebris() - 0.5) * 1.1, (this.randomDebris() - 0.5) * 1.4);
  }

  triggerGlobalCollapse(reason) {
    if (this.sim.globalCollapse) {
      return;
    }

    this.sim.globalCollapse = true;
    this.sim.collapseStartTime = this.sim.time;
    this.logSimEvent("globalCollapse", `Structure collapsed: ${reason}`, "critical");
    const releaseDelay = 0.14;

    for (const m of [...this.columns, ...this.beams]) {
      if (!m.failed) {
        m.collapseDelay = releaseDelay;
      }
    }
    for (const wall of this.walls) {
      if (!wall.failed) {
        wall.collapseDelay = releaseDelay;
      }
    }
    for (const slab of this.slabBodies) {
      slab.collapseDelay = releaseDelay + this.randomDebris() * 0.18;
    }
    for (const body of this.looseBodies) {
      body.collapseDelay = releaseDelay + this.randomDebris() * 0.24;
    }

    this.emitDustBurst(0.45);
    this.windowGroup.visible = false;

    this.setStatus(`${reason} All structural members entered simultaneous collapse.`);
  }

  updateCollapseProgression() {
    if (!this.sim.globalCollapse || this.sim.collapseStartTime === null) {
      return;
    }

    const elapsed = this.sim.time - this.sim.collapseStartTime;

    for (const m of [...this.columns, ...this.beams]) {
      if (!m.failed && elapsed >= m.collapseDelay) {
        this.failMember(m);
      }
    }

    for (const wall of this.walls) {
      if (!wall.failed && elapsed >= (wall.collapseDelay ?? 0.06)) {
        this.failWall(wall);
      }
    }

    for (const slab of this.slabBodies) {
      if (!slab.falling && elapsed >= (slab.collapseDelay ?? 0.08)) {
        slab.falling = true;
        slab.mesh.userData.falling = true;
        slab.velocity.set((this.randomDebris() - 0.5) * 0.9, -1.0 - this.randomDebris() * 1.2, (this.randomDebris() - 0.5) * 0.9);
        slab.angularVelocity.set((this.randomDebris() - 0.5) * 1.4, (this.randomDebris() - 0.5) * 1.0, (this.randomDebris() - 0.5) * 1.4);
      }
    }

    for (const body of this.looseBodies) {
      if (!body.falling && elapsed >= (body.collapseDelay ?? 0.16)) {
        body.falling = true;
        body.mesh.userData.falling = true;
        body.velocity.set((this.randomDebris() - 0.5) * 0.7, -0.8 - this.randomDebris() * 1.2, (this.randomDebris() - 0.5) * 0.7);
        body.angularVelocity.set((this.randomDebris() - 0.5) * 1.2, (this.randomDebris() - 0.5) * 0.9, (this.randomDebris() - 0.5) * 1.2);
      }
    }

    for (let s = 0; s < this.sim.storyKX.length; s += 1) {
      this.sim.storyKX[s] *= 0.96;
      this.sim.storyKY[s] *= 0.96;
    }
  }

  updateFallingMembers(dt) {
    for (const m of [...this.columns, ...this.beams]) {
      if (!m.falling) {
        continue;
      }

      m.velocity.y -= 9.81 * 0.95 * dt;
      m.mesh.position.addScaledVector(m.velocity, dt);

      m.mesh.rotation.x += m.angularVelocity.x * dt;
      m.mesh.rotation.y += m.angularVelocity.y * dt;
      m.mesh.rotation.z += m.angularVelocity.z * dt;

      if (m.mesh.position.y < this.levelToY(0) - 14) {
        m.mesh.visible = false;
        m.falling = false;
      }
    }

    for (const wall of this.walls) {
      if (!wall.falling) {
        continue;
      }

      wall.velocity.y -= 9.81 * 0.95 * dt;
      wall.mesh.position.addScaledVector(wall.velocity, dt);
      wall.mesh.rotation.x += wall.angularVelocity.x * dt;
      wall.mesh.rotation.y += wall.angularVelocity.y * dt;
      wall.mesh.rotation.z += wall.angularVelocity.z * dt;

      if (wall.mesh.position.y < this.levelToY(0) - 14) {
        wall.mesh.visible = false;
        wall.falling = false;
      }
    }

    for (const slab of this.slabBodies) {
      if (!slab.falling) {
        continue;
      }

      slab.velocity.y -= 9.81 * 0.95 * dt;
      slab.mesh.position.addScaledVector(slab.velocity, dt);
      slab.mesh.rotation.x += slab.angularVelocity.x * dt;
      slab.mesh.rotation.y += slab.angularVelocity.y * dt;
      slab.mesh.rotation.z += slab.angularVelocity.z * dt;

      if (!slab.mesh.userData.dustHit && slab.mesh.position.y <= this.levelToY(0) + 0.28) {
        slab.mesh.userData.dustHit = true;
        this.emitDustBurst(0.18, slab.mesh.position);
      }

      if (slab.mesh.position.y < this.levelToY(0) - 12) {
        slab.mesh.visible = false;
        slab.falling = false;
      }
    }

    for (const body of this.looseBodies) {
      if (!body.falling) {
        continue;
      }

      body.velocity.y -= 9.81 * 0.95 * dt;
      body.mesh.position.addScaledVector(body.velocity, dt);
      body.mesh.rotation.x += body.angularVelocity.x * dt;
      body.mesh.rotation.y += body.angularVelocity.y * dt;
      body.mesh.rotation.z += body.angularVelocity.z * dt;

      if (!body.mesh.userData.dustHit && body.mesh.position.y <= this.levelToY(0) + 0.28) {
        body.mesh.userData.dustHit = true;
        this.emitDustBurst(0.12, body.mesh.position);
      }

      if (body.mesh.position.y < this.levelToY(0) - 12) {
        body.mesh.visible = false;
        body.falling = false;
      }
    }

    this.updateDust(dt);
  }

  getFloorTwist(level) {
    if (level <= 0 || !this.params) {
      return 0;
    }

    const mode = level / Math.max(this.params.totalStories, 1);
    const agMag = Math.hypot(this.sim.lastAgX, this.sim.lastAgY);
    const agFac = clamp(agMag / (G * 0.25), 0, 1.9);

    const dyn = 0.015 * mode * Math.sin(this.sim.time * 8 + level * 0.65) * agFac;
    const reducedDyn = 0.72 * dyn;
    return reducedDyn * this.sim.foundationRocking;
  }

  floorDisplacement(level) {
    if (level <= 0) {
      return { dx: 0, dz: 0 };
    }

    const baseDx = this.sim.uX[level - 1] * this.visualScale;
    const baseDz = this.sim.uY[level - 1] * this.visualScale;

    const mode = level / Math.max(this.params.totalStories, 1);
    const agMag = Math.hypot(this.sim.lastAgX, this.sim.lastAgY);
    const agFac = clamp(agMag / (G * 0.25), 0, 2.0);
    const wobble = 0.058 * mode * agFac * this.sim.foundationRocking;

    return {
      dx: baseDx + (this.sim.running ? wobble * Math.sin(this.sim.time * 13 + level * 0.7) : 0),
      dz: baseDz + (this.sim.running ? wobble * Math.cos(this.sim.time * 11 + level * 0.6) : 0),
    };
  }

  transformPointLevel(x, z, level) {
    const d = this.floorDisplacement(level);
    const tw = this.getFloorTwist(level);

    const c = Math.cos(tw);
    const s = Math.sin(tw);

    return {
      x: x * c - z * s + d.dx,
      z: x * s + z * c + d.dz,
      twist: tw,
    };
  }

  nodeWorld(node) {
    const p = this.transformPointLevel(node.x, node.z, node.level);
    return new THREE.Vector3(p.x, node.y, p.z);
  }

  placeFrameMesh(member, p1, p2) {
    const dir = new THREE.Vector3().subVectors(p2, p1);
    const len = dir.length();

    if (len < 1e-6) {
      return;
    }

    dir.normalize();

    member.mesh.position.copy(p1).add(p2).multiplyScalar(0.5);
    member.mesh.quaternion.setFromUnitVectors(this.yAxis, dir);
    if (member.type === "column" && Math.abs(member.theta || 0) > 1e-4) {
      const qTwist = new THREE.Quaternion().setFromAxisAngle(dir, (member.theta * Math.PI) / 180);
      member.mesh.quaternion.multiply(qTwist);
    }
    member.mesh.scale.set(member.b, len, member.h);
  }

  updateWallTransforms() {
    for (const wall of this.walls) {
      if (wall.falling) {
        continue;
      }

      const lb = wall.story - 1;
      const lt = wall.story;

      const yb = this.levelToY(lb);
      const yt = this.levelToY(lt);

      const pb = this.transformPointLevel(wall.centerX, wall.centerZ, lb);
      const pt = this.transformPointLevel(wall.centerX, wall.centerZ, lt);

      const b = new THREE.Vector3(pb.x, yb, pb.z);
      const t = new THREE.Vector3(pt.x, yt, pt.z);

      const center = b.clone().add(t).multiplyScalar(0.5);
      const yA = t.clone().sub(b).normalize();

      const avgTw = 0.5 * (pb.twist + pt.twist);
      const baseDir =
        wall.orientation === "x"
          ? new THREE.Vector3(Math.cos(avgTw), 0, Math.sin(avgTw))
          : new THREE.Vector3(-Math.sin(avgTw), 0, Math.cos(avgTw));

      const xA = baseDir.sub(yA.clone().multiplyScalar(baseDir.dot(yA))).normalize();
      const zA = new THREE.Vector3().crossVectors(xA, yA).normalize();

      const mat = new THREE.Matrix4();
      mat.makeBasis(xA, yA, zA);

      wall.mesh.quaternion.setFromRotationMatrix(mat);
      wall.mesh.position.copy(center);
      wall.mesh.scale.set(wall.length, this.params.storyHeight, wall.thickness);

      if (wall.failed) {
        wall.mesh.scale.y *= 0.85;
      }
    }
  }

  updateAttachments() {
    for (const item of this.floorAttachments) {
      if (item.mesh?.userData?.falling) {
        continue;
      }
      const p = this.transformPointLevel(item.basePos.x, item.basePos.z, item.level);
      item.mesh.position.set(p.x, item.basePos.y, p.z);
      item.mesh.rotation.x = item.baseRotX;
      item.mesh.rotation.y = item.baseRotY + p.twist;
      item.mesh.rotation.z = item.baseRotZ;
    }
  }

  updateSlabDeformation() {
    const storyColInt = this.sim.storyColInt;
    if (!storyColInt) return;
    const basements = this.params.basements;

    for (const slab of this.slabs) {
      if (slab.userData?.falling) continue;

      const level = slab.userData.slabLevel;
      if (!level || level <= basements) continue;

      const storyIdx = level - basements - 1;
      const colInt = storyColInt[storyIdx];
      if (colInt === undefined || colInt >= 0.98) {
        // Hasar yok veya çok az — sehim sıfırla
        if (slab.userData.slabSag > 0.001) {
          slab.userData.slabSag *= 0.92; // Yumuşak geri dönüş
          this._applySlabSag(slab);
        }
        continue;
      }

      // Hasar seviyesi: colInt 1.0 → 0 arasında, düşük = daha çok hasar
      // Sehim miktarı: colInt < 0.7 başlasın, max ~1.2m sarkma (görsel abartı)
      const damageRatio = clamp(1 - colInt, 0, 1);
      const targetSag = damageRatio > 0.15 ? (damageRatio - 0.15) * 1.42 : 0;
      // Yumuşak geçiş
      slab.userData.slabSag += (targetSag - slab.userData.slabSag) * 0.08;
      this._applySlabSag(slab);
    }
  }

  _applySlabSag(slab) {
    const geo = slab.geometry;
    const pos = geo.attributes.position;
    const sag = slab.userData.slabSag;
    const hx = slab.userData.slabHalfX || 1;
    const hy = slab.userData.slabHalfY || 1;

    for (let i = 0; i < pos.count; i++) {
      // PlaneGeometry -PI/2 rotasyonlu: yerel X = dünya X, yerel Y = dünya Z
      // Z ekseni dünya Y'ye karşılık geliyor (rotation.x = -PI/2)
      const lx = pos.getX(i);
      const ly = pos.getY(i);

      // Merkezden uzaklık oranı (0=merkez, 1=kenar)
      const nx = lx / hx; // -1 to 1
      const ny = ly / hy; // -1 to 1

      // Parabolik sehim profili: merkezde max, kenarlarda 0
      const edgeDist = Math.max(Math.abs(nx), Math.abs(ny));
      const sagProfile = (1 - edgeDist * edgeDist) * sag;

      // Yerel Z * (-1) = dünya Y, yani pozitif Z → dünyada aşağı
      pos.setZ(i, sagProfile);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  updateMemberTransforms() {
    for (const m of [...this.columns, ...this.beams]) {
      if (m.falling) {
        continue;
      }
      const p1 = this.nodeWorld(m.n1);
      const p2 = this.nodeWorld(m.n2);
      this.placeFrameMesh(m, p1, p2);
      this.updateMemberRebar(m, p1, p2);
    }

    this.updateWallTransforms();
    this.updateAttachments();
  }

  updateRootRocking(dt) {
    const pga = this.params ? Math.max(this.params.pga, 0.08) : 0.25;

    let tx = 0;
    let tz = 0;

    if (this.sim.running && !this.sim.paused) {
      const ax = clamp(this.sim.lastAgX / (G * pga), -2, 2);
      const ay = clamp(this.sim.lastAgY / (G * pga), -2, 2);
      const amp = 0.0135 * this.sim.foundationRocking;
      tx = ay * amp;
      tz = -ax * amp;

      // ── Liquefaction-driven differential settlement + tilt ──
      // SCOPE NOTE: the liquefaction response modelled here is purely
      // kinematic -- rigid-body tilt and settlement of the building root, plus
      // the global-collapse trigger in evaluateDamage(). It does NOT reduce
      // foundation or story stiffness: `foundationK` is computed once in
      // buildDynamicModel() and is never revisited during the run. A physical
      // model would drop the soil springs towards zero as effective stress
      // vanishes, lengthening the period and redistributing demand. Adding
      // that needs a soil-spring formulation (and the site data listed in the
      // evaluateDamage() liquefaction block), so it is deliberately left out
      // rather than approximated with an invented degradation curve.
      //
      // Bilimsel temel (Ishihara 1993, Tokimatsu & Seed 1987):
      //   - Zemin sıvılaştığında efektif gerilme ≈ 0, taşıma gücü çöker
      //   - Bina ağırlığı nedeniyle batma (settlement) oluşur
      //   - Simetrik yapılarda bile temel-zemin etkileşim asimetrisi → diferansiyel oturma
      //   - Pile foundation: kazık ucu sıvılaşmayan tabakaya dayanır → etkisiz
      //   - Derin bodrum: gömülü hacim (buoyancy) zemine tutunma sağlar
      //   - Bodrumsuz yüzeysel temel: en savunmasız — tam devrilme + batma
      if (this.sim.liquefied && this.params) {
        const fType = this.params.foundationType;
        const basements = this.params.basements || 0;
        const floors = this.params.floors || 5;
        const liqExcess = this.sim.liquefactionIndex - 1.0;

        // ─ Devrilme parametreleri ─
        let maxTiltAngle = 0;
        let tiltRate = 0;
        // ─ Batma parametreleri (metre cinsinden) ─
        let maxSink = 0;
        let sinkRate = 0;

        if (fType === "pile") {
          // Kazıklı: hiçbir etki yok
          maxTiltAngle = 0; tiltRate = 0; maxSink = 0; sinkRate = 0;
        } else if (basements >= 2) {
          // 2+ bodrum: gömülü hacim = buoyancy dengeleme → minimal etki
          maxTiltAngle = 0.02;  tiltRate = 0.04;
          maxSink = 0.15;       sinkRate = 0.03;
        } else if (basements === 1) {
          // 1 bodrum: kısmi gömülme, hafif yan yatma + orta batma
          maxTiltAngle = 0.18;  tiltRate = 0.22;
          maxSink = 0.8;        sinkRate = 0.18;
        } else {
          // 0 bodrum: tam devrilme riski + ciddi batma
          // Yüksek bina → daha fazla devrilme (kütle merkezi yüksek)
          const heightFactor = clamp(floors / 8, 0.6, 1.5);
          maxTiltAngle = 0.78 * heightFactor;
          tiltRate = 0.55;           // Hızlı devrilme (bodrumsuz korumasız)
          maxSink = 1.8 * heightFactor;
          sinkRate = 0.35;
        }

        // Devrilme hesabı — kalıcı ve progressif
        if (maxTiltAngle > 0) {
          const liqTilt = clamp(liqExcess * tiltRate, 0, maxTiltAngle);
          const liqOscil = Math.sin(this.sim.time * 1.8) * 0.02 * clamp(liqExcess, 0, 1);

          if (!this.sim._liqTiltAccum) this.sim._liqTiltAccum = 0;
          this.sim._liqTiltAccum = Math.max(this.sim._liqTiltAccum, liqTilt);
          const finalTilt = this.sim._liqTiltAccum + liqOscil;

          // Simetrik yapılarda bile asimetrik oturma: zayıf eksen yönünde devrilme
          if (this.sim.weakAxis === "X") {
            tz += finalTilt;
          } else {
            tx += finalTilt;
          }
        }

        // Batma (settlement) hesabı — zemine gömülme
        if (maxSink > 0) {
          if (!this.sim._liqSinkAccum) this.sim._liqSinkAccum = 0;
          const targetSink = clamp(liqExcess * sinkRate, 0, maxSink);
          this.sim._liqSinkAccum = Math.max(this.sim._liqSinkAccum, targetSink);
        }
      }
    }

    // Sıvılaşma eğim ve batması kalıcıdır — simülasyon bittikten sonra da korunur
    const liqTiltPersist = this.sim._liqTiltAccum || 0;
    const liqSinkPersist = this.sim._liqSinkAccum || 0;
    if (liqTiltPersist > 0 && !(this.sim.running && !this.sim.paused)) {
      // Simülasyon durduğunda bile kalıcı eğimi koru (osilasyon olmadan)
      if (this.sim.weakAxis === "X") {
        tz += liqTiltPersist;
      } else {
        tx += liqTiltPersist;
      }
    }

    // Büyük eğimlerde (sıvılaşma devrilmesi) daha yavaş smooth — dramatik görünsün
    const tiltMag = Math.max(Math.abs(tx), Math.abs(tz));
    const smoothRate = tiltMag > 0.15 ? 2.5 : 8;
    this.rootTilt.x += (tx - this.rootTilt.x) * Math.min(1, dt * smoothRate);
    this.rootTilt.z += (tz - this.rootTilt.z) * Math.min(1, dt * smoothRate);

    // Batma smooth — yavaş ve kalıcı gömülme
    if (!this._rootSinkY) this._rootSinkY = 0;
    this._rootSinkY += (liqSinkPersist - this._rootSinkY) * Math.min(1, dt * 1.5);

    this.buildingRoot.rotation.x = this.rootTilt.x;
    this.buildingRoot.rotation.z = this.rootTilt.z;
    this.buildingRoot.position.y = -this._rootSinkY;
  }

  updateElementColors() {
    // Damage ramp: base grey -> warn orange -> danger red, straight from the
    // semantic tokens, so a member heating up speaks the same language as the
    // warning box in the panel next to it.
    const t = this.T();
    const warmColor = t.heatWarmColor;
    const hotColor = t.heatHotColor;
    const relax = this.sim.running ? 0.14 : 0.18;
    const agNow = Math.hypot(this.sim.lastAgX, this.sim.lastAgY) / G;
    const pgaRef = this.params ? Math.max(this.params.pga, 0.08) : 0.25;
    const agNorm = clamp(agNow / pgaRef, 0, 1.8);
    const driftNorm = clamp(this.sim.lastStepDrift / 0.0035, 0, 1.8);
    const motion = this.sim.running ? clamp(0.65 * agNorm + 0.35 * driftNorm, 0, 1.8) : 0;
    const motionGate = clamp((motion - 0.10) / 0.55, 0, 1.2);
    const frameMax = Math.max(
      0.08,
      ...this.columns.filter((m) => !m.failed).map((m) => m.instRatio),
      ...this.beams.filter((m) => !m.failed).map((m) => m.instRatio),
    );
    const wallMax = Math.max(0.08, ...this.walls.filter((w) => !w.failed).map((w) => w.instRatio));
    const demandGlobal = clamp(Math.max(this.sim.lastInstantDemand, this.sim.maxDemandRatio * 0.94), 0, 1.7);
    const demandHeat = clamp((demandGlobal - 0.18) / 0.86, 0, 1.2);
    const globalTargetHeat = this.sim.running
      ? clamp(0.36 * motionGate + 0.72 * demandHeat + (this.sim.globalCollapse ? 0.22 : 0), 0, 1)
      : 0;

    for (const m of [...this.columns, ...this.beams]) {
      if (m.failed) {
        continue;
      }

      const relative = clamp(m.instRatio / frameMax, 0, 1.45);
      const absolute = clamp((m.instRatio - 0.055) / 0.34, 0, 1.35);
      const residual = clamp(m.damage / 2.1, 0, 0.56);
      const targetHeat = clamp((0.56 * relative + 0.70 * absolute) * motionGate + residual * 0.96 + globalTargetHeat * 0.24, 0, 1);
      m.heat = clamp(m.heat + (targetHeat - m.heat) * relax, 0, 1);
      const heat = m.heat;

      const c = m.baseColor
        .clone()
        .lerp(warmColor, clamp(heat * 1.28, 0, 1))
        .lerp(hotColor, clamp((heat - 0.11) / 0.89, 0, 1));
      m.mesh.material.color.copy(c);

      const glow = clamp(heat * 0.74, 0, 0.74);
      m.mesh.material.emissive.setRGB(glow * 0.98, glow * 0.10, glow * 0.08);
    }

    for (const w of this.walls) {
      if (w.failed) {
        continue;
      }

      const relative = clamp(w.instRatio / wallMax, 0, 1.45);
      const absolute = clamp((w.instRatio - 0.050) / 0.30, 0, 1.35);
      const residual = clamp(w.damage / 1.9, 0, 0.60);
      const targetHeat = clamp((0.54 * relative + 0.72 * absolute) * motionGate + residual * 0.98 + globalTargetHeat * 0.24, 0, 1);
      w.heat = clamp(w.heat + (targetHeat - w.heat) * relax, 0, 1);
      const heat = w.heat;
      const c = w.baseColor
        .clone()
        .lerp(warmColor, clamp(heat * 1.20, 0, 1))
        .lerp(hotColor, clamp((heat - 0.10) / 0.90, 0, 1));
      w.mesh.material.color.copy(c);

      const glow = clamp(heat * 0.64, 0, 0.66);
      w.mesh.material.emissive.setRGB(glow * 0.95, glow * 0.09, glow * 0.08);
    }

    const surfRelax = this.sim.running ? 0.11 : 0.18;
    for (const mesh of this.surfaceMeshes) {
      if (!mesh?.material?.color) {
        continue;
      }
      if (mesh.userData?.stressRole === "frame" || mesh.userData?.stressRole === "wall") {
        continue;
      }

      const base = mesh.userData?.stressBaseColor || mesh.material.color;
      const weight = clamp(mesh.userData?.stressWeight ?? 1, 0, 2);
      const fallingBoost = mesh.userData?.falling ? 0.24 : 0;
      const target = clamp(globalTargetHeat * weight + fallingBoost + (this.sim.globalCollapse ? 0.18 : 0), 0, 1);
      const prevHeat = clamp(mesh.userData?.stressHeat ?? 0, 0, 1);
      const heat = clamp(prevHeat + (target - prevHeat) * surfRelax, 0, 1);
      mesh.userData.stressHeat = heat;

      const c = base
        .clone()
        .lerp(warmColor, clamp(heat * 1.10, 0, 1))
        .lerp(hotColor, clamp((heat - 0.20) / 0.80, 0, 1));
      mesh.material.color.copy(c);

      if (mesh.material.emissive) {
        const glow = clamp(heat * 0.46, 0, 0.46);
        mesh.material.emissive.setRGB(glow * 0.92, glow * 0.09, glow * 0.08);
      }
    }
  }

  getArchitectVerdict() {
    if (this.sim.globalCollapse) {
      return "Failed — structural system collapsed";
    }

    // Burulma ve yumuşak kat uyarıları verdikti etkilemeli
    const hasTorsionRisk = this.sim.torsionEccentricity > 0.20;
    const hasSoftStory = this.sim.softStoryIndex >= 0 &&
      this.sim.storyKX && this.sim.storyKY && this.sim.softStoryIndex < this.sim.storyKX.length - 1 &&
      ((this.sim.storyKX[this.sim.softStoryIndex] + this.sim.storyKY[this.sim.softStoryIndex]) /
       Math.max(this.sim.storyKX[this.sim.softStoryIndex + 1] + this.sim.storyKY[this.sim.softStoryIndex + 1], 1)) < 0.60;

    if (this.sim.maxDrift < 0.008 && this.sim.maxDemandRatio < 0.85) {
      if (hasTorsionRisk) return "Limited — high torsion risk, distribute shear walls symmetrically";
      if (hasSoftStory) return "Limited — soft story detected, balance stiffness distribution";
      return "Passed — suitable for pre-design";
    }

    if (this.sim.maxDrift < 0.015 && this.sim.maxDemandRatio < 1.05) {
      if (hasTorsionRisk) return "Risky — torsion + limited capacity, revise wall layout";
      return "Limited — system should be optimized";
    }

    return "Risky — structural system needs strengthening";
  }

  getPerformanceText() {
    if (this.sim.globalCollapse) {
      return "Performance: Collapse / Unstable";
    }

    if (this.sim.maxDrift >= 0.025 || this.sim.maxDemandRatio > 1.10) {
      return "Performance: At life-safety limit";
    }

    if (this.sim.maxDrift >= 0.012 || this.sim.maxDemandRatio > 0.90) {
      return "Performance: Limited damage";
    }

    return "Performance: Immediate occupancy";
  }

  updateWeakAxisAndResonance() {
    if (!this.params) {
      return;
    }

    const sumKX = this.sim.storyKX.reduce((a, b) => a + b, 0);
    const sumKY = this.sim.storyKY.reduce((a, b) => a + b, 0);
    const weakAxis = sumKX <= sumKY ? "X" : "Y";
    const stiffRatio = Math.min(sumKX, sumKY) / Math.max(Math.max(sumKX, sumKY), 1);
    const wallShareX = this.sim.baseWallKX.reduce((a, b) => a + b, 0) / Math.max(sumKX, 1);
    const wallShareY = this.sim.baseWallKY.reduce((a, b) => a + b, 0) / Math.max(sumKY, 1);

    const spanX = this.params.spansX.reduce((a, b) => a + b, 0);
    const spanY = this.params.spansY.reduce((a, b) => a + b, 0);
    const slender = this.params.storyHeight / Math.max(Math.min(this.params.colB, this.params.colH), 1e-6);
    const cutCols = this.params.cutGroundColumnKeys?.size || 0;
    const workmanship = this.params.defectModel?.globalResistance || 1;

    let reason = "Stiffness and load distribution are unbalanced.";
    if (cutCols > 0) {
      reason = `At ground level, ${cutCols} column cuts weakened the load path.`;
    } else if (workmanship < 0.78) {
      reason = "Construction defects (stirrups/segregation/concrete variance) reduced capacity.";
    } else if (weakAxis === "X" && wallShareX < 0.20) {
      reason = "Lateral stiffness insufficient: low shear-wall contribution in X.";
    } else if (weakAxis === "Y" && wallShareY < 0.20) {
      reason = "Lateral stiffness insufficient: low shear-wall contribution in Y.";
    } else if (weakAxis === "X" && spanX > spanY * 1.2) {
      reason = "X spans are longer; frame action grows and drift increases.";
    } else if (weakAxis === "Y" && spanY > spanX * 1.2) {
      reason = "Y spans are longer; frame action grows and drift increases.";
    } else if (slender > 8.5) {
      reason = "High story-height to column-section ratio; members behave more flexibly.";
    } else if (this.params.foundationType === "isolated") {
      reason = "Isolated footings amplify foundation rocking and energy input.";
    }

    const invKX = this.sim.storyKX.reduce((a, b) => a + 1 / Math.max(b, 1), 0);
    const invKY = this.sim.storyKY.reduce((a, b) => a + 1 / Math.max(b, 1), 0);
    const kEqX = 1 / Math.max(invKX, 1e-9);
    const kEqY = 1 / Math.max(invKY, 1e-9);
    const totalMass = this.sim.mass.reduce((a, b) => a + b, 0);
    const mEff = Math.max(0.85 * totalMass, 1); // TBDY-2018: min %90 kutle katilimi, 1. mod ~%85
    const Tx = 2 * Math.PI * Math.sqrt(mEff / Math.max(kEqX, 1));
    const Ty = 2 * Math.PI * Math.sqrt(mEff / Math.max(kEqY, 1));

    const dir = this.fixedQuakeDir;
    const kDir = 1 / Math.max((dir.x * dir.x) / Math.max(kEqX, 1) + (dir.z * dir.z) / Math.max(kEqY, 1), 1e-9);
    const TdirRaw = 2 * Math.PI * Math.sqrt(mEff / Math.max(kDir, 1));
    const isoShift =
      this.params.isolatorType === "none"
        ? 0
        : clamp(this.params.isolatorModel.periodShift * (0.55 + 0.40 * this.params.isolatorDamping), 0.45, 2.2);
    const Tdir = TdirRaw + isoShift;
    const ratio = this.params.quakeT / Math.max(Tdir, 1e-6);
    const detune = Math.abs(ratio - 1);

    let resonance = `Low (T1=${Tdir.toFixed(2)}s, quake T=${this.params.quakeT.toFixed(2)}s)`;
    if (detune < 0.12) {
      resonance = `High (T1=${Tdir.toFixed(2)}s, quake T=${this.params.quakeT.toFixed(2)}s)`;
    } else if (detune < 0.26) {
      resonance = `Medium (T1=${Tdir.toFixed(2)}s, quake T=${this.params.quakeT.toFixed(2)}s)`;
    }
    if (this.params.isolatorType !== "none") {
      resonance += ` | Isolator effect +${isoShift.toFixed(2)}s`;
    }

    this.sim.weakAxis = `${weakAxis} (stiffness ratio ${(stiffRatio * 100).toFixed(0)}%)`;
    this.sim.weakReason = reason;
    this.sim.periodX = Tx;
    this.sim.periodY = Ty;
    this.sim.periodDir = Tdir;
    this.sim.resonanceText = resonance;

    // ── Burulma (Torsion) — CR-CM eksantrisite hesabı ──
    // Rijitlik merkezi (CR) ve kütle merkezi (CM) farkı
    // CR: her elemanın rijitliği × konumu / toplam rijitlik
    // CM: geometrik merkez (simetrik kütle varsayımı)
    this._computeTorsionCheck();

    // ── Soft Story (Soft Story) tespiti ──
    this._computeSoftStoryCheck();

    // ── Perde / Kat Alanı Oranı ──
    this._computeWallAreaRatio();
  }

  _computeTorsionCheck() {
    const p = this.params;
    if (!p || !this.storyColumns[0]) {
      this.sim.torsionText = "No data";
      this.sim.torsionEccentricity = 0;
      return;
    }

    // Kütle merkezi (CM) — plan geometrisinin ortası
    const cmX = 0; // Koordinatlar merkeze göre tanımlı
    const cmZ = 0;

    // Rijitlik merkezi (CR) — zemin kat bazında
    let sumKx = 0, sumKy = 0;
    let sumKx_z = 0, sumKy_x = 0; // rijitlik × konum

    for (const col of this.storyColumns[0]) {
      const Iy = (col.b * col.h ** 3) / 12;
      const Iz = (col.h * col.b ** 3) / 12;
      const kx = (12 * col.E * Iz * 0.70) / col.len ** 3;
      const ky = (12 * col.E * Iy * 0.70) / col.len ** 3;
      const cx = col.mesh.position.x;
      const cz = col.mesh.position.z;
      sumKx += kx;
      sumKy += ky;
      sumKy_x += ky * cx;
      sumKx_z += kx * cz;
    }

    for (const wall of this.storyWalls[0]) {
      const I = (wall.thickness * wall.length ** 3) / 12;
      const hw_lw = p.storyHeight / Math.max(wall.length, 0.3);
      const sf = 1 / (1 + 3.6 * hw_lw * hw_lw);
      const k = (12 * wall.E * I * 0.50 * sf) / p.storyHeight ** 3;
      const cx = wall.mesh.position.x;
      const cz = wall.mesh.position.z;
      // Same in-plane/out-of-plane split as buildDynamicModel.
      if (wall.orientation === "x") {
        sumKx += k;
        sumKy += k * 0.25;
        sumKy_x += k * 0.25 * cx;
        sumKx_z += k * cz;
      } else {
        sumKx += k * 0.25;
        sumKy += k;
        sumKy_x += k * cx;
        sumKx_z += k * 0.25 * cz;
      }
    }

    const crX = sumKy > 0 ? sumKy_x / sumKy : 0;
    const crZ = sumKx > 0 ? sumKx_z / sumKx : 0;

    // Plan boyutları
    const planLx = p.spansX.reduce((a, b) => a + b, 0);
    const planLy = p.spansY.reduce((a, b) => a + b, 0);

    // Eksantrisite oranı (plan boyutuna göre %)
    const exRatio = Math.abs(crX - cmX) / Math.max(planLx, 1);
    const ezRatio = Math.abs(crZ - cmZ) / Math.max(planLy, 1);
    const maxEcc = Math.max(exRatio, ezRatio);
    this.sim.torsionEccentricity = maxEcc;

    // TBDY-2018: %5 ek eksantrisite zaten uygulanır; %15+ ciddi burulma
    if (maxEcc > 0.20) {
      this.sim.torsionText = `Very High — distribute walls symmetrically (e=${(maxEcc * 100).toFixed(1)}%)`;
    } else if (maxEcc > 0.15) {
      this.sim.torsionText = `High — balance wall distribution (e=${(maxEcc * 100).toFixed(1)}%)`;
    } else if (maxEcc > 0.08) {
      this.sim.torsionText = `Medium (e=${(maxEcc * 100).toFixed(1)}%)`;
    } else {
      this.sim.torsionText = `Low (e=${(maxEcc * 100).toFixed(1)}%)`;
    }
  }

  _computeSoftStoryCheck() {
    const n = this.sim.storyKX?.length || 0;
    if (n < 2) {
      this.sim.softStoryText = n === 1 ? "Single story — check not required" : "No data";
      this.sim.softStoryIndex = -1;
      return;
    }

    let worstRatio = 0;
    let worstStory = -1;

    // TBDY-2018 Tablo 3.6: soft story when a story is markedly less stiff than
    // the one above it. Keep the lowest ratio found.
    for (let s = 0; s < n - 1; s++) {
      const kThis = this.sim.storyKX[s] + this.sim.storyKY[s];
      const kAbove = this.sim.storyKX[s + 1] + this.sim.storyKY[s + 1];
      if (kAbove <= 0) {
        continue;
      }
      const ratio = kThis / kAbove;
      if (worstStory === -1 || ratio < worstRatio) {
        worstRatio = ratio;
        worstStory = s;
      }
    }

    this.sim.softStoryIndex = worstStory;

    const basements = this.params?.basements || 0;
    const label = worstStory < basements ? `B${basements - worstStory}` : `${worstStory - basements + 1}F`;
    const shown = worstRatio.toFixed(2);

    if (worstRatio < 0.60) {
      this.sim.softStoryText = `Soft story detected: ${label} (ratio: ${shown})`;
    } else if (worstRatio < 0.70) {
      this.sim.softStoryText = `Caution: ${label} stiffness borderline (ratio: ${shown})`;
    } else {
      this.sim.softStoryText = `None (min ratio: ${shown})`;
    }
  }

  _computeWallAreaRatio() {
    const p = this.params;
    if (!p) {
      this.sim.wallRatioText = "No data";
      return;
    }
    if (!this.storyWalls[0] || this.storyWalls[0].length === 0) {
      this.sim.wallAreaRatioX = 0;
      this.sim.wallAreaRatioY = 0;
      this.sim.wallRatioText = "No shear walls — adding walls recommended (Insufficient)";
      return;
    }

    const floorArea = p.spansX.reduce((a, b) => a + b, 0) * p.spansY.reduce((a, b) => a + b, 0);
    let wallAreaX = 0;
    let wallAreaY = 0;

    for (const wall of this.storyWalls[0]) {
      const area = wall.length * wall.thickness;
      if (wall.orientation === "x") {
        wallAreaX += area;
      } else {
        wallAreaY += area;
      }
    }

    this.sim.wallAreaRatioX = floorArea > 0 ? wallAreaX / floorArea : 0;
    this.sim.wallAreaRatioY = floorArea > 0 ? wallAreaY / floorArea : 0;
    const totalRatio = floorArea > 0 ? (wallAreaX + wallAreaY) / floorArea : 0;

    // TBDY-2018: Perde/alan oranı ≥ %1.0 önerilir
    let status;
    if (totalRatio < 0.008) {
      status = "Insufficient";
    } else if (totalRatio < 0.010) {
      status = "Borderline";
    } else {
      status = "Adequate";
    }

    this.sim.wallRatioText = `X: ${(this.sim.wallAreaRatioX * 100).toFixed(2)}% | Y: ${(this.sim.wallAreaRatioY * 100).toFixed(2)}% | Total: ${(totalRatio * 100).toFixed(2)}% (${status})`;
  }

  getDamageLabel() {
    if (this.sim.responseState === "Collapse") {
      return "Severe damage";
    }

    if (this.sim.responseState === "Plastic") {
      return "Plastic range";
    }

    return "Elastic range";
  }

  getSafetyFactor() {
    const demandFactor = Math.max(this.sim.maxDemandRatio, this.sim.lastInstantDemand, 0.001);
    // TBDY-2018 Tablo 4.5: Göreli kat ötelemesi sınırları
    // Perdeli sistemler: ~0.008-0.010, Çerçeve sistemler: ~0.015-0.020
    const hasWalls = this.sim.baseWallKX && this.sim.baseWallKX.some((v) => v > 0);
    const driftRef = hasWalls ? 0.010 : 0.016;
    const driftFactor = Math.max(this.sim.maxDrift / driftRef, this.sim.lastStepDrift / driftRef, 0.001);
    const governing = Math.max(demandFactor, driftFactor);
    return clamp(1 / governing, 0.10, 4.00);
  }

  updateHUD() {
    const verdict = this.sim.running ? this.getArchitectVerdict() : this.sim.architectVerdict;
    const sf = this.getSafetyFactor();

    // Verdict badge with dynamic class
    if (this.ui.architectLine) {
      this.ui.architectLine.textContent = `Preliminary verdict: ${verdict}`;
      this.ui.architectLine.className = "verdict-badge";
      if (verdict.includes("Safe")) {
        this.ui.architectLine.classList.add("verdict-safe");
      } else if (verdict.startsWith("Risky") || verdict.includes("Unsafe")) {
        this.ui.architectLine.classList.add("verdict-unsafe");
      } else {
        this.ui.architectLine.classList.add("verdict-pending");
      }
    }
    this.ui.perfLine.textContent = `${this.getPerformanceText()} | ${this.sim.isolationText}`;
    const reading = this.showDetailedNumbers ? text => text : withoutReading;
    this.ui.weakLine.textContent = `Weak direction: ${reading(this.sim.weakAxis)}`;
    this.ui.weakReasonLine.textContent = `Primary cause: ${this.sim.weakReason}`;

    // Status grid values (compact format)
    this.ui.damageLine.textContent = this.sim.maxDemandRatio.toFixed(2);
    this.ui.safetyLine.textContent = sf.toFixed(2);
    this.ui.driftLine.textContent = `${(this.sim.maxDrift * 100).toFixed(2)}%`;
    this.ui.failedLine.textContent = `${this.sim.failedMembers + this.sim.failedWalls}`;

    // Color-code safety value
    if (sf >= 1.5) {
      this.ui.safetyLine.style.color = "var(--q-text-ok)";
    } else if (sf >= 1.0) {
      this.ui.safetyLine.style.color = "var(--q-text-warn)";
    } else {
      this.ui.safetyLine.style.color = "var(--q-text-danger)";
    }

    if (this.ui.torsionLine) this.ui.torsionLine.textContent = `Torsion risk: ${reading(this.sim.torsionText)}`;
    if (this.ui.softStoryLine) this.ui.softStoryLine.textContent = `Soft story: ${reading(this.sim.softStoryText)}`;
    if (this.ui.wallRatioLine) this.ui.wallRatioLine.textContent = `Wall area ratio: ${this.showDetailedNumbers ? this.sim.wallRatioText : wallRatioSummary(this.sim.wallRatioText)}`;
    this.ui.timeLine.textContent = `Simulation Time: ${this.sim.time.toFixed(1)} s`;
    this.updateOverlayStartButton();
  }

  updateLiveOverlay() {
    const roofCm = this.sim.lastRoofDisp * 100;
    const driftPct = this.sim.lastStepDrift * 100;
    const shear = this.sim.lastBaseShear / 1000;
    const ag = Math.hypot(this.sim.lastAgX, this.sim.lastAgY) / G;
    const perf = this.getPerformanceText();
    const stateText = `State: ${this.sim.responseState} | ${this.getDamageLabel()}`;
    const sf = this.getSafetyFactor();
    const waveText = this.sim.running && !this.sim.paused ? this.currentWaveLabel : "-";
    const recordText = this.params?.recordModel?.shortName || "Synthetic";
    const resonanceText = this.sim.resonanceText || "-";
    const reading = this.showDetailedNumbers ? text => text : withoutReading;
    const weakText = `${reading(this.sim.weakAxis)} | ${this.sim.weakReason}`;

    const setText = (el, text) => {
      if (el) {
        el.textContent = text;
      }
    };

    setText(this.ui.liveTime, `t: ${this.sim.time.toFixed(2)} s`);
    setText(this.ui.liveDisp, `Roof displacement: ${roofCm.toFixed(2)} cm`);
    setText(this.ui.liveDrift, `Instant interstory drift: ${driftPct.toFixed(2)}%`);
    setText(this.ui.liveShear, `Base shear: ${shear.toFixed(1)} kN`);
    setText(this.ui.liveAcc, `Instant ground acceleration: ${ag.toFixed(2)} g`);
    setText(this.ui.liveWave, `Incoming wave: ${waveText} | Record: ${recordText}`);
    setText(this.ui.liveResonance, `Resonance: ${resonanceText}`);
    setText(this.ui.liveState, stateText);

    setText(this.ui.hudTime, `t: ${this.sim.time.toFixed(2)} s`);
    setText(this.ui.hudDisp, `Roof displacement: ${roofCm.toFixed(2)} cm`);
    setText(this.ui.hudDrift, `Instant interstory drift: ${driftPct.toFixed(2)}%`);
    setText(this.ui.hudShear, `Base shear: ${shear.toFixed(1)} kN`);
    setText(this.ui.hudAcc, `Instant ground acceleration: ${ag.toFixed(2)} g`);
    setText(this.ui.hudWave, `Incoming wave: ${waveText} | Record: ${recordText}`);
    setText(this.ui.hudResonance, `Resonance: ${resonanceText}`);
    setText(this.ui.hudWeak, `Weak direction: ${weakText}`);
    setText(this.ui.hudTorsion, `Torsion risk: ${reading(this.sim.torsionText)}`);
    setText(this.ui.hudSoftStory, `Soft story: ${reading(this.sim.softStoryText)}`);
    setText(this.ui.hudWallRatio, `Wall ratio: ${this.showDetailedNumbers ? this.sim.wallRatioText : wallRatioSummary(this.sim.wallRatioText)}`);
    setText(this.ui.hudState, stateText);
    setText(this.ui.hudPerf, perf);
    setText(this.ui.hudSafety, `Safety factor: ${sf.toFixed(2)}`);

    // The per-theme branching is gone: each token already resolves to the
    // tone that clears AA against the active surface.
    if (this.ui.hudState) {
      if (this.sim.responseState === "Collapse") {
        this.ui.hudState.style.color = "var(--q-text-danger)";
      } else if (this.sim.responseState === "Plastic") {
        this.ui.hudState.style.color = "var(--q-text-warn)";
      } else {
        this.ui.hudState.style.color = "var(--q-ink)";
      }
    }
    if (this.ui.hudPerf) {
      this.ui.hudPerf.style.color = this.sim.globalCollapse
        ? "var(--q-text-danger)"
        : "var(--q-ink)";
    }

    // Burulma riski renklendirme
    if (this.ui.hudTorsion) {
      const ecc = this.sim.torsionEccentricity || 0;
      if (ecc > 0.20) {
        this.ui.hudTorsion.style.color = "var(--q-text-danger)";
      } else if (ecc > 0.15) {
        this.ui.hudTorsion.style.color = "var(--q-text-warn)";
      } else if (ecc > 0.08) {
        this.ui.hudTorsion.style.color = "var(--q-text-warn)";
      } else {
        this.ui.hudTorsion.style.color = "var(--q-text-ok)";
      }
    }
    if (this.ui.torsionLine) {
      const ecc = this.sim.torsionEccentricity || 0;
      if (ecc > 0.20) {
        this.ui.torsionLine.style.color = "var(--q-text-danger)";
      } else if (ecc > 0.15) {
        this.ui.torsionLine.style.color = "var(--q-text-warn)";
      } else if (ecc > 0.08) {
        this.ui.torsionLine.style.color = "var(--q-text-warn)";
      } else {
        this.ui.torsionLine.style.color = "var(--q-text-ok)";
      }
    }

    // Yumuşak kat renklendirme
    if (this.ui.hudSoftStory) {
      const idx = this.sim.softStoryIndex ?? -1;
      const txt = this.sim.softStoryText || "";
      if (txt.startsWith("Soft story detected:")) {
        this.ui.hudSoftStory.style.color = "var(--q-text-danger)";
      } else if (txt.includes("borderline")) {
        this.ui.hudSoftStory.style.color = "var(--q-text-warn)";
      } else {
        this.ui.hudSoftStory.style.color = "var(--q-text-ok)";
      }
    }
    if (this.ui.softStoryLine) {
      const txt = this.sim.softStoryText || "";
      if (txt.startsWith("Soft story detected:")) {
        this.ui.softStoryLine.style.color = "var(--q-text-danger)";
      } else if (txt.includes("borderline")) {
        this.ui.softStoryLine.style.color = "var(--q-text-warn)";
      } else {
        this.ui.softStoryLine.style.color = "var(--q-text-ok)";
      }
    }

    // Perde oranı renklendirme
    if (this.ui.hudWallRatio) {
      const txt = this.sim.wallRatioText || "";
      if (txt.includes("Insufficient")) {
        this.ui.hudWallRatio.style.color = "var(--q-text-danger)";
      } else if (txt.includes("Borderline")) {
        this.ui.hudWallRatio.style.color = "var(--q-text-warn)";
      } else if (txt.includes("Adequate")) {
        this.ui.hudWallRatio.style.color = "var(--q-text-ok)";
      }
    }
    if (this.ui.wallRatioLine) {
      const txt = this.sim.wallRatioText || "";
      if (txt.includes("Insufficient")) {
        this.ui.wallRatioLine.style.color = "var(--q-text-danger)";
      } else if (txt.includes("Borderline")) {
        this.ui.wallRatioLine.style.color = "var(--q-text-warn)";
      } else if (txt.includes("Adequate")) {
        this.ui.wallRatioLine.style.color = "var(--q-text-ok)";
      }
    }

    this.ui.curveState.textContent = this.showDetailedNumbers
      ? `State: ${this.sim.responseState} | instant demand=${this.sim.lastInstantDemand.toFixed(2)} | d_y=${(this.sim.curve.yieldDisp * 100).toFixed(1)} cm, d_u=${(this.sim.curve.ultimateDisp * 100).toFixed(1)} cm`
      : `State: ${this.sim.responseState}`;
  }

  drawCapacityChart() {
    const ctx = this.chartCtx;
    const canvas = this.ui.capacityChart;
    if (!ctx || !canvas) {
      return;
    }

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(320, Math.floor(canvas.clientWidth * dpr));
    const ch = Math.max(80, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const w = canvas.width;
    const h = canvas.height;
    const pad = { l: 10 * dpr, r: 10 * dpr, t: 8 * dpr, b: 14 * dpr };
    const gap = 8 * dpr;
    const moduleW = Math.max(230 * dpr, w * 0.34);
    const leftW = Math.max(130 * dpr, w - pad.l - pad.r - moduleW - gap);
    const fullH = Math.max(h - pad.t - pad.b, 60 * dpr);
    const waveH = Math.max(26 * dpr, fullH * 0.5 - gap * 0.5);
    const dispH = Math.max(26 * dpr, fullH - waveH - gap);
    const waveRect = {
      x: pad.l,
      y: pad.t,
      w: leftW,
      h: waveH,
    };
    const timeRect = {
      x: pad.l,
      y: waveRect.y + waveRect.h + gap,
      w: leftW,
      h: dispH,
    };
    const modRect = {
      x: pad.l + leftW + gap,
      y: pad.t,
      w: w - (pad.l + leftW + gap) - pad.r,
      h: fullH,
    };

    // Palette from style.css: three flat plates separated by hairlines, the
    // same way the panels above them are built. No gradients, no fills that
    // are not a token.
    const tk = this.T();
    const monoFont = (px) => `${px}px ${tk.fontMono}`;
    const rampStops = 14;
    const buildRamp = (from, to) => {
      const a = new THREE.Color(from);
      const b = new THREE.Color(to);
      const out = [];
      for (let i = 0; i < rampStops; i += 1) {
        out.push(`#${a.clone().lerp(b, i / (rampStops - 1)).getHexString()}`);
      }
      return out;
    };
    const rampAt = (ramp, k) => ramp[Math.round(clamp(k, 0, 1) * (rampStops - 1))];

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = tk.surface1;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = tk.surface2;
    ctx.fillRect(waveRect.x, waveRect.y, waveRect.w, waveRect.h);
    ctx.fillRect(timeRect.x, timeRect.y, timeRect.w, timeRect.h);
    ctx.fillRect(modRect.x, modRect.y, modRect.w, modRect.h);

    ctx.strokeStyle = tk.lineStrong;
    ctx.lineWidth = 1 * dpr;
    ctx.strokeRect(waveRect.x, waveRect.y, waveRect.w, waveRect.h);
    ctx.strokeRect(timeRect.x, timeRect.y, timeRect.w, timeRect.h);
    ctx.strokeRect(modRect.x, modRect.y, modRect.w, modRect.h);

    const historySec = clamp((this.params?.duration || 30) * 0.65, 10, 42);
    const nowT = this.sim.time;
    const minT = Math.max(0, nowT - historySec);
    const gTrace = this.sim.groundTrace || [];
    let gPts = [];
    if (gTrace.length > 0) {
      const first = gTrace.findIndex((p) => (p.t || 0) >= minT);
      if (first === -1) {
        gPts = [gTrace[gTrace.length - 1]];
      } else {
        gPts = gTrace.slice(Math.max(0, first - 1));
      }
    }

    ctx.strokeStyle = tk.line;
    for (let i = 1; i < 4; i += 1) {
      const yyBand = waveRect.y + (waveRect.h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(waveRect.x, yyBand);
      ctx.lineTo(waveRect.x + waveRect.w, yyBand);
      ctx.stroke();
    }

    const waveScale = Math.max(0.20, ...gPts.map((p) => Math.abs(p.ag || 0)), Math.abs(this.sim.lastAgX / G), Math.abs(this.sim.lastAgY / G));
    const wx = (t) => waveRect.x + waveRect.w * (1 - clamp((nowT - t) / historySec, 0, 1));
    const wy = (ag) => waveRect.y + waveRect.h * 0.5 - (ag / waveScale) * waveRect.h * 0.42;

    // Ground trace: neutral through the quiet part of the record, marked in
    // accent as the crest builds - the redline convention, not a rainbow.
    const waveRamp = buildRamp(tk.muted, tk.accentActive);
    if (gPts.length > 1) {
      for (let i = 1; i < gPts.length; i += 1) {
        const p1 = gPts[i - 1];
        const p2 = gPts[i];
        const norm = clamp(Math.abs(p2.ag / Math.max(waveScale, 1e-4)), 0, 1);
        ctx.strokeStyle = rampAt(waveRamp, norm);
        ctx.lineWidth = (1.2 + norm * 1.1) * dpr;
        ctx.beginPath();
        ctx.moveTo(wx(p1.t || 0), wy(p1.ag || 0));
        ctx.lineTo(wx(p2.t || 0), wy(p2.ag || 0));
        ctx.stroke();
      }
    }

    const gLast = gPts[gPts.length - 1] || { t: 0, ag: 0, wave: "-" };
    ctx.fillStyle = tk.accentActive;
    ctx.beginPath();
    ctx.arc(wx(gLast.t || 0), wy(gLast.ag || 0), 2.8 * dpr, 0, Math.PI * 2);
    ctx.fill();

    const recName = this.params?.recordModel?.shortName || "Synthetic";
    ctx.fillStyle = tk.muted;
    ctx.font = monoFont(9.5 * dpr);
    ctx.fillText(`Quake wave band (${recName})`, waveRect.x + 8 * dpr, waveRect.y + 13 * dpr);
    ctx.fillStyle = tk.muted;
    const infoX = Math.max(waveRect.x + 8 * dpr, waveRect.x + waveRect.w - 190 * dpr);
    const waveReading = this.showDetailedNumbers ? ` | ${gLast.ag.toFixed(2)} g` : "";
    ctx.fillText(`now: ${gLast.wave || "-"}${waveReading}`, infoX, waveRect.y + 13 * dpr);

    ctx.strokeStyle = tk.line;
    for (let i = 1; i < 5; i += 1) {
      const yy = timeRect.y + (timeRect.h / 5) * i;
      ctx.beginPath();
      ctx.moveTo(timeRect.x, yy);
      ctx.lineTo(timeRect.x + timeRect.w, yy);
      ctx.stroke();
    }

    const trace = this.sim.responseTrace;
    let ekgPts = [];
    if (trace.length > 0) {
      const first = trace.findIndex((p) => (p.t || 0) >= minT);
      if (first === -1) {
        ekgPts = [trace[trace.length - 1]];
      } else {
        ekgPts = trace.slice(Math.max(0, first - 1));
      }
    }
    const signalScale = Math.max(
      6,
      ...ekgPts.map((p) => Math.abs(p.signal || 0)),
      Math.abs(this.sim.lastRoofSignalCm || 0),
    );

    const tx = (t) => timeRect.x + timeRect.w * (1 - clamp((nowT - t) / historySec, 0, 1));
    const ty = (sig) => timeRect.y + timeRect.h * 0.5 - (sig / signalScale) * timeRect.h * 0.43;

    // Response trace: ink while elastic, stepping through the warn mark and
    // into the danger mark as demand rises past yield.
    const respRampLow = buildRamp(tk.ink, tk.markWarn);
    const respRampHigh = buildRamp(tk.markWarn, tk.markDanger);
    if (ekgPts.length > 1) {
      for (let i = 1; i < ekgPts.length; i += 1) {
        const p1 = ekgPts[i - 1];
        const p2 = ekgPts[i];
        const ratio = clamp((p2.ratio - 0.58) / 0.82, 0, 1);
        ctx.strokeStyle = ratio < 0.5
          ? rampAt(respRampLow, ratio * 2)
          : rampAt(respRampHigh, (ratio - 0.5) * 2);
        ctx.lineWidth = (1.6 + ratio * 1.4) * dpr;
        ctx.beginPath();
        ctx.moveTo(tx(p1.t || 0), ty(p1.signal || 0));
        ctx.lineTo(tx(p2.t || 0), ty(p2.signal || 0));
        ctx.stroke();
      }
    }

    const latest = ekgPts[ekgPts.length - 1] || { t: 0, signal: 0, ratio: 0 };
    const stateMark =
      this.sim.responseState === "Collapse"
        ? tk.markDanger
        : this.sim.responseState === "Plastic"
          ? tk.markWarn
          : tk.markOk;
    ctx.fillStyle = stateMark;
    ctx.beginPath();
    ctx.arc(tx(latest.t || 0), ty(latest.signal || 0), 3.1 * dpr, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = tk.muted;
    ctx.font = monoFont(9.5 * dpr);
    ctx.fillText("Structural response time series — newest at right, scrolls left", timeRect.x + 8 * dpr, timeRect.y + 13 * dpr);
    ctx.fillStyle = tk.muted;
    ctx.font = monoFont(9 * dpr);
    ctx.fillText("old", timeRect.x + 8 * dpr, timeRect.y + timeRect.h - 5 * dpr);
    ctx.fillText("newest", timeRect.x + timeRect.w - 52 * dpr, timeRect.y + timeRect.h - 5 * dpr);

    const yx = this.sim.curve.yieldDisp * 100;
    const yy = this.sim.curve.yieldShear / 1000;
    const ux = this.sim.curve.ultimateDisp * 100;
    const uy = this.sim.curve.ultimateShear / 1000;

    let maxTX = 0;
    let maxTY = 0;
    for (const p of this.sim.responseTrace) {
      maxTX = Math.max(maxTX, p.x);
      maxTY = Math.max(maxTY, p.y);
    }

    const maxX = Math.max(ux * 1.22, maxTX * 1.10, 10);
    const maxY = Math.max(uy * 1.25, maxTY * 1.12, 120);

    const m = {
      l: 36 * dpr,
      r: 8 * dpr,
      t: 10 * dpr,
      b: 20 * dpr,
    };

    const plotL = modRect.x + m.l;
    const plotR = modRect.x + modRect.w - m.r;
    const plotT = modRect.y + m.t;
    const plotB = modRect.y + modRect.h - m.b;
    const plotW = Math.max(plotR - plotL, 1);
    const plotH = Math.max(plotB - plotT, 1);

    const sx = (v) => plotL + (v / maxX) * plotW;
    const sy = (v) => plotB - (v / maxY) * plotH;

    ctx.strokeStyle = tk.line;
    ctx.lineWidth = 1 * dpr;

    for (let i = 0; i <= 5; i += 1) {
      const yyPix = plotT + (plotH / 5) * i;
      ctx.beginPath();
      ctx.moveTo(plotL, yyPix);
      ctx.lineTo(plotR, yyPix);
      ctx.stroke();
    }

    for (let i = 0; i <= 6; i += 1) {
      const xxPix = plotL + (plotW / 6) * i;
      ctx.beginPath();
      ctx.moveTo(xxPix, plotT);
      ctx.lineTo(xxPix, plotB);
      ctx.stroke();
    }

    ctx.strokeStyle = tk.lineStrong;
    ctx.beginPath();
    ctx.moveTo(plotL, plotB);
    ctx.lineTo(plotR, plotB);
    ctx.moveTo(plotL, plotB);
    ctx.lineTo(plotL, plotT);
    ctx.stroke();

    // Capacity backbone is the drawn reference (ink); the live path traced
    // over it is the annotation (accent).
    ctx.strokeStyle = tk.ink;
    ctx.lineWidth = 2.0 * dpr;
    ctx.beginPath();
    ctx.moveTo(sx(0), sy(0));
    ctx.lineTo(sx(yx), sy(yy));
    ctx.lineTo(sx(ux), sy(uy));
    ctx.stroke();

    if (this.sim.responseTrace.length > 1) {
      ctx.strokeStyle = tk.accentActive;
      ctx.lineWidth = 1.35 * dpr;
      ctx.beginPath();
      ctx.moveTo(sx(this.sim.responseTrace[0].x), sy(this.sim.responseTrace[0].y));
      for (let i = 1; i < this.sim.responseTrace.length; i += 1) {
        const p = this.sim.responseTrace[i];
        ctx.lineTo(sx(p.x), sy(p.y));
      }
      ctx.stroke();
    }

    const cur = this.sim.responseTrace[this.sim.responseTrace.length - 1] || { x: 0, y: 0 };
    ctx.fillStyle = stateMark;

    ctx.beginPath();
    ctx.arc(sx(cur.x), sy(cur.y), 4 * dpr, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = tk.muted;
    ctx.font = monoFont(9 * dpr);
    ctx.fillText("Displacement", modRect.x + modRect.w * 0.41, modRect.y + modRect.h - 5 * dpr);

    ctx.save();
    ctx.translate(modRect.x + 10 * dpr, modRect.y + modRect.h * 0.72);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText("Base shear", 0, 0);
    ctx.restore();

    ctx.fillStyle = tk.muted;
    ctx.font = monoFont(9.5 * dpr);
    ctx.fillText("Fixed-Scale Graph", modRect.x + 8 * dpr, modRect.y + 13 * dpr);
  }

  updatePlanView() {
    const ctx = this.planCtx;
    const canvas = this.planCanvas;
    if (!ctx || !canvas) {
      return;
    }

    if (canvas.clientWidth < 24 || canvas.clientHeight < 24) {
      return;
    }

    const width = Math.floor(canvas.clientWidth * (window.devicePixelRatio || 1));
    const height = Math.floor(canvas.clientHeight * (window.devicePixelRatio || 1));

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const sx = this.parseSpans(this.ui.spansX.value);
    const sy = this.parseSpans(this.ui.spansY.value);
    const xCoords = this.spansToCoords(sx);
    const yCoords = this.spansToCoords(sy);

    let minX = xCoords[0];
    let maxX = xCoords[xCoords.length - 1];
    let minY = yCoords[0];
    let maxY = yCoords[yCoords.length - 1];
    for (let ix = 0; ix < xCoords.length; ix += 1) {
      for (let iy = 0; iy < yCoords.length; iy += 1) {
        const p = this.getColumnPlanPosition(ix, iy, xCoords, yCoords);
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.z);
        maxY = Math.max(maxY, p.z);
      }
    }
    minX -= 1.6;
    maxX += 1.6;
    minY -= 1.6;
    maxY += 1.6;

    const padL = 70;
    const padR = 26;
    const padT = 24;
    const padB = 36;

    const plotW = canvas.width - padL - padR;
    const plotH = canvas.height - padT - padB;

    const mapX = (x) => padL + ((x - minX) / Math.max(maxX - minX, 1e-9)) * plotW;
    const mapY = (z) => canvas.height - padB - ((z - minY) / Math.max(maxY - minY, 1e-9)) * plotH;
    const pxPerM = plotW / Math.max(maxX - minX, 1e-9);
    const pyPerM = plotH / Math.max(maxY - minY, 1e-9);
    this.planMap = { minX, maxX, minY, maxY, padL, padR, padT, padB, plotW, plotH, pxPerM, pyPerM };

    // The plan is the most literally "drawn" surface in the tool, so it is
    // the strictest reading of the skin: a paper sheet, hairline axes, solid
    // ink columns, and the accent reserved for what the user has changed.
    const tk = this.T();
    const dprPlan = window.devicePixelRatio || 1;
    const monoFont = (px) => `${px}px ${tk.fontMono}`;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = tk.surface1;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = tk.line;
    ctx.lineWidth = 1;

    for (const x of xCoords) {
      const px = mapX(x);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, canvas.height - padB);
      ctx.stroke();
    }

    for (const z of yCoords) {
      const py = mapY(z);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(canvas.width - padR, py);
      ctx.stroke();
    }

    ctx.fillStyle = tk.muted;
    ctx.font = monoFont(10 * dprPlan);

    for (let i = 0; i < sx.length; i += 1) {
      const x1 = mapX(xCoords[i]);
      const x2 = mapX(xCoords[i + 1]);
      ctx.fillText(`${sx[i].toFixed(1)}m`, (x1 + x2) * 0.5 - 14, padT - 6);
    }

    for (let i = 0; i < sy.length; i += 1) {
      const y1 = mapY(yCoords[i]);
      const y2 = mapY(yCoords[i + 1]);
      ctx.fillText(`${sy[i].toFixed(1)}m`, 8, (y1 + y2) * 0.5 + 4);
    }

    this.planBeamHits = [];
    const beamMode = this.planEditMode === "beam";

    for (let ix = 0; ix < xCoords.length - 1; ix += 1) {
      for (let iy = 0; iy < yCoords.length; iy += 1) {
        const k = this.getBeamKey("x", ix, iy);
        const a = this.getColumnPlanPosition(ix, iy, xCoords, yCoords);
        const b = this.getColumnPlanPosition(ix + 1, iy, xCoords, yCoords);
        const x1 = mapX(a.x);
        const y1 = mapY(a.z);
        const x2 = mapX(b.x);
        const y2 = mapY(b.z);
        const enabled = !this.disabledBeams.has(k);

        ctx.save();
        ctx.setLineDash(enabled ? [] : [6, 6]);
        ctx.strokeStyle = enabled ? (beamMode ? tk.ink : tk.muted) : tk.markDanger;
        ctx.lineWidth = enabled ? (beamMode ? 2.8 : 2.1) : 1.9;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();

        this.planBeamHits.push({ key: k, x1, y1, x2, y2 });
      }
    }

    for (let ix = 0; ix < xCoords.length; ix += 1) {
      for (let iy = 0; iy < yCoords.length - 1; iy += 1) {
        const k = this.getBeamKey("y", ix, iy);
        const a = this.getColumnPlanPosition(ix, iy, xCoords, yCoords);
        const b = this.getColumnPlanPosition(ix, iy + 1, xCoords, yCoords);
        const x1 = mapX(a.x);
        const y1 = mapY(a.z);
        const x2 = mapX(b.x);
        const y2 = mapY(b.z);
        const enabled = !this.disabledBeams.has(k);

        ctx.save();
        ctx.setLineDash(enabled ? [] : [6, 6]);
        ctx.strokeStyle = enabled ? (beamMode ? tk.ink : tk.muted) : tk.markDanger;
        ctx.lineWidth = enabled ? (beamMode ? 2.8 : 2.1) : 1.9;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();

        this.planBeamHits.push({ key: k, x1, y1, x2, y2 });
      }
    }

    this.planHitPoints = [];
    this.planGumball = null;
    let selectedGeom = null;

    for (let ix = 0; ix < xCoords.length; ix += 1) {
      for (let iy = 0; iy < yCoords.length; iy += 1) {
        const key = key2(ix, iy);
        const over = this.getColumnOverride(key);
        const pos = this.getColumnPlanPosition(ix, iy, xCoords, yCoords);
        const px = mapX(pos.x);
        const py = mapY(pos.z);

        const manual = this.manualWallColumns.has(key);
        const active = this.activeWallColumns.has(key);
        const selected = this.selectedColumnKey === key;
        const hasOverride = this.columnOverrides.has(key);
        const cutGround = this.groundCutColumns.has(key);
        const ang = (-over.theta * Math.PI) / 180;
        const ux = { x: Math.cos(ang), y: Math.sin(ang) };
        const uy = { x: -Math.sin(ang), y: Math.cos(ang) };
        const hx = Math.max(3.4, over.b * pxPerM * 0.5);
        const hy = Math.max(3.4, over.h * pyPerM * 0.5);

        if (active) {
          const ori = this.resolveWallOrientationForKey(key, this.ui.wallOrientation.value);
          const sxm = ori === "x" ? 12 : 6;
          const sym = ori === "x" ? 6 : 12;
          ctx.fillStyle = manual ? tk.markWarn : tk.markDanger;
          ctx.fillRect(px - sxm * 0.5, py - sym * 0.5, sxm, sym);
        } else {
          const c1 = { x: px + ux.x * hx + uy.x * hy, y: py + ux.y * hx + uy.y * hy };
          const c2 = { x: px - ux.x * hx + uy.x * hy, y: py - ux.y * hx + uy.y * hy };
          const c3 = { x: px - ux.x * hx - uy.x * hy, y: py - ux.y * hx - uy.y * hy };
          const c4 = { x: px + ux.x * hx - uy.x * hy, y: py + ux.y * hx - uy.y * hy };
          ctx.fillStyle = tk.surface3;
          ctx.beginPath();
          ctx.moveTo(c1.x, c1.y);
          ctx.lineTo(c2.x, c2.y);
          ctx.lineTo(c3.x, c3.y);
          ctx.lineTo(c4.x, c4.y);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = tk.ink;
          ctx.lineWidth = 1.15;
          ctx.stroke();
        }

        if (hasOverride) {
          ctx.strokeStyle = tk.accentActive;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(px - 6.2, py - 6.2, 12.4, 12.4);
        }

        if (selected) {
          ctx.strokeStyle = tk.markWarn;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(px, py, 9.2, 0, Math.PI * 2);
          ctx.stroke();
          selectedGeom = { key, px, py, ux, uy, hx, hy, theta: over.theta };
        }

        if (cutGround) {
          ctx.strokeStyle = tk.markDanger;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(px - 6.2, py - 6.2);
          ctx.lineTo(px + 6.2, py + 6.2);
          ctx.moveTo(px + 6.2, py - 6.2);
          ctx.lineTo(px - 6.2, py + 6.2);
          ctx.stroke();
        }

        this.planHitPoints.push({ key, px, py, ix, iy });
      }
    }

    if (this.planEditMode === "column" && selectedGeom) {
      const g = selectedGeom;
      const ringR = Math.max(22, Math.hypot(g.hx, g.hy) + 13);
      const handleR = 6.3;
      const bx = g.px + g.ux.x * (g.hx + 16);
      const by = g.py + g.ux.y * (g.hx + 16);
      const hxP = g.px - g.uy.x * (g.hy + 16);
      const hyP = g.py - g.uy.y * (g.hy + 16);

      ctx.save();
      ctx.strokeStyle = tk.lineStrong;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(g.px, g.py, ringR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = tk.accentActive;
      ctx.beginPath();
      ctx.moveTo(g.px, g.py);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.fillStyle = tk.accentActive;
      ctx.beginPath();
      ctx.arc(bx, by, handleR, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = tk.markWarn;
      ctx.beginPath();
      ctx.moveTo(g.px, g.py);
      ctx.lineTo(hxP, hyP);
      ctx.stroke();
      ctx.fillStyle = tk.markWarn;
      ctx.beginPath();
      ctx.arc(hxP, hyP, handleR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = tk.ink;
      ctx.fillRect(g.px - 5.5, g.py - 5.5, 11, 11);
      ctx.strokeStyle = tk.surface1;
      ctx.lineWidth = 1;
      ctx.strokeRect(g.px - 5.5, g.py - 5.5, 11, 11);
      ctx.fillStyle = tk.muted;
      ctx.font = monoFont(9 * dprPlan);
      ctx.fillText("Gumball: center=move, blue=W, yellow=H, ring=rotate", g.px + 10, g.py - ringR - 7);
      ctx.restore();

      this.planGumball = {
        key: g.key,
        cx: g.px,
        cy: g.py,
        bx,
        by,
        hx: hxP,
        hy: hyP,
        ringR,
        handleR,
        ux: g.ux,
        uy: g.uy,
        pxPerM,
        pyPerM,
      };
    }

    if (this.ui.useCore.checked) {
      const coreX = clamp(Number.parseFloat(this.ui.coreSizeX.value) || 4, 2, 14);
      const coreY = clamp(Number.parseFloat(this.ui.coreSizeY.value) || 3.2, 2, 14);

      const x1 = mapX(-coreX * 0.5);
      const x2 = mapX(coreX * 0.5);
      const y1 = mapY(coreY * 0.5);
      const y2 = mapY(-coreY * 0.5);

      ctx.strokeStyle = tk.lineStrong;
      ctx.lineWidth = 2;
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

      ctx.fillStyle = tk.muted;
      ctx.fillText("Elevator core", x1 + 6, y1 + 14);
    }

    if (beamMode) {
      const disabled = this.disabledBeams.size;
      const total = this.planBeamHits.length;
      ctx.fillStyle = tk.muted;
      ctx.font = monoFont(9.5 * dprPlan);
      ctx.fillText(`Beams: active ${total - disabled} / disabled ${disabled}`, padL, canvas.height - 10);
    }

    if (this.groundCutColumns.size > 0) {
      ctx.fillStyle = tk.textDanger;
      ctx.font = monoFont(9.5 * dprPlan);
      ctx.fillText(`Columns cut at ground: ${this.groundCutColumns.size}`, canvas.width - 220, canvas.height - 10);
    }
  }

  applyLayerVisibility() {
    this.foundationGroup.visible = this.ui.layerFoundation.checked;
    this.isolationGroup.visible = this.ui.layerFoundation.checked;
    this.frameGroup.visible = this.ui.layerFrame.checked;
    this.wallGroup.visible = this.ui.layerShearWalls.checked;
    this.rebarGroup.visible = this.ui.layerRebar.checked;
    this.slabGroup.visible = this.ui.layerSlabs.checked;
    this.roofGroup.visible = this.ui.layerRoof.checked;
    this.envelopeGroup.visible = this.ui.layerWalls.checked;
    this.windowGroup.visible = this.ui.layerWindows.checked;
    this.balconyGroup.visible = this.ui.layerBalconies.checked;

    // Faz 4: Zemin yüzeyi toggle
    const groundOn = this.ui.layerGround?.checked || false;
    if (this.groundSurface) {
      this.groundSurface.visible = groundOn;
    }
    // Faz 3: Toprak kesiti toggle
    if (this.terrainGroup) {
      this.terrainGroup.visible = groundOn;
    }
    // Zemini kapatınca grid opaklığını azalt
    if (this.dynamicGrid?.material) {
      this.dynamicGrid.material.opacity = groundOn ? 0.40 : 0.92;
    }

    const rebarVisible = this.ui.layerRebar.checked;
    const themeTokens = this.T();
    const mode = this.renderMode || "dark";
    const hiddenLine = mode === "hidden";
    const isArctic = mode === "arctic";
    const isFlat = hiddenLine || isArctic; // Her iki modda da düz yüzey
    const wireframe = isFlat ? false : this.ui.wireframeMode.checked;
    // Faz 1.3: Wireframe modda kenar çizgileri her zaman görünür
    const edgeVisible = hiddenLine ? true : (this.ui.layerEdges.checked || wireframe);

    // --- Faz 5: Mod bazlı base color güncelleme ---
    const colBaseColor = this.getModeBaseColor("column");
    const wallBaseColor = this.getModeBaseColor("wall");

    for (const m of [...this.columns, ...this.beams]) {
      if (!m.failed) {
        m.baseColor.copy(colBaseColor);
      }
      // Faz 1.3: Wireframe modda kolon/kiriş çok düşük opacity
      const baseOpacity = rebarVisible ? 0.40 : 1.0;
      const finalOpacity = wireframe ? 0.06 : (hiddenLine ? Math.min(baseOpacity, 0.72) : baseOpacity);
      m.mesh.material.opacity = finalOpacity;
      m.mesh.material.transparent = true;
      m.mesh.material.depthWrite = !wireframe;
      if ("flatShading" in m.mesh.material) {
        const next = isFlat;
        if (m.mesh.material.flatShading !== next) {
          m.mesh.material.flatShading = next;
          m.mesh.material.needsUpdate = true;
        }
      }
      m.mesh.material.roughness = isFlat ? 0.98 : 0.62;
      m.mesh.material.metalness = isFlat ? 0.0 : 0.07;
      // Hidden/Arctic modda emissive kapalı (hasar hariç — updateElementColors halleder)
      if (isFlat && !m.failed && (m.heat || 0) < 0.05) {
        m.mesh.material.emissive.setRGB(0, 0, 0);
      }
    }

    for (const w of this.walls) {
      if (!w.failed) {
        w.baseColor.copy(wallBaseColor);
      }
      // Faz 1.3: Wireframe modda duvar çok düşük opacity
      const baseOpacity = rebarVisible ? (w.failed ? 0.18 : 0.34) : w.failed ? 0.35 : 0.9;
      const finalOpacity = wireframe ? 0.06 : (hiddenLine ? Math.min(baseOpacity, 0.68) : baseOpacity);
      w.mesh.material.opacity = finalOpacity;
      w.mesh.material.transparent = true;
      w.mesh.material.depthWrite = !wireframe;
      if ("flatShading" in w.mesh.material) {
        const next = isFlat;
        if (w.mesh.material.flatShading !== next) {
          w.mesh.material.flatShading = next;
          w.mesh.material.needsUpdate = true;
        }
      }
      w.mesh.material.roughness = isFlat ? 0.99 : 0.70;
      w.mesh.material.metalness = isFlat ? 0.0 : 0.04;
    }

    // Surface meshes (döşeme, çatı, balkon, vs.)
    // Every non-member surface takes a token grey. Slabs, roof and balconies
    // share the surface tone; isolators and glazing step one rung along the
    // ladder so the assembly still reads without any hue coding.
    const surfaceRoleColor = {
      isolator: themeTokens.surface4,
      window: themeTokens.surface3,
    };
    for (const mesh of this.surfaceMeshes) {
      if (mesh?.material && "wireframe" in mesh.material) {
        // Faz 1.3: Wireframe modda surface mesh'leri neredeyse görünmez yap
        // THREE.js wireframe tessellation çizgilerini gizlemek için yüzeyi silerken
        // sadece edgeLines (EdgesGeometry) ile temiz kenar çizgileri göster
        mesh.material.wireframe = false; // tessellation çizgilerini asla gösterme
        if (wireframe) {
          // Wireframe modu: çok düşük opacity ile hafif yüzey
          if (!mesh.userData._savedOpacity) {
            mesh.userData._savedOpacity = mesh.material.opacity;
            mesh.userData._savedTransparent = mesh.material.transparent;
            mesh.userData._savedDepthWrite = mesh.material.depthWrite;
          }
          mesh.material.opacity = 0.04;
          mesh.material.transparent = true;
          mesh.material.depthWrite = false;
        } else {
          // Normal mod: kaydedilmiş opacity'yi geri yükle
          if (mesh.userData._savedOpacity !== undefined) {
            mesh.material.opacity = mesh.userData._savedOpacity;
            mesh.material.transparent = mesh.userData._savedTransparent;
            mesh.material.depthWrite = mesh.userData._savedDepthWrite;
            delete mesh.userData._savedOpacity;
            delete mesh.userData._savedTransparent;
            delete mesh.userData._savedDepthWrite;
          }
        }
        if ("flatShading" in mesh.material) {
          const next = isFlat;
          if (mesh.material.flatShading !== next) {
            mesh.material.flatShading = next;
            mesh.material.needsUpdate = true;
          }
        }
        if (!wireframe && "roughness" in mesh.material) {
          const baseR = Number.isFinite(mesh.userData?.baseRoughness) ? mesh.userData.baseRoughness : mesh.material.roughness;
          mesh.material.roughness = isFlat ? 0.98 : baseR;
        }
        if (!wireframe && "metalness" in mesh.material) {
          const baseM = Number.isFinite(mesh.userData?.baseMetalness) ? mesh.userData.baseMetalness : mesh.material.metalness;
          mesh.material.metalness = isFlat ? 0.0 : baseM;
        }
        // Mod bazlı surface base renk
        const role = mesh.userData?.stressRole;
        if (mesh.userData?.stressBaseColor && role !== "frame" && role !== "wall") {
          mesh.userData.stressBaseColor.set(surfaceRoleColor[role] || themeTokens.elSurface);
        }
      }
    }

    for (const edge of this.edgeLines) {
      edge.visible = edgeVisible;
      if (edge.material) {
        edge.material.opacity = hiddenLine ? 0.98 : edge.userData?.baseOpacity ?? edge.material.opacity;
        if (edge.material.color) {
          // One ink for every edge in every mode. Hidden-line drawing does
          // not colour-code its linework; the solids carry the difference.
          edge.material.color.set(themeTokens.elEdge);
        }
        // Hidden line modda kenar kalınlığı artırılabilir
        if (hiddenLine && "linewidth" in edge.material) {
          edge.material.linewidth = 2;
        }
      }
    }

    // Grid renkleri mod bazlı
    if (this.dynamicGrid?.material) {
      const gridOpacity = groundOn ? 0.40 : (hiddenLine || isArctic ? 0.30 : mode === "light-theme" ? 0.55 : 0.92);
      this.dynamicGrid.material.opacity = gridOpacity;
    }
  }

  updateQuakeTint() {
    if (!this.quakeTint) {
      return;
    }

    const ag = Math.hypot(this.sim.lastAgX, this.sim.lastAgY) / G;
    const demand = clamp(this.sim.maxDemandRatio / 1.2, 0, 1);
    const collapse = this.sim.globalCollapse ? 0.20 : 0;
    const target = this.sim.running ? clamp(ag * 0.28 + demand * 0.42 + collapse, 0, 0.72) : 0;
    this.sim.tintLevel += (target - this.sim.tintLevel) * (this.sim.running ? 0.08 : 0.14);
    this.quakeTint.style.opacity = clamp(this.sim.tintLevel, 0, 0.72).toFixed(3);
  }

  setStatus(text) {
    this.ui.status.textContent = text;
  }

  showFinalReport() {
    if (!this.ui.reportOverlay || !this.ui.reportBody) {
      return;
    }

    const sf = this.getSafetyFactor();
    const safe = !this.sim.globalCollapse && sf >= 1.0 && this.sim.maxDrift < 0.02;
    const verdict = safe ? "LOWER SIMULATED DEMAND (Preliminary Assessment)" : "HIGHER SIMULATED DEMAND (Preliminary Assessment)";
    const verdictClass = safe ? "verdict-safe" : "verdict-unsafe";
    const roofCm = this.sim.maxRoofDisp * 100;
    const driftPct = this.sim.maxDrift * 100;
    const shearKN = this.sim.maxBaseShear / 1000;
    const ag = this.sim.maxAg;
    const liqText = this.sim.liquefied
      ? `Liquefaction risk active (index=${this.sim.liquefactionIndex.toFixed(2)}, Arias intensity=${this.sim.ariasIntensity.toFixed(2)} m/s)`
      : `Liquefaction not significant (index=${this.sim.liquefactionIndex.toFixed(2)}, Arias intensity=${this.sim.ariasIntensity.toFixed(2)} m/s)`;

    // --- Faz 6: Özet bölümü ---
    let html = `
      <div class="reportSection">
        <div class="reportVerdict ${verdictClass}">${verdict}</div>
        <div class="reportGrid">
          <div class="reportGridItem detailed-number"><span class="rLabel">Safety Factor</span><span class="rValue">${sf.toFixed(2)}</span></div>
          <div class="reportGridItem"><span class="rLabel">Max Roof Displacement</span><span class="rValue">${roofCm.toFixed(2)} cm</span></div>
          <div class="reportGridItem detailed-number"><span class="rLabel">Max Interstory Drift</span><span class="rValue">${driftPct.toFixed(2)}%</span></div>
          <div class="reportGridItem detailed-number"><span class="rLabel">Max Base Shear</span><span class="rValue">${shearKN.toFixed(1)} kN</span></div>
          <div class="reportGridItem detailed-number"><span class="rLabel">Max Ground Acceleration</span><span class="rValue">${ag.toFixed(2)} g</span></div>
          <div class="reportGridItem"><span class="rLabel">Total Damaged Members</span><span class="rValue">${this.sim.failedMembers + this.sim.failedWalls}</span></div>
          <div class="reportGridItem ${this._riskClass("torsion")}"><span class="rLabel">Torsion Risk</span><span class="rValue">${readingMarkup(this.sim.torsionText, withoutReading(this.sim.torsionText))}</span></div>
          <div class="reportGridItem ${this._riskClass("softStory")}"><span class="rLabel">Soft Story</span><span class="rValue">${readingMarkup(this.sim.softStoryText, withoutReading(this.sim.softStoryText))}</span></div>
          <div class="reportGridItem ${this._riskClass("wallRatio")}"><span class="rLabel">Wall Area Ratio</span><span class="rValue">${readingMarkup(this.sim.wallRatioText, wallRatioSummary(this.sim.wallRatioText))}</span></div>
        </div>
        <div class="reportDetails">
          <p><strong>Ground Motion:</strong> ${this.params?.recordModel?.name || "Synthetic"}</p>
          <p><strong>Isolator:</strong> ${this.sim.isolationText} &nbsp;|&nbsp; <strong>Defect Profile:</strong> ${this.sim.defectSummary}</p>
          <p><strong>Weak Direction:</strong> ${readingMarkup(this.sim.weakAxis, withoutReading(this.sim.weakAxis))} &nbsp;|&nbsp; <strong>Primary Cause:</strong> ${this.sim.weakReason}</p>
          <p><strong>Resonance:</strong> ${readingMarkup(this.sim.resonanceText, withoutReading(this.sim.resonanceText))}</p>
          <p><strong>Soil Condition:</strong> ${readingMarkup(liqText, withoutReading(liqText))}</p>
        </div>
      </div>`;

    // --- Faz 6: Kat bazında tablo ---
    const p = this.params;
    const n = p ? (p.basements + p.floors) : 0;
    if (n > 0 && this.sim.storyMaxDrift.length > 0) {
      html += `
      <div class="reportSection">
        <h4 class="reportSectionTitle">Per-Story Performance</h4>
        <table class="storyTable">
          <thead>
            <tr><th>Story</th><th class="detailed-number">Max Drift</th><th>Damage State</th></tr>
          </thead>
          <tbody>`;
      for (let s = n - 1; s >= 0; s--) {
        const storyLabel = s < p.basements ? `B${p.basements - s}` : `${s - p.basements + 1}F`;
        const driftVal = (this.sim.storyMaxDrift[s] || 0) * 100;
        const dmgState = this.sim.storyDamageState[s] || "Elastic";
        const dmgClass = this._getDamageClass(dmgState);
        html += `<tr><td>${storyLabel}</td><td class="detailed-number">${driftVal.toFixed(3)}%</td><td class="${dmgClass}">${dmgState}</td></tr>`;
      }
      html += `</tbody></table></div>`;
    }

    // --- Faz 6: Zaman çizelgesi ---
    const events = this.sim.eventLog || [];
    if (events.length > 0) {
      html += `
      <div class="reportSection">
        <h4 class="reportSectionTitle">Event Timeline</h4>
        <div class="reportTimeline">`;
      for (const ev of events) {
        const sevClass = `tl-${ev.severity || "info"}`;
        html += `
          <div class="timelineEvent ${sevClass}">
            <span class="tlTime">${ev.time.toFixed(1)}s</span>
            <span class="tlDot"></span>
            <span class="tlDesc">${readingMarkup(ev.desc, withoutReading(ev.desc))}</span>
          </div>`;
      }
      html += `</div></div>`;
    } else {
      html += `
      <div class="reportSection">
        <h4 class="reportSectionTitle">Event Timeline</h4>
        <p class="tlEmpty">No significant damage events were observed during the simulation.</p>
      </div>`;
    }

    // --- Depreme dayanıklı yapı tüyoları ---
    {
      const tips = [];
      if (sf < 1.5) tips.push("Increase column sections (min 40x40 cm) or upgrade concrete class to C30+.");
      if (driftPct > 1.0) tips.push("Add more shear walls — they add stiffness especially in the weak direction.");
      if (this.sim.failedMembers > 0) tips.push("Stirrup densification is critical: target 10 cm spacing at beam-column joints.");
      if (p?.basements === 0) tips.push("Adding a basement ties the building to the ground and reduces overturning risk.");
      if (this.sim.liquefied) tips.push("On liquefaction-prone soil consider piles or ground improvement (jet grout, stone columns).");
      if (p?.isolatorType === "none" && sf < 2.0) tips.push("Seismic isolators (LRB/FPS) can cut base shear 40-60% by lengthening the period.");
      if (p?.floors >= 6) tips.push("In 6+ story buildings an elevator core plus perimeter walls balance stiffness.");
      tips.push("Regular, symmetric plan geometry minimizes torsional effects.");
      tips.push("TBDY-2018 Chapter 7: jacketing and FRP wrapping are effective retrofit methods.");

      html += `
      <div class="reportSection reportDetails">
        <h4 class="reportSectionTitle">Earthquake-Resistant Design Tips</h4>`;
      for (const tip of tips) {
        html += `<p>• ${tip}</p>`;
      }
      html += `</div>`;
    }

    // --- Basit/Detaylı toggle ---
    html += `
      <div class="reportToggleRow">
        <button class="switchBtn sm reportToggleBtn" onclick="this.closest('.reportBody').classList.toggle('report-simple')">
          Simple / Detailed
        </button>
        <label><input type="checkbox" data-detailed-numbers-toggle ${this.showDetailedNumbers ? "checked" : ""} /> Show detailed numbers</label>
      </div>`;

    this.ui.reportBody.innerHTML = html;
    this.ui.reportOverlay.classList.remove("hidden");
  }

  /** Faz 6: Hasar durumu CSS sınıfı */
  _getDamageClass(state) {
    switch (state) {
      case "Elastic": return "dmg-elastic";
      case "Limited Damage": return "dmg-limited";
      case "Significant Damage": return "dmg-significant";
      case "Severe Damage": return "dmg-heavy";
      case "Collapse": return "dmg-collapse";
      default: return "dmg-elastic";
    }
  }

  /** Risk level CSS class for report grid items */
  _riskClass(type) {
    if (type === "torsion") {
      const e = this.sim.torsionEccentricity || 0;
      if (e > 0.20) return "risk-high";
      if (e > 0.15) return "risk-medium";
      return "";
    }
    if (type === "softStory") {
      const txt = this.sim.softStoryText || "";
      if (txt.startsWith("Soft story detected:")) return "risk-high";
      if (txt.includes("borderline")) return "risk-medium";
      return "";
    }
    if (type === "wallRatio") {
      const txt = this.sim.wallRatioText || "";
      if (txt.includes("Insufficient")) return "risk-high";
      if (txt.includes("Borderline")) return "risk-medium";
      return "";
    }
    return "";
  }

  hideFinalReport() {
    if (!this.ui.reportOverlay) {
      return;
    }
    this.ui.reportOverlay.classList.add("hidden");
  }

  fitCamera() {
    const p = this.params;
    const sizeX = p.spansX.reduce((a, b) => a + b, 0);
    const sizeY = p.spansY.reduce((a, b) => a + b, 0);
    const sizeH = p.totalStories * p.storyHeight;

    const r = Math.max(sizeX, sizeY, sizeH) + Math.max(sizeX, sizeY) * 0.8 + 8;

    this.camera.position.set(r * 0.95, sizeH * 0.95 + 7, r * 0.95);
    this.controls.target.set(0, this.levelToY(p.basements) + p.floors * p.storyHeight * 0.45, 0);
    this.controls.update();
  }

  onResize() {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;

    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    if (this.researchActive) { this.clock.getDelta(); return; }
    try {

    const frameDt = Math.min(this.clock.getDelta(), 0.05);
    this.visualTime += frameDt;

    if (this.sim.running && !this.sim.paused) {
      this.physicsRemainder += frameDt;
      while (this.physicsRemainder >= LEGACY_STEP && this.sim.running) {
        this.physicsRemainder -= LEGACY_STEP;
        this.simulateStep(LEGACY_STEP);
      }
    }

    this.updateRootRocking(frameDt);
    this.updateMemberTransforms();

    // --- Faz 1: Plastik geçiş flash efekti zamanlayıcı ---
    if (this.sim.plasticFlashTimer > 0) {
      this.sim.plasticFlashTimer -= frameDt;
      if (this.sim.plasticFlashTimer <= 0) {
        this.sim.plasticFlashTimer = 0;
      }
    }

    // --- Faz 3: Hasar popup etiketleri güncelleme ---
    this.updateDamageLabels(frameDt);

    this.updateElementColors();
    this.updateTimers.hud += frameDt;
    this.updateTimers.chart += frameDt;
    this.updateTimers.quake += frameDt;
    this.updateTimers.grid += frameDt;

    if (this.updateTimers.hud >= 1 / 24) {
      this.updateTimers.hud = 0;
      this.updateHUD();
      this.updateLiveOverlay();
    }

    if (this.updateTimers.chart >= 1 / 20) {
      this.updateTimers.chart = 0;
      this.drawCapacityChart();
    }

    this.updateQuakeTint();
    if (this.updateTimers.quake >= 1 / 30) {
      this.updateTimers.quake = 0;
      this.updateQuakeDirectionViz();
    }
    // Faz 2: Grid güncelleme 45Hz → 20Hz (performans iyileştirmesi, ~16.000 vertex)
    if (this.updateTimers.grid >= 1 / 20) {
      this.updateTimers.grid = 0;
      this.updateGroundGridVisual();
      this.updateWaveCrossSection();
      this.updateSlabDeformation();
      this.updateLiquefactionWater(frameDt);
    }

    // Canlı kesit görünümü güncelle (sağ alt canvas)
    this.updateLiveCrossSection(frameDt);

    this.controls.update();
    this.renderer.render(this.scene, this.camera);

    } catch(e) {
      console.error('[ANIMATE ERROR]', e.message, e.stack);
    }
  }
}

window._rcApp = new AfterShock();
const sequenceLab = new SequenceLab(window._rcApp);
document.addEventListener("change", event => {
  if (!event.target.matches("[data-detailed-numbers-toggle]")) return;
  const shown = event.target.checked;
  document.body.classList.toggle("show-detailed-numbers", shown);
  window._rcApp.showDetailedNumbers = shown;
  for (const toggle of document.querySelectorAll("[data-detailed-numbers-toggle]")) toggle.checked = shown;
  window._rcApp.updateHUD();
  window._rcApp.updateLiveOverlay();
});
document.getElementById("sequenceLabBtn").addEventListener("click", () => sequenceLab.open());
if (new URLSearchParams(location.search).get("study") === "1") new SequenceStudy(sequenceLab).open();
