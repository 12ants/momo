import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { simplifyMeshes, optimizeScene, compressModel, exportGLB, measureModel } from "./optimizer.js";
import {
  inspectSkeleton,
  detectRigPreset,
  rigModel,
  rebindRigWeights,
  unrigModel,
  generateProceduralClip,
  recordKeyframeToClip,
  deleteKeyframeFromClip,
  getClipKeyframeTimes,
} from "./rigger.js";

const PRESETS = [
  { id: "matte", label: "Matte", roughness: 0.92, metalness: 0.0, flatShading: false },
  { id: "satin", label: "Satin", roughness: 0.45, metalness: 0.05, flatShading: false },
  { id: "gloss", label: "Gloss", roughness: 0.1, metalness: 0.08, flatShading: false },
  { id: "metal", label: "Metal", roughness: 0.28, metalness: 0.92, flatShading: false },
  { id: "chrome", label: "Chrome", roughness: 0.06, metalness: 1.0, flatShading: false },
  { id: "glass", label: "Glass", roughness: 0.08, metalness: 0.05, opacity: 0.38, transparent: true },
  { id: "neon", label: "Neon", roughness: 0.3, metalness: 0.1, emissiveIntensity: 1.6 },
];

const origTxMap = new WeakMap();
const savedMapMap = new WeakMap();

export function createEditor(ctx) {
  const {
    scene,
    camera,
    controls,
    renderer,
    canvas,
    modelRoot,
    keyLight,
    hemiLight,
    toast,
    nf,
    formatBytes,
    applyWireframe,
    onStatsChange,
    onAnimationsChange,
    onSeekAnimation,
    onResetModel,
  } = ctx;

  /* ------------------------------------------------------------- dom refs */

  const $ = (id) => document.getElementById(id);
  const el = {
    app: $("app"),
    btnEdit: $("btnEdit"),
    editorPanel: $("editorPanel"),
    editorClose: $("editorClose"),
    editedBadge: $("editedBadge"),
    gizmoBar: $("gizmoBar"),
    gizmoButtons: $("gizmoBar")?.querySelectorAll("[data-mode]") || [],
    btnSpace: $("btnSpace"),
    btnSnap: $("btnSnap"),
    btnUndo: $("btnUndo"),
    btnRedo: $("btnRedo"),
    selChip: $("selChip"),
    selName: $("selName"),
    selClear: $("selClear"),
    btnResetAll: $("btnResetAll"),
    btnExportHeader: $("btnExportHeader"),

    tabs: document.querySelectorAll(".ed-tab"),
    panes: document.querySelectorAll(".ed-pane"),

    outliner: $("outlinerList"),
    kitbashBtns: document.querySelectorAll("[data-prim]"),

    txTargetLabel: $("txTargetLabel"),
    posX: $("posX"), posY: $("posY"), posZ: $("posZ"),
    rotX: $("rotX"), rotY: $("rotY"), rotZ: $("rotZ"),
    sclX: $("sclX"), sclY: $("sclY"), sclZ: $("sclZ"),
    btnUniformScale: $("btnUniformScale"),
    btnGround: $("btnGround"),
    btnCenterXZ: $("btnCenterXZ"),
    btnMirrorX: $("btnMirrorX"),
    btnResetTx: $("btnResetTx"),

    matSelect: $("matSelect"),
    matSharedNote: $("matSharedNote"),
    btnIsolateMat: $("btnIsolateMat"),
    presetGrid: $("presetGrid"),
    matColor: $("matColor"),
    matColorHex: $("matColorHex"),
    matUseTex: $("matUseTex"),
    matUseTexWrap: $("matUseTexWrap"),
    matRough: $("matRough"), matRoughVal: $("matRoughVal"),
    matMetal: $("matMetal"), matMetalVal: $("matMetalVal"),
    matOpacity: $("matOpacity"), matOpacityVal: $("matOpacityVal"),
    matEmissive: $("matEmissive"),
    matEmissiveInt: $("matEmissiveInt"), matEmissiveIntVal: $("matEmissiveIntVal"),
    matFlat: $("matFlat"),
    matDouble: $("matDouble"),
    btnApplyMatAll: $("btnApplyMatAll"),

    // Lighting
    litExposure: $("litExposure"), litExposureVal: $("litExposureVal"),
    litEnv: $("litEnv"), litEnvVal: $("litEnvVal"),
    litAngle: $("litAngle"), litAngleVal: $("litAngleVal"),

    // Rig & Animate
    rigStatusBadge: $("rigStatusBadge"),
    rigBoneCount: $("rigBoneCount"),
    rigClipCount: $("rigClipCount"),
    rigShowSkeleton: $("rigShowSkeleton"),
    btnRigResetPose: $("btnRigResetPose"),
    btnUnrig: $("btnUnrig"),
    rigPreset: $("rigPreset"),
    rigSkinMode: $("rigSkinMode"),
    rigSoftness: $("rigSoftness"),
    rigSoftnessVal: $("rigSoftnessVal"),
    btnAutoRig: $("btnAutoRig"),
    btnRebindRig: $("btnRebindRig"),
    boneList: $("boneList"),
    animPreset: $("animPreset"),
    animGenDur: $("animGenDur"),
    animGenDurVal: $("animGenDurVal"),
    animGenInt: $("animGenInt"),
    animGenIntVal: $("animGenIntVal"),
    btnGenAnim: $("btnGenAnim"),
    kfClipSelect: $("kfClipSelect"),
    btnNewClip: $("btnNewClip"),
    btnDelClip: $("btnDelClip"),
    kfTime: $("kfTime"),
    kfTimeVal: $("kfTimeVal"),
    btnKeySel: $("btnKeySel"),
    btnKeyAll: $("btnKeyAll"),
    kfChips: $("kfChips"),

    // Optimize / Simplify / Compress
    cmpTris: $("cmpTris"),
    cmpVerts: $("cmpVerts"),
    cmpMeshes: $("cmpMeshes"),
    cmpSize: $("cmpSize"),
    cmpSavingsBadge: $("cmpSavingsBadge"),

    simpRatio: $("simpRatio"),
    simpRatioVal: $("simpRatioVal"),
    simpPresetBtns: document.querySelectorAll("[data-simp]"),
    simpScope: $("simpScope"),
    btnSimplify: $("btnSimplify"),

    optWeld: $("optWeld"),
    optStrip: $("optStrip"),
    optDedupe: $("optDedupe"),
    optMerge: $("optMerge"),
    optPrune: $("optPrune"),
    btnOptimize: $("btnOptimize"),

    cmpTexSize: $("cmpTexSize"),
    cmpTexFormat: $("cmpTexFormat"),
    cmpTexQuality: $("cmpTexQuality"),
    cmpTexQualityVal: $("cmpTexQualityVal"),
    cmpQuantize: $("cmpQuantize"),
    btnCompress: $("btnCompress"),
    btnMeasureGlb: $("btnMeasureGlb"),
    btnExportGlb: $("btnExportGlb"),
    btnExportGltf: $("btnExportGltf"),
  };

  /* ---------------------------------------------------------------- state */

  const ed = {
    open: window.innerWidth > 1040,
    activeTab: "transform",
    mode: "select", // select | translate | rotate | scale
    space: "local",
    snap: false,
    uniformScale: true,
    isEdited: false,
    currentScene: null,
    currentGltf: null,
    animations: [],
    activeClipIndex: -1,
    entry: null,
    bounds: null,
    origMetrics: null,
    estimatedBytes: null,
    selected: null, // null | Object3D (currentScene or Mesh or Bone)
    activeMaterial: null,
    showSkeleton: true,
    skeletonHelper: null,
    boneHandles: [],
    history: [],
    redoStack: [],
    txStart: null,
    matStart: null,
    addedCounter: 0,
  };

  /* ------------------------------------------------------- three.js tools */

  const transformControls = new TransformControls(camera, canvas);
  transformControls.setSize(0.85);
  const gizmoHelper = transformControls.getHelper();
  gizmoHelper.visible = false;
  scene.add(gizmoHelper);

  const selectionBox = new THREE.BoxHelper(undefined, 0x8b7bff);
  selectionBox.material.depthTest = true;
  selectionBox.material.transparent = true;
  selectionBox.material.opacity = 0.85;
  selectionBox.visible = false;
  scene.add(selectionBox);

  const boneHandlesGroup = new THREE.Group();
  boneHandlesGroup.visible = false;
  scene.add(boneHandlesGroup);

  const jointGeo = new THREE.SphereGeometry(1, 10, 8);
  const jointMatDefault = new THREE.MeshBasicMaterial({
    color: 0x8b7bff,
    depthTest: false,
    transparent: true,
    opacity: 0.88,
  });
  const jointMatRoot = new THREE.MeshBasicMaterial({
    color: 0xffd166,
    depthTest: false,
    transparent: true,
    opacity: 0.94,
  });
  const jointMatSelected = new THREE.MeshBasicMaterial({
    color: 0x59e1d0,
    depthTest: false,
    transparent: true,
    opacity: 1.0,
  });
  const tmpJointPos = new THREE.Vector3();

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  /* -------------------------------------------------------- history / undo */

  function setEdited(flag) {
    ed.isEdited = flag;
    if (el.editedBadge) el.editedBadge.hidden = !flag;
  }

  function updateHistoryUI() {
    if (el.btnUndo) el.btnUndo.disabled = ed.history.length === 0;
    if (el.btnRedo) el.btnRedo.disabled = ed.redoStack.length === 0;
    setEdited(ed.history.length > 0);
  }

  function pushHistory(cmd) {
    ed.history.push(cmd);
    if (ed.history.length > 40) ed.history.shift();
    ed.redoStack.length = 0;
    updateHistoryUI();
  }

  function undo() {
    const cmd = ed.history.pop();
    if (!cmd) return;
    cmd.undo();
    ed.redoStack.push(cmd);
    updateHistoryUI();
    refreshAfterMutation();
    toast(`Undid: ${cmd.label}`);
  }

  function redo() {
    const cmd = ed.redoStack.pop();
    if (!cmd) return;
    cmd.redo();
    ed.history.push(cmd);
    updateHistoryUI();
    refreshAfterMutation();
    toast(`Redid: ${cmd.label}`);
  }

  function refreshAfterMutation() {
    if (!ed.currentScene) return;
    if (ed.selected && !isDescendantOrSame(ed.selected, ed.currentScene)) {
      selectTarget(ed.currentScene, { silent: true });
    }
    syncSelectionVisuals();
    syncTransformInputs();
    renderOutliner();
    populateMaterialSelect();
    syncMaterialInputs();
    rebuildSkeletonOverlay();
    renderRigUI();
    updateCompareCard();
    onStatsChange?.(ed.currentScene, ed.entry, ed.estimatedBytes);
  }

  function isDescendantOrSame(node, root) {
    let cur = node;
    while (cur) {
      if (cur === root) return true;
      cur = cur.parent;
    }
    return false;
  }

  /* ---------------------------------------------------- panel & mode state */

  function setEditorOpen(open) {
    ed.open = open;
    el.app.classList.toggle("editing", open);
    el.btnEdit?.setAttribute("aria-pressed", String(open));
    if (el.gizmoBar) el.gizmoBar.hidden = !open;
    if (!open) {
      gizmoHelper.visible = false;
      selectionBox.visible = false;
      transformControls.detach();
    } else {
      syncSelectionVisuals();
    }
    updateSkeletonOverlayVisibility();
  }

  function setActiveTab(tab) {
    ed.activeTab = tab;
    el.tabs.forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    el.panes.forEach((p) => (p.hidden = p.dataset.pane !== tab));
    updateSkeletonOverlayVisibility();
  }

  function setGizmoMode(mode) {
    ed.mode = mode;
    el.gizmoButtons.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
    if (mode === "select") {
      transformControls.detach();
      gizmoHelper.visible = false;
    } else {
      if (!ed.selected && ed.currentScene) {
        selectTarget(ed.currentScene, { silent: true });
      }
      transformControls.setMode(mode);
      if (ed.selected && ed.open) {
        transformControls.attach(ed.selected);
        gizmoHelper.visible = true;
      }
    }
  }

  function toggleSpace() {
    ed.space = ed.space === "local" ? "world" : "local";
    transformControls.setSpace(ed.space);
    if (el.btnSpace) {
      el.btnSpace.textContent = ed.space === "local" ? "Local" : "World";
      el.btnSpace.setAttribute("aria-pressed", String(ed.space === "world"));
    }
  }

  function toggleSnap() {
    ed.snap = !ed.snap;
    const step = Math.max((ed.bounds?.radius || 1) * 0.1, 0.05);
    transformControls.setTranslationSnap(ed.snap ? step : null);
    transformControls.setRotationSnap(ed.snap ? THREE.MathUtils.degToRad(15) : null);
    transformControls.setScaleSnap(ed.snap ? 0.1 : null);
    el.btnSnap?.setAttribute("aria-pressed", String(ed.snap));
  }

  /* ------------------------------------------------------------ selection */

  function getMeshLabel(obj, fallbackIndex = 1) {
    if (obj === ed.currentScene) return "Whole Model";
    if (obj.name && obj.name.trim()) return obj.name.trim();
    return `Part ${fallbackIndex}`;
  }

  function selectTarget(target, { silent = false } = {}) {
    ed.selected = target;
    syncSelectionVisuals();
    syncTransformInputs();
    renderOutliner();
    populateMaterialSelect();
    syncMaterialInputs();
    renderRigUI();
    updateSkeletonOverlayVisibility();

    if (!silent && target && !ed.open && window.innerWidth <= 1040) {
      setEditorOpen(true);
    }
  }

  function syncSelectionVisuals() {
    if (!ed.open || !ed.selected || !ed.currentScene) {
      transformControls.detach();
      gizmoHelper.visible = false;
      selectionBox.visible = false;
      if (el.selChip) el.selChip.hidden = true;
      syncBoneHandlePositions();
      return;
    }

    if (ed.selected.isBone) {
      selectionBox.visible = false;
    } else {
      selectionBox.setFromObject(ed.selected);
      selectionBox.visible = true;
    }

    if (ed.mode !== "select") {
      transformControls.setMode(ed.mode);
      transformControls.attach(ed.selected);
      gizmoHelper.visible = true;
    } else {
      transformControls.detach();
      gizmoHelper.visible = false;
    }

    if (el.selChip && el.selName) {
      el.selChip.hidden = false;
      el.selName.textContent = getMeshLabel(ed.selected);
    }
    syncBoneHandlePositions();
  }

  /* --------------------------------------------------- TransformControls */

  transformControls.addEventListener("dragging-changed", (e) => {
    controls.enabled = !e.value;
  });

  transformControls.addEventListener("mouseDown", () => {
    const obj = transformControls.object;
    if (!obj) return;
    ed.txStart = {
      obj,
      pos: obj.position.clone(),
      rot: obj.rotation.clone(),
      scale: obj.scale.clone(),
    };
  });

  transformControls.addEventListener("objectChange", () => {
    if (ed.selected && !ed.selected.isBone) selectionBox.update();
    syncBoneHandlePositions();
    syncTransformInputs();
    setEdited(true);
  });

  transformControls.addEventListener("mouseUp", () => {
    const snap = ed.txStart;
    ed.txStart = null;
    if (!snap) return;
    const obj = snap.obj;
    const changed =
      !obj.position.equals(snap.pos) ||
      !obj.rotation.equals(snap.rot) ||
      !obj.scale.equals(snap.scale);
    if (!changed) return;

    const after = {
      pos: obj.position.clone(),
      rot: obj.rotation.clone(),
      scale: obj.scale.clone(),
    };
    pushHistory({
      label: `Transform ${getMeshLabel(obj)}`,
      undo: () => {
        obj.position.copy(snap.pos);
        obj.rotation.copy(snap.rot);
        obj.scale.copy(snap.scale);
      },
      redo: () => {
        obj.position.copy(after.pos);
        obj.rotation.copy(after.rot);
        obj.scale.copy(after.scale);
      },
    });
    updateCompareCard();
  });

  /* ------------------------------------------------ canvas click selection */

  let downPt = null;
  canvas.addEventListener("pointerdown", (e) => {
    downPt = { x: e.clientX, y: e.clientY, button: e.button };
  });

  canvas.addEventListener("pointerup", (e) => {
    if (!downPt || e.button !== 0 || !ed.currentScene || !ed.open) return;
    if (transformControls.dragging || transformControls.axis !== null) return;
    const dist = Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y);
    downPt = null;
    if (dist > 5) return;

    const rect = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    if (boneHandlesGroup.visible && boneHandlesGroup.children.length) {
      const jointHits = raycaster.intersectObjects(boneHandlesGroup.children, false);
      if (jointHits.length > 0 && jointHits[0].object.userData?.bone) {
        selectTarget(jointHits[0].object.userData.bone);
        if (ed.mode === "select") setGizmoMode("rotate");
        return;
      }
    }

    const hits = raycaster.intersectObjects([ed.currentScene], true).filter((h) => h.object.isMesh && h.object.visible);
    if (hits.length > 0) {
      selectTarget(hits[0].object);
    } else {
      selectTarget(ed.currentScene);
    }
  });

  /* -------------------------------------------------------------- outliner */

  function collectMeshes(root) {
    const meshes = [];
    if (!root) return meshes;
    root.traverse((o) => {
      if (o.isMesh) meshes.push(o);
    });
    return meshes;
  }

  function renderOutliner() {
    if (!el.outliner || !ed.currentScene) return;
    const meshes = collectMeshes(ed.currentScene);
    const wholeActive = ed.selected === ed.currentScene;

    let html = `<div class="out-row${wholeActive ? " active" : ""}" data-uuid="${ed.currentScene.uuid}">
      <button class="out-select" data-uuid="${ed.currentScene.uuid}">
        <span class="out-dot root"></span>
        <span class="out-name">Whole Model</span>
        <span class="out-tris">${meshes.length} parts</span>
      </button>
    </div>`;

    html += meshes
      .map((m, idx) => {
        const active = ed.selected === m;
        const tris = m.geometry?.index
          ? Math.round(m.geometry.index.count / 3)
          : Math.round((m.geometry?.attributes?.position?.count || 0) / 3);
        const label = getMeshLabel(m, idx + 1);
        const vis = m.visible;
        const canDup = !m.isSkinnedMesh;
        return `<div class="out-row${active ? " active" : ""}${vis ? "" : " hidden-part"}" data-uuid="${m.uuid}">
          <button class="out-select" data-uuid="${m.uuid}" title="${esc(label)}">
            <span class="out-dot"></span>
            <span class="out-name">${esc(label)}</span>
            <span class="out-tris">${nf.format(tris)}Δ</span>
          </button>
          <div class="out-actions">
            <button class="out-btn" data-act="vis" data-uuid="${m.uuid}" title="${vis ? "Hide" : "Show"}">
              <svg><use href="#${vis ? "i-eye" : "i-eye-off"}" /></svg>
            </button>
            ${canDup ? `<button class="out-btn" data-act="dup" data-uuid="${m.uuid}" title="Duplicate">
              <svg><use href="#i-copy" /></svg>
            </button>` : ""}
            <button class="out-btn danger" data-act="del" data-uuid="${m.uuid}" title="Remove part">
              <svg><use href="#i-trash" /></svg>
            </button>
          </div>
        </div>`;
      })
      .join("");

    el.outliner.innerHTML = html;
  }

  function findByUuid(uuid) {
    if (!ed.currentScene) return null;
    if (ed.currentScene.uuid === uuid) return ed.currentScene;
    return ed.currentScene.getObjectByProperty("uuid", uuid) || null;
  }

  el.outliner?.addEventListener("click", (e) => {
    const actBtn = e.target.closest("[data-act]");
    if (actBtn) {
      const obj = findByUuid(actBtn.dataset.uuid);
      if (!obj) return;
      const act = actBtn.dataset.act;
      if (act === "vis") {
        const prev = obj.visible;
        obj.visible = !prev;
        pushHistory({
          label: `${obj.visible ? "Show" : "Hide"} ${getMeshLabel(obj)}`,
          undo: () => { obj.visible = prev; },
          redo: () => { obj.visible = !prev; },
        });
        refreshAfterMutation();
      } else if (act === "dup" && obj.isMesh && !obj.isSkinnedMesh) {
        duplicateMesh(obj);
      } else if (act === "del" && obj.parent && obj !== ed.currentScene) {
        removePart(obj);
      }
      return;
    }

    const selBtn = e.target.closest(".out-select");
    if (selBtn) {
      const obj = findByUuid(selBtn.dataset.uuid);
      if (obj) selectTarget(obj);
    }
  });

  function duplicateMesh(mesh) {
    const clone = mesh.clone();
    clone.geometry = mesh.geometry.clone();
    clone.material = Array.isArray(mesh.material)
      ? mesh.material.map((m) => m.clone())
      : mesh.material.clone();
    const offset = Math.max((ed.bounds?.radius || 1) * 0.25, 0.05);
    clone.position.x += offset;
    clone.name = `${getMeshLabel(mesh)} Copy`;
    const parent = mesh.parent || ed.currentScene;
    parent.add(clone);

    pushHistory({
      label: `Duplicate ${getMeshLabel(mesh)}`,
      undo: () => { parent.remove(clone); },
      redo: () => { parent.add(clone); },
    });
    selectTarget(clone);
    if (ed.mode === "select") setGizmoMode("translate");
    refreshAfterMutation();
  }

  function removePart(obj) {
    const parent = obj.parent;
    if (!parent) return;
    parent.remove(obj);
    pushHistory({
      label: `Remove ${getMeshLabel(obj)}`,
      undo: () => { parent.add(obj); },
      redo: () => { parent.remove(obj); },
    });
    if (ed.selected === obj) selectTarget(ed.currentScene);
    refreshAfterMutation();
  }

  /* ------------------------------------------------------ kitbash primitives */

  function addPrimitive(kind) {
    if (!ed.currentScene) return;
    const r = Math.max((ed.bounds?.radius || 1) * 0.22, 0.05);
    let geo;
    switch (kind) {
      case "box": geo = new THREE.BoxGeometry(r * 1.4, r * 1.4, r * 1.4); break;
      case "sphere": geo = new THREE.SphereGeometry(r * 0.85, 24, 18); break;
      case "cylinder": geo = new THREE.CylinderGeometry(r * 0.65, r * 0.65, r * 1.6, 24); break;
      case "cone": geo = new THREE.ConeGeometry(r * 0.8, r * 1.6, 24); break;
      case "torus": geo = new THREE.TorusGeometry(r * 0.75, r * 0.24, 16, 36); break;
      default: return;
    }

    const palette = [0x8b7bff, 0x59e1d0, 0xff8a65, 0xffd166, 0x7bdff2];
    const color = palette[ed.addedCounter % palette.length];
    ed.addedCounter++;

    const mat = new THREE.MeshStandardMaterial({
      name: `Added_${kind}_${ed.addedCounter}`,
      color,
      roughness: 0.45,
      metalness: 0.15,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `${kind[0].toUpperCase() + kind.slice(1)} ${ed.addedCounter}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    // Place cleanly beside or atop the model center in modelRoot local space
    const targetParent = ed.currentScene;
    const invMat = new THREE.Matrix4().copy(targetParent.matrixWorld).invert();
    const worldCenter = new THREE.Vector3(
      ed.bounds?.centerX ?? 0,
      (ed.bounds?.centerY ?? 0.5) + r * 0.6,
      (ed.bounds?.centerZ ?? 0) + (ed.bounds?.radius || 1) * 0.65,
    );
    worldCenter.applyMatrix4(invMat);
    mesh.position.copy(worldCenter);

    targetParent.add(mesh);
    applyWireframe();

    pushHistory({
      label: `Add ${mesh.name}`,
      undo: () => { targetParent.remove(mesh); },
      redo: () => { targetParent.add(mesh); },
    });

    selectTarget(mesh);
    if (ed.mode === "select") setGizmoMode("translate");
    refreshAfterMutation();
    toast(`Added ${mesh.name}`);
  }

  el.kitbashBtns.forEach((btn) => {
    btn.addEventListener("click", () => addPrimitive(btn.dataset.prim));
  });

  /* ----------------------------------------------------- numeric transforms */

  function syncTransformInputs() {
    const obj = ed.selected;
    const disabled = !obj;
    [el.posX, el.posY, el.posZ, el.rotX, el.rotY, el.rotZ, el.sclX, el.sclY, el.sclZ].forEach((inp) => {
      if (inp) inp.disabled = disabled;
    });
    if (el.txTargetLabel) {
      el.txTargetLabel.textContent = obj ? getMeshLabel(obj) : "No selection";
    }
    if (!obj) return;

    const step = Number(Math.max((ed.bounds?.radius || 1) * 0.04, 0.005).toFixed(4));
    [el.posX, el.posY, el.posZ].forEach((inp) => { if (inp) inp.step = String(step); });

    const fmt = (n) => Number(n.toFixed(3));
    if (document.activeElement !== el.posX) el.posX.value = fmt(obj.position.x);
    if (document.activeElement !== el.posY) el.posY.value = fmt(obj.position.y);
    if (document.activeElement !== el.posZ) el.posZ.value = fmt(obj.position.z);

    if (document.activeElement !== el.rotX) el.rotX.value = fmt(THREE.MathUtils.radToDeg(obj.rotation.x));
    if (document.activeElement !== el.rotY) el.rotY.value = fmt(THREE.MathUtils.radToDeg(obj.rotation.y));
    if (document.activeElement !== el.rotZ) el.rotZ.value = fmt(THREE.MathUtils.radToDeg(obj.rotation.z));

    if (document.activeElement !== el.sclX) el.sclX.value = fmt(obj.scale.x);
    if (document.activeElement !== el.sclY) el.sclY.value = fmt(obj.scale.y);
    if (document.activeElement !== el.sclZ) el.sclZ.value = fmt(obj.scale.z);
  }

  function wireTransformField(inputs, applyFn) {
    let before = null;
    inputs.forEach((inp) => {
      if (!inp) return;
      inp.addEventListener("focus", () => {
        if (!ed.selected) return;
        before = {
          obj: ed.selected,
          pos: ed.selected.position.clone(),
          rot: ed.selected.rotation.clone(),
          scale: ed.selected.scale.clone(),
        };
      });
      inp.addEventListener("input", () => {
        if (!ed.selected) return;
        applyFn(ed.selected, inp);
        selectionBox.update();
        setEdited(true);
      });
      inp.addEventListener("change", () => {
        if (!before || before.obj !== ed.selected) return;
        const obj = before.obj;
        const snap = before;
        before = null;
        if (obj.position.equals(snap.pos) && obj.rotation.equals(snap.rot) && obj.scale.equals(snap.scale)) return;
        const after = { pos: obj.position.clone(), rot: obj.rotation.clone(), scale: obj.scale.clone() };
        pushHistory({
          label: `Transform ${getMeshLabel(obj)}`,
          undo: () => { obj.position.copy(snap.pos); obj.rotation.copy(snap.rot); obj.scale.copy(snap.scale); },
          redo: () => { obj.position.copy(after.pos); obj.rotation.copy(after.rot); obj.scale.copy(after.scale); },
        });
      });
    });
  }

  wireTransformField([el.posX, el.posY, el.posZ], (obj) => {
    const x = parseFloat(el.posX.value);
    const y = parseFloat(el.posY.value);
    const z = parseFloat(el.posZ.value);
    if (Number.isFinite(x)) obj.position.x = x;
    if (Number.isFinite(y)) obj.position.y = y;
    if (Number.isFinite(z)) obj.position.z = z;
  });

  wireTransformField([el.rotX, el.rotY, el.rotZ], (obj) => {
    const x = parseFloat(el.rotX.value);
    const y = parseFloat(el.rotY.value);
    const z = parseFloat(el.rotZ.value);
    if (Number.isFinite(x)) obj.rotation.x = THREE.MathUtils.degToRad(x);
    if (Number.isFinite(y)) obj.rotation.y = THREE.MathUtils.degToRad(y);
    if (Number.isFinite(z)) obj.rotation.z = THREE.MathUtils.degToRad(z);
  });

  wireTransformField([el.sclX, el.sclY, el.sclZ], (obj, activeInp) => {
    const val = parseFloat(activeInp.value);
    if (!Number.isFinite(val) || Math.abs(val) < 0.001) return;
    if (ed.uniformScale) {
      const prevAxis = activeInp === el.sclX ? obj.scale.x : activeInp === el.sclY ? obj.scale.y : obj.scale.z;
      const ratio = prevAxis !== 0 ? val / prevAxis : 1;
      obj.scale.multiplyScalar(ratio);
      syncTransformInputs();
    } else {
      if (activeInp === el.sclX) obj.scale.x = val;
      if (activeInp === el.sclY) obj.scale.y = val;
      if (activeInp === el.sclZ) obj.scale.z = val;
    }
  });

  el.btnUniformScale?.addEventListener("click", () => {
    ed.uniformScale = !ed.uniformScale;
    el.btnUniformScale.setAttribute("aria-pressed", String(ed.uniformScale));
  });

  el.btnGround?.addEventListener("click", () => {
    const obj = ed.selected || ed.currentScene;
    if (!obj) return;
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj);
    if (!Number.isFinite(box.min.y)) return;
    const prev = obj.position.clone();
    const deltaWorldY = -box.min.y;
    // Convert world Y shift into parent space
    const parentScaleY = obj.parent ? new THREE.Vector3().setFromMatrixScale(obj.parent.matrixWorld).y || 1 : 1;
    obj.position.y += deltaWorldY / parentScaleY;
    const after = obj.position.clone();
    pushHistory({
      label: `Sit ${getMeshLabel(obj)} on ground`,
      undo: () => obj.position.copy(prev),
      redo: () => obj.position.copy(after),
    });
    refreshAfterMutation();
  });

  el.btnCenterXZ?.addEventListener("click", () => {
    const obj = ed.selected || ed.currentScene;
    if (!obj) return;
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj);
    const c = box.getCenter(new THREE.Vector3());
    if (!Number.isFinite(c.x)) return;
    const prev = obj.position.clone();
    const ps = obj.parent ? new THREE.Vector3().setFromMatrixScale(obj.parent.matrixWorld) : new THREE.Vector3(1, 1, 1);
    obj.position.x -= c.x / (ps.x || 1);
    obj.position.z -= c.z / (ps.z || 1);
    const after = obj.position.clone();
    pushHistory({
      label: `Center ${getMeshLabel(obj)}`,
      undo: () => obj.position.copy(prev),
      redo: () => obj.position.copy(after),
    });
    refreshAfterMutation();
  });

  el.btnMirrorX?.addEventListener("click", () => {
    const obj = ed.selected || ed.currentScene;
    if (!obj) return;
    const prev = obj.scale.clone();
    obj.scale.x *= -1;
    // Ensure DoubleSide so mirrored faces stay visible
    obj.traverse((o) => {
      if (o.isMesh && o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => { if (m) { m.side = THREE.DoubleSide; m.needsUpdate = true; } });
      }
    });
    const after = obj.scale.clone();
    pushHistory({
      label: `Mirror X ${getMeshLabel(obj)}`,
      undo: () => obj.scale.copy(prev),
      redo: () => obj.scale.copy(after),
    });
    refreshAfterMutation();
  });

  el.btnResetTx?.addEventListener("click", () => {
    const obj = ed.selected || ed.currentScene;
    if (!obj) return;
    const orig = origTxMap.get(obj);
    if (!orig) return;
    const prev = { pos: obj.position.clone(), rot: obj.rotation.clone(), scale: obj.scale.clone() };
    obj.position.copy(orig.pos);
    obj.rotation.copy(orig.rot);
    obj.scale.copy(orig.scale);
    pushHistory({
      label: `Reset transform ${getMeshLabel(obj)}`,
      undo: () => { obj.position.copy(prev.pos); obj.rotation.copy(prev.rot); obj.scale.copy(prev.scale); },
      redo: () => { obj.position.copy(orig.pos); obj.rotation.copy(orig.rot); obj.scale.copy(orig.scale); },
    });
    refreshAfterMutation();
  });

  /* ------------------------------------------------------- material editor */

  function collectMaterials(root) {
    const map = new Map();
    if (!root) return [];
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        if (!map.has(m.uuid)) map.set(m.uuid, { mat: m, meshes: [] });
        map.get(m.uuid).meshes.push(o);
      }
    });
    return [...map.values()];
  }

  function populateMaterialSelect() {
    if (!el.matSelect || !ed.currentScene) return;
    const entries = collectMaterials(ed.currentScene);
    if (!entries.length) {
      el.matSelect.innerHTML = `<option value="">No materials</option>`;
      ed.activeMaterial = null;
      return;
    }

    // If a mesh is selected, auto-pick its primary material
    if (ed.selected?.isMesh && ed.selected.material) {
      const m = Array.isArray(ed.selected.material) ? ed.selected.material[0] : ed.selected.material;
      if (m) ed.activeMaterial = m;
    }
    if (!ed.activeMaterial || !entries.some((e) => e.mat === ed.activeMaterial)) {
      ed.activeMaterial = entries[0].mat;
    }

    el.matSelect.innerHTML = entries
      .map((e, i) => {
        const name = e.mat.name?.trim() || `Material ${i + 1}`;
        return `<option value="${e.mat.uuid}">${esc(name)} (${e.meshes.length})</option>`;
      })
      .join("");
    el.matSelect.value = ed.activeMaterial.uuid;

    const currentEntry = entries.find((e) => e.mat === ed.activeMaterial);
    const sharedCount = currentEntry ? currentEntry.meshes.length : 1;
    const canIsolate = ed.selected?.isMesh && sharedCount > 1;
    if (el.matSharedNote) {
      el.matSharedNote.hidden = sharedCount <= 1;
      el.matSharedNote.textContent = `Shared by ${sharedCount} parts`;
    }
    if (el.btnIsolateMat) el.btnIsolateMat.hidden = !canIsolate;
  }

  el.matSelect?.addEventListener("change", () => {
    const entries = collectMaterials(ed.currentScene);
    const found = entries.find((e) => e.mat.uuid === el.matSelect.value);
    if (found) {
      ed.activeMaterial = found.mat;
      populateMaterialSelect();
      syncMaterialInputs();
    }
  });

  el.btnIsolateMat?.addEventListener("click", () => {
    const mesh = ed.selected;
    if (!mesh?.isMesh || !ed.activeMaterial) return;
    const oldMat = mesh.material;
    const cloned = ed.activeMaterial.clone();
    cloned.name = `${ed.activeMaterial.name || "Mat"} (${getMeshLabel(mesh)})`;
    if (Array.isArray(mesh.material)) {
      const idx = mesh.material.indexOf(ed.activeMaterial);
      const next = mesh.material.slice();
      if (idx >= 0) next[idx] = cloned;
      mesh.material = next;
    } else {
      mesh.material = cloned;
    }
    ed.activeMaterial = cloned;
    pushHistory({
      label: `Isolate material for ${getMeshLabel(mesh)}`,
      undo: () => { mesh.material = oldMat; ed.activeMaterial = Array.isArray(oldMat) ? oldMat[0] : oldMat; },
      redo: () => { mesh.material = cloned; ed.activeMaterial = cloned; },
    });
    refreshAfterMutation();
  });

  function snapshotMaterial(mat) {
    return {
      color: mat.color ? mat.color.getHex() : null,
      roughness: mat.roughness,
      metalness: mat.metalness,
      opacity: mat.opacity,
      transparent: mat.transparent,
      emissive: mat.emissive ? mat.emissive.getHex() : null,
      emissiveIntensity: mat.emissiveIntensity,
      flatShading: mat.flatShading,
      side: mat.side,
      map: mat.map,
      savedMap: savedMapMap.get(mat),
    };
  }

  function restoreMaterialSnapshot(mat, snap) {
    if (mat.color && snap.color !== null) mat.color.setHex(snap.color);
    if ("roughness" in mat && snap.roughness !== undefined) mat.roughness = snap.roughness;
    if ("metalness" in mat && snap.metalness !== undefined) mat.metalness = snap.metalness;
    mat.opacity = snap.opacity ?? 1;
    mat.transparent = Boolean(snap.transparent);
    if (mat.emissive && snap.emissive !== null) mat.emissive.setHex(snap.emissive);
    if ("emissiveIntensity" in mat && snap.emissiveIntensity !== undefined) mat.emissiveIntensity = snap.emissiveIntensity;
    if ("flatShading" in mat) mat.flatShading = Boolean(snap.flatShading);
    mat.side = snap.side ?? THREE.FrontSide;
    mat.map = snap.map;
    if (snap.savedMap !== undefined) savedMapMap.set(mat, snap.savedMap);
    mat.needsUpdate = true;
  }

  function syncMaterialInputs() {
    const m = ed.activeMaterial;
    const disabled = !m;
    [
      el.matColor, el.matColorHex, el.matUseTex, el.matRough, el.matMetal,
      el.matOpacity, el.matEmissive, el.matEmissiveInt, el.matFlat, el.matDouble,
    ].forEach((inp) => { if (inp) inp.disabled = disabled; });
    if (!m) return;

    const hex = m.color ? `#${m.color.getHexString()}` : "#ffffff";
    if (el.matColor) el.matColor.value = hex;
    if (el.matColorHex && document.activeElement !== el.matColorHex) el.matColorHex.value = hex;

    const hasOrigMap = Boolean(m.map || savedMapMap.get(m));
    if (el.matUseTexWrap) el.matUseTexWrap.hidden = !hasOrigMap;
    if (el.matUseTex) el.matUseTex.checked = Boolean(m.map);

    const rough = m.roughness ?? 0.5;
    if (el.matRough) {
      el.matRough.disabled = !("roughness" in m);
      el.matRough.value = String(rough);
      el.matRoughVal.textContent = Number(rough).toFixed(2);
    }

    const metal = m.metalness ?? 0;
    if (el.matMetal) {
      el.matMetal.disabled = !("metalness" in m);
      el.matMetal.value = String(metal);
      el.matMetalVal.textContent = Number(metal).toFixed(2);
    }

    const op = m.opacity ?? 1;
    if (el.matOpacity) {
      el.matOpacity.value = String(op);
      el.matOpacityVal.textContent = Number(op).toFixed(2);
    }

    const emHex = m.emissive ? `#${m.emissive.getHexString()}` : "#000000";
    if (el.matEmissive) {
      el.matEmissive.disabled = !m.emissive;
      el.matEmissive.value = emHex;
    }
    const emInt = m.emissiveIntensity ?? 1;
    if (el.matEmissiveInt) {
      el.matEmissiveInt.disabled = !("emissiveIntensity" in m);
      el.matEmissiveInt.value = String(emInt);
      el.matEmissiveIntVal.textContent = Number(emInt).toFixed(2);
    }

    if (el.matFlat) {
      el.matFlat.disabled = !("flatShading" in m);
      el.matFlat.checked = Boolean(m.flatShading);
    }
    if (el.matDouble) {
      el.matDouble.checked = m.side === THREE.DoubleSide;
    }
  }

  function wireMaterialControl(input, onApply, label) {
    if (!input) return;
    let startSnap = null;
    const capture = () => {
      if (!ed.activeMaterial || startSnap) return;
      startSnap = { mat: ed.activeMaterial, snap: snapshotMaterial(ed.activeMaterial) };
    };
    input.addEventListener("pointerdown", capture);
    input.addEventListener("focus", capture);
    input.addEventListener("input", () => {
      if (!ed.activeMaterial) return;
      if (!startSnap) capture();
      onApply(ed.activeMaterial);
      setEdited(true);
    });
    input.addEventListener("change", () => {
      if (!ed.activeMaterial) return;
      onApply(ed.activeMaterial);
      if (startSnap && startSnap.mat === ed.activeMaterial) {
        const { mat, snap } = startSnap;
        startSnap = null;
        const afterSnap = snapshotMaterial(mat);
        pushHistory({
          label,
          undo: () => restoreMaterialSnapshot(mat, snap),
          redo: () => restoreMaterialSnapshot(mat, afterSnap),
        });
      }
      syncMaterialInputs();
    });
  }

  wireMaterialControl(el.matColor, (m) => {
    m.color?.set(el.matColor.value);
    if (el.matColorHex) el.matColorHex.value = el.matColor.value;
  }, "Change base color");

  wireMaterialControl(el.matColorHex, (m) => {
    if (/^#[0-9a-f]{6}$/i.test(el.matColorHex.value.trim())) {
      m.color?.set(el.matColorHex.value.trim());
      if (el.matColor) el.matColor.value = el.matColorHex.value.trim();
    }
  }, "Change hex color");

  wireMaterialControl(el.matRough, (m) => {
    const v = parseFloat(el.matRough.value);
    if ("roughness" in m) m.roughness = v;
    if (el.matRoughVal) el.matRoughVal.textContent = v.toFixed(2);
  }, "Adjust roughness");

  wireMaterialControl(el.matMetal, (m) => {
    const v = parseFloat(el.matMetal.value);
    if ("metalness" in m) m.metalness = v;
    if (el.matMetalVal) el.matMetalVal.textContent = v.toFixed(2);
  }, "Adjust metalness");

  wireMaterialControl(el.matOpacity, (m) => {
    const v = parseFloat(el.matOpacity.value);
    m.opacity = v;
    m.transparent = v < 0.999;
    m.needsUpdate = true;
    if (el.matOpacityVal) el.matOpacityVal.textContent = v.toFixed(2);
  }, "Adjust opacity");

  wireMaterialControl(el.matEmissive, (m) => {
    m.emissive?.set(el.matEmissive.value);
  }, "Change emissive color");

  wireMaterialControl(el.matEmissiveInt, (m) => {
    const v = parseFloat(el.matEmissiveInt.value);
    if ("emissiveIntensity" in m) m.emissiveIntensity = v;
    if (el.matEmissiveIntVal) el.matEmissiveIntVal.textContent = v.toFixed(2);
  }, "Adjust emissive intensity");

  wireMaterialControl(el.matFlat, (m) => {
    if ("flatShading" in m) {
      m.flatShading = el.matFlat.checked;
      m.needsUpdate = true;
    }
  }, "Toggle flat shading");

  wireMaterialControl(el.matDouble, (m) => {
    m.side = el.matDouble.checked ? THREE.DoubleSide : THREE.FrontSide;
    m.needsUpdate = true;
  }, "Toggle double-sided");

  wireMaterialControl(el.matUseTex, (m) => {
    if (el.matUseTex.checked) {
      const saved = savedMapMap.get(m);
      if (saved) {
        m.map = saved;
        m.needsUpdate = true;
      }
    } else if (m.map) {
      savedMapMap.set(m, m.map);
      m.map = null;
      m.needsUpdate = true;
    }
  }, "Toggle texture map");

  // Material presets
  if (el.presetGrid) {
    el.presetGrid.innerHTML = PRESETS.map(
      (p) => `<button class="preset-pill" data-preset="${p.id}">${p.label}</button>`,
    ).join("");

    el.presetGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-preset]");
      if (!btn || !ed.activeMaterial) return;
      const preset = PRESETS.find((p) => p.id === btn.dataset.preset);
      if (!preset) return;
      const mat = ed.activeMaterial;
      const prev = snapshotMaterial(mat);

      if ("roughness" in mat && preset.roughness !== undefined) mat.roughness = preset.roughness;
      if ("metalness" in mat && preset.metalness !== undefined) mat.metalness = preset.metalness;
      if ("flatShading" in mat && preset.flatShading !== undefined) mat.flatShading = preset.flatShading;
      if (preset.opacity !== undefined) {
        mat.opacity = preset.opacity;
        mat.transparent = Boolean(preset.transparent);
      } else {
        mat.opacity = 1;
        mat.transparent = false;
      }
      if (preset.emissiveIntensity !== undefined && mat.emissive) {
        if (mat.emissive.getHex() === 0 && mat.color) mat.emissive.copy(mat.color);
        mat.emissiveIntensity = preset.emissiveIntensity;
      } else if ("emissiveIntensity" in mat) {
        mat.emissiveIntensity = 0;
      }
      mat.needsUpdate = true;

      const after = snapshotMaterial(mat);
      pushHistory({
        label: `Preset ${preset.label}`,
        undo: () => restoreMaterialSnapshot(mat, prev),
        redo: () => restoreMaterialSnapshot(mat, after),
      });
      syncMaterialInputs();
    });
  }

  el.btnApplyMatAll?.addEventListener("click", () => {
    if (!ed.activeMaterial || !ed.currentScene) return;
    const prevAssignments = [];
    ed.currentScene.traverse((o) => {
      if (!o.isMesh) return;
      prevAssignments.push({ mesh: o, mat: o.material });
      o.material = ed.activeMaterial;
    });
    pushHistory({
      label: "Apply material to all parts",
      undo: () => { prevAssignments.forEach((a) => (a.mesh.material = a.mat)); },
      redo: () => { prevAssignments.forEach((a) => (a.mesh.material = ed.activeMaterial)); },
    });
    refreshAfterMutation();
    toast("Applied material to all parts");
  });

  /* ------------------------------------------------------ studio lighting */

  el.litExposure?.addEventListener("input", () => {
    const v = parseFloat(el.litExposure.value);
    renderer.toneMappingExposure = v;
    if (el.litExposureVal) el.litExposureVal.textContent = v.toFixed(2);
  });

  el.litEnv?.addEventListener("input", () => {
    const v = parseFloat(el.litEnv.value);
    scene.environmentIntensity = v;
    if (el.litEnvVal) el.litEnvVal.textContent = v.toFixed(2);
  });

  el.litAngle?.addEventListener("input", () => {
    const deg = parseFloat(el.litAngle.value);
    const rad = THREE.MathUtils.degToRad(deg);
    const r = Math.max(ed.bounds?.radius || 2, 0.5);
    keyLight.position.set(Math.cos(rad) * r * 3.2, r * 4.2, Math.sin(rad) * r * 3.2);
    if (el.litAngleVal) el.litAngleVal.textContent = `${Math.round(deg)}°`;
  });

  /* -------------------------------------------- simplify / optimize / compress */

  function updateCompareCard() {
    if (!ed.currentScene || !ed.origMetrics) return;
    const cur = measureModel(ed.currentScene);
    const orig = ed.origMetrics;

    const fmtDelta = (before, after) => {
      if (before === after) return nf.format(after);
      const pct = before > 0 ? Math.round(((after - before) / before) * 100) : 0;
      return `${nf.format(before)} → ${nf.format(after)} (${pct > 0 ? `+${pct}` : pct}%)`;
    };

    if (el.cmpTris) el.cmpTris.textContent = fmtDelta(orig.tris, cur.tris);
    if (el.cmpVerts) el.cmpVerts.textContent = fmtDelta(orig.verts, cur.verts);
    if (el.cmpMeshes) el.cmpMeshes.textContent = fmtDelta(orig.meshes, cur.meshes);

    if (el.cmpSize) {
      if (ed.estimatedBytes !== null) {
        el.cmpSize.textContent = `${formatBytes(orig.bytes)} → ${formatBytes(ed.estimatedBytes)}`;
      } else {
        el.cmpSize.textContent = `${formatBytes(orig.bytes)} (orig)`;
      }
    }

    if (el.cmpSavingsBadge) {
      if (ed.estimatedBytes !== null && orig.bytes > 0) {
        const savedPct = Math.round(((orig.bytes - ed.estimatedBytes) / orig.bytes) * 100);
        el.cmpSavingsBadge.hidden = false;
        el.cmpSavingsBadge.textContent = savedPct >= 0 ? `-${savedPct}% size` : `+${Math.abs(savedPct)}% size`;
        el.cmpSavingsBadge.classList.toggle("positive", savedPct > 0);
      } else {
        el.cmpSavingsBadge.hidden = true;
      }
    }
  }

  el.simpRatio?.addEventListener("input", () => {
    if (el.simpRatioVal) el.simpRatioVal.textContent = `${el.simpRatio.value}%`;
  });

  el.simpPresetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (el.simpRatio) el.simpRatio.value = btn.dataset.simp;
      if (el.simpRatioVal) el.simpRatioVal.textContent = `${btn.dataset.simp}%`;
    });
  });

  el.cmpTexQuality?.addEventListener("input", () => {
    if (el.cmpTexQualityVal) el.cmpTexQualityVal.textContent = `${el.cmpTexQuality.value}%`;
  });

  el.btnSimplify?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    const ratio = (parseFloat(el.simpRatio?.value || "50") || 50) / 100;
    const scope = el.simpScope?.value || "all";
    const meshes =
      scope === "selected" && ed.selected?.isMesh
        ? [ed.selected]
        : collectMeshes(ed.currentScene).filter((m) => m.visible);

    if (!meshes.length) {
      toast("Select a mesh or switch scope to Entire Model.");
      return;
    }

    el.btnSimplify.disabled = true;
    const prevText = el.btnSimplify.textContent;
    el.btnSimplify.textContent = "Simplifying…";
    try {
      const res = await simplifyMeshes(meshes, ratio);
      if (!res.changed.length) {
        toast("Model is already at minimum or cannot be simplified further.");
        return;
      }
      pushHistory({
        label: `Simplify (${Math.round(ratio * 100)}%)`,
        undo: () => { res.changed.forEach((c) => (c.mesh.geometry = c.oldGeo)); },
        redo: () => { res.changed.forEach((c) => (c.mesh.geometry = c.newGeo)); },
      });
      ed.estimatedBytes = null;
      applyWireframe();
      refreshAfterMutation();
      await measureEstimatedSize();
      toast(`Simplified: ${nf.format(res.beforeTris)} → ${nf.format(res.afterTris)} triangles`);
    } catch (err) {
      console.error(err);
      toast(`Simplify failed: ${err?.message || "Unknown error"}`);
    } finally {
      el.btnSimplify.disabled = false;
      el.btnSimplify.textContent = prevText;
    }
  });

  el.btnOptimize?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    el.btnOptimize.disabled = true;
    const prevText = el.btnOptimize.textContent;
    el.btnOptimize.textContent = "Optimizing…";
    try {
      const res = await optimizeScene(ed.currentScene, {
        weldVertices: el.optWeld?.checked ?? true,
        stripUnused: el.optStrip?.checked ?? true,
        dedupeMaterials: el.optDedupe?.checked ?? true,
        mergeStatic: el.optMerge?.checked ?? false,
        pruneHidden: el.optPrune?.checked ?? true,
      });
      if (!res.hasChanges) {
        toast("Geometry and materials are already optimal.");
        return;
      }
      pushHistory({
        label: "Optimize geometry & materials",
        undo: res.undo,
        redo: res.redo,
      });
      ed.estimatedBytes = null;
      applyWireframe();
      refreshAfterMutation();
      await measureEstimatedSize();
      toast(`Optimized: ${nf.format(res.before.verts)} → ${nf.format(res.after.verts)} verts, ${res.before.meshes} → ${res.after.meshes} meshes`);
    } catch (err) {
      console.error(err);
      toast(`Optimize failed: ${err?.message || "Unknown error"}`);
    } finally {
      el.btnOptimize.disabled = false;
      el.btnOptimize.textContent = prevText;
    }
  });

  el.btnCompress?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    el.btnCompress.disabled = true;
    const prevText = el.btnCompress.textContent;
    el.btnCompress.textContent = "Compressing…";
    try {
      const maxDim = parseInt(el.cmpTexSize?.value || "512", 10);
      const texFmt = el.cmpTexFormat?.value || "image/webp";
      const quality = (parseFloat(el.cmpTexQuality?.value || "82") || 82) / 100;
      const quantize = el.cmpQuantize?.checked ?? true;

      const res = await compressModel(ed.currentScene, {
        quantize,
        maxTextureSize: maxDim,
        textureFormat: texFmt,
        textureQuality: quality,
      });

      if (res.hasChanges) {
        pushHistory({
          label: "Compress attributes & textures",
          undo: res.undo,
          redo: res.redo,
        });
      }
      refreshAfterMutation();
      await measureEstimatedSize();
      toast(
        `Compressed ${res.quantizedMeshes} mesh(es) & ${res.compressedTextures} texture(s)` +
          (ed.estimatedBytes ? ` → ${formatBytes(ed.estimatedBytes)}` : ""),
      );
    } catch (err) {
      console.error(err);
      toast(`Compression failed: ${err?.message || "Unknown error"}`);
    } finally {
      el.btnCompress.disabled = false;
      el.btnCompress.textContent = prevText;
    }
  });

  /* ------------------------------------------------------ rig & animation */

  function clearSkeletonOverlay() {
    if (ed.skeletonHelper) {
      scene.remove(ed.skeletonHelper);
      ed.skeletonHelper.dispose?.();
      ed.skeletonHelper = null;
    }
    while (boneHandlesGroup.children.length) {
      boneHandlesGroup.remove(boneHandlesGroup.children[0]);
    }
    ed.boneHandles = [];
    boneHandlesGroup.visible = false;
  }

  function updateSkeletonOverlayVisibility() {
    const info = inspectSkeleton(ed.currentScene);
    const shouldShow =
      Boolean(ed.open && ed.showSkeleton && info.isRigged) &&
      (ed.activeTab === "rig" || info.isCustomRig || Boolean(ed.selected?.isBone));
    if (ed.skeletonHelper) ed.skeletonHelper.visible = shouldShow;
    boneHandlesGroup.visible = shouldShow && ed.boneHandles.length > 0;
  }

  function syncBoneHandlePositions() {
    if (!ed.boneHandles.length || !boneHandlesGroup.visible) return;
    const r = Math.max((ed.bounds?.radius || 1) * 0.022, 0.008);
    for (const h of ed.boneHandles) {
      h.bone.getWorldPosition(tmpJointPos);
      h.mesh.position.copy(tmpJointPos);
      const isSel = ed.selected === h.bone;
      const isRoot = !h.bone.parent || !h.bone.parent.isBone;
      h.mesh.scale.setScalar(isSel ? r * 1.45 : isRoot ? r * 1.18 : r);
      h.mesh.material = isSel ? jointMatSelected : isRoot ? jointMatRoot : jointMatDefault;
    }
  }

  function rebuildSkeletonOverlay() {
    clearSkeletonOverlay();
    if (!ed.currentScene) return;
    const info = inspectSkeleton(ed.currentScene);
    if (!info.isRigged) return;

    const helper = new THREE.SkeletonHelper(ed.currentScene);
    helper.material.depthTest = false;
    helper.material.transparent = true;
    helper.material.opacity = 0.85;
    helper.renderOrder = 998;
    ed.skeletonHelper = helper;
    scene.add(helper);

    for (const bone of info.bones) {
      const m = new THREE.Mesh(jointGeo, jointMatDefault);
      m.renderOrder = 999;
      m.userData.bone = bone;
      boneHandlesGroup.add(m);
      ed.boneHandles.push({ bone, mesh: m });
    }

    updateSkeletonOverlayVisibility();
    syncBoneHandlePositions();
  }

  function renderRigUI() {
    if (!ed.currentScene) return;
    const info = inspectSkeleton(ed.currentScene);
    const clips = ed.animations;

    if (el.rigStatusBadge) {
      el.rigStatusBadge.textContent = info.isRigged
        ? info.isCustomRig
          ? "Custom Rig"
          : "Rigged"
        : "Unrigged";
      el.rigStatusBadge.classList.toggle("positive", info.isRigged);
    }
    if (el.rigBoneCount) el.rigBoneCount.textContent = nf.format(info.bones.length);
    if (el.rigClipCount) el.rigClipCount.textContent = nf.format(clips.length);
    if (el.btnRigResetPose) el.btnRigResetPose.disabled = !info.isRigged;
    if (el.btnUnrig) el.btnUnrig.disabled = !info.isRigged;
    if (el.btnRebindRig) el.btnRebindRig.disabled = !info.isRigged;
    if (el.btnKeyAll) el.btnKeyAll.disabled = !info.isRigged && collectMeshes(ed.currentScene).length === 0;

    if (el.boneList) {
      if (!info.boneTree?.length) {
        el.boneList.innerHTML = `<div class="empty-list compact">No skeleton yet. Run Auto-Rig above.</div>`;
      } else {
        el.boneList.innerHTML = info.boneTree
          .map(({ bone, depth }) => {
            const active = ed.selected === bone;
            const label = bone.name || "Bone";
            return `<div class="out-row bone-row${active ? " active" : ""}" data-bone-uuid="${bone.uuid}">
              <button class="out-select" data-bone-uuid="${bone.uuid}" title="${esc(label)}">
                <span class="bone-indent" style="width:${Math.min(depth, 7) * 9}px"></span>
                <span class="out-dot bone"></span>
                <span class="out-name">${esc(label)}</span>
              </button>
            </div>`;
          })
          .join("");
      }
    }

    if (ed.activeClipIndex >= clips.length) ed.activeClipIndex = clips.length - 1;
    if (ed.activeClipIndex < 0 && clips.length > 0) ed.activeClipIndex = 0;

    if (el.kfClipSelect) {
      if (!clips.length) {
        el.kfClipSelect.innerHTML = `<option value="">No animation clips</option>`;
        el.kfClipSelect.disabled = true;
      } else {
        el.kfClipSelect.disabled = false;
        el.kfClipSelect.innerHTML = clips
          .map((c, idx) => `<option value="${idx}">${esc(c.name || `Clip ${idx + 1}`)} (${c.duration.toFixed(1)}s)</option>`)
          .join("");
        el.kfClipSelect.value = String(ed.activeClipIndex);
      }
    }
    if (el.btnDelClip) el.btnDelClip.disabled = clips.length === 0 || ed.activeClipIndex < 0;

    const activeClip = ed.activeClipIndex >= 0 ? clips[ed.activeClipIndex] : null;
    const maxDur = activeClip ? Math.max(activeClip.duration, 0.5) : 2.0;
    if (el.kfTime) {
      el.kfTime.max = String(maxDur.toFixed(2));
      if (parseFloat(el.kfTime.value) > maxDur) el.kfTime.value = String(maxDur.toFixed(2));
      if (el.kfTimeVal) el.kfTimeVal.textContent = `${parseFloat(el.kfTime.value || "0").toFixed(2)}s`;
    }

    if (el.kfChips) {
      const times = activeClip ? getClipKeyframeTimes(activeClip) : [];
      if (!times.length) {
        el.kfChips.innerHTML = "";
      } else if (times.length > 24) {
        el.kfChips.innerHTML = `<span class="ed-hint">${times.length} keyframes (${activeClip.duration.toFixed(2)}s)</span>`;
      } else {
        el.kfChips.innerHTML = times
          .map(
            (t) => `<span class="kf-chip">
              <button class="kf-chip-jump" data-kft="${t}" title="Jump to ${t.toFixed(2)}s">${t.toFixed(2)}s</button>
              <button class="kf-chip-del" data-kft="${t}" title="Delete keyframe">×</button>
            </span>`,
          )
          .join("");
      }
    }
  }

  function syncAnimationsFromEditor({ selectIndex = ed.activeClipIndex, play = true } = {}) {
    onAnimationsChange?.(ed.animations, { selectIndex, play });
    renderRigUI();
    updateCompareCard();
  }

  el.rigShowSkeleton?.addEventListener("change", () => {
    ed.showSkeleton = el.rigShowSkeleton.checked;
    updateSkeletonOverlayVisibility();
    syncBoneHandlePositions();
  });

  el.rigSoftness?.addEventListener("input", () => {
    if (el.rigSoftnessVal) el.rigSoftnessVal.textContent = Number(el.rigSoftness.value).toFixed(2);
  });

  el.animGenDur?.addEventListener("input", () => {
    if (el.animGenDurVal) el.animGenDurVal.textContent = `${Number(el.animGenDur.value).toFixed(1)}s`;
  });

  el.animGenInt?.addEventListener("input", () => {
    if (el.animGenIntVal) el.animGenIntVal.textContent = `${el.animGenInt.value}%`;
  });

  el.kfTime?.addEventListener("input", () => {
    const t = parseFloat(el.kfTime.value) || 0;
    if (el.kfTimeVal) el.kfTimeVal.textContent = `${t.toFixed(2)}s`;
    if (ed.activeClipIndex >= 0) {
      onSeekAnimation?.(ed.activeClipIndex, t, { pause: true });
    }
  });

  el.boneList?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-bone-uuid]");
    if (!btn || !ed.currentScene) return;
    const bone = findByUuid(btn.dataset.boneUuid);
    if (bone) {
      selectTarget(bone);
      if (ed.mode === "select") setGizmoMode("rotate");
    }
  });

  el.btnAutoRig?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    try {
      const preset = el.rigPreset?.value || "auto";
      const skinMode = el.rigSkinMode?.value || "smooth";
      const softness = parseFloat(el.rigSoftness?.value || "0.6");
      const res = rigModel(ed.currentScene, {
        preset,
        modelName: ed.entry?.name || ed.entry?.file || "",
        skinMode,
        softness,
      });

      pushHistory({
        label: `Auto-Rig (${res.preset})`,
        undo: () => res.undo(),
        redo: () => res.redo(),
      });

      ed.estimatedBytes = null;
      applyWireframe();
      refreshAfterMutation();
      if (res.bones[0]) selectTarget(res.bones[0], { silent: true });
      if (ed.mode === "select") setGizmoMode("rotate");
      await measureEstimatedSize();
      toast(`Rigged (${res.preset}): ${res.bones.length} bones bound to ${res.skinnedMeshes.length} mesh(es)`);
    } catch (err) {
      console.error(err);
      toast(err?.message || "Auto-Rig failed");
    }
  });

  el.btnRebindRig?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    try {
      const skinMode = el.rigSkinMode?.value || "smooth";
      const softness = parseFloat(el.rigSoftness?.value || "0.6");
      const res = rebindRigWeights(ed.currentScene, { skinMode, softness });
      pushHistory({
        label: "Re-bind skin weights",
        undo: () => res.undo(),
        redo: () => res.redo(),
      });
      ed.estimatedBytes = null;
      refreshAfterMutation();
      await measureEstimatedSize();
      toast(`Re-bound skin weights across ${res.count} mesh(es)`);
    } catch (err) {
      toast(err?.message || "Re-bind failed");
    }
  });

  el.btnRigResetPose?.addEventListener("click", () => {
    if (!ed.currentScene) return;
    const info = inspectSkeleton(ed.currentScene);
    if (!info.isRigged) return;

    const prevBones = info.bones.map((b) => ({
      b,
      pos: b.position.clone(),
      quat: b.quaternion.clone(),
      scale: b.scale.clone(),
    }));

    for (const skel of info.skeletons) skel.pose();
    // Restore original rest transforms if stored
    for (const b of info.bones) {
      const orig = origTxMap.get(b);
      if (orig) {
        b.position.copy(orig.pos);
        b.rotation.copy(orig.rot);
        b.scale.copy(orig.scale);
      }
    }

    const nextBones = info.bones.map((b) => ({
      b,
      pos: b.position.clone(),
      quat: b.quaternion.clone(),
      scale: b.scale.clone(),
    }));

    pushHistory({
      label: "Reset skeleton pose",
      undo: () => {
        for (const s of prevBones) {
          s.b.position.copy(s.pos);
          s.b.quaternion.copy(s.quat);
          s.b.scale.copy(s.scale);
        }
      },
      redo: () => {
        for (const s of nextBones) {
          s.b.position.copy(s.pos);
          s.b.quaternion.copy(s.quat);
          s.b.scale.copy(s.scale);
        }
      },
    });
    refreshAfterMutation();
    toast("Skeleton reset to bind pose");
  });

  el.btnUnrig?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    const res = unrigModel(ed.currentScene);
    if (!res) return;
    pushHistory({
      label: "Unrig model",
      undo: () => res.undo(),
      redo: () => res.redo(),
    });
    ed.estimatedBytes = null;
    selectTarget(ed.currentScene, { silent: true });
    applyWireframe();
    refreshAfterMutation();
    await measureEstimatedSize();
    toast("Removed rig and restored static meshes");
  });

  el.btnGenAnim?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    const presetId = el.animPreset?.value || "walk";
    const duration = parseFloat(el.animGenDur?.value || "2.0") || 2.0;
    const intensity = (parseFloat(el.animGenInt?.value || "100") || 100) / 100;

    // Auto-reset bone pose first so generated deltas sit cleanly on bind pose
    const info = inspectSkeleton(ed.currentScene);
    for (const skel of info.skeletons) skel.pose();

    const clip = generateProceduralClip(ed.currentScene, presetId, { duration, intensity });
    const prevClips = ed.animations.slice();
    const prevIdx = ed.activeClipIndex;

    ed.animations = [...ed.animations, clip];
    ed.activeClipIndex = ed.animations.length - 1;
    const nextClips = ed.animations.slice();
    const nextIdx = ed.activeClipIndex;

    pushHistory({
      label: `Generate ${clip.name}`,
      undo: () => {
        ed.animations = prevClips.slice();
        ed.activeClipIndex = prevIdx;
        syncAnimationsFromEditor({ selectIndex: prevIdx, play: prevClips.length > 0 });
      },
      redo: () => {
        ed.animations = nextClips.slice();
        ed.activeClipIndex = nextIdx;
        syncAnimationsFromEditor({ selectIndex: nextIdx, play: true });
      },
    });

    syncAnimationsFromEditor({ selectIndex: ed.activeClipIndex, play: true });
    await measureEstimatedSize();
    toast(`Generated animation: ${clip.name}`);
  });

  el.kfClipSelect?.addEventListener("change", () => {
    const idx = parseInt(el.kfClipSelect.value, 10);
    if (!Number.isFinite(idx)) return;
    ed.activeClipIndex = idx;
    syncAnimationsFromEditor({ selectIndex: idx, play: false });
  });

  el.btnNewClip?.addEventListener("click", () => {
    if (!ed.currentScene) return;
    const dur = parseFloat(el.animGenDur?.value || "2.0") || 2.0;
    const clip = new THREE.AnimationClip(`Custom ${ed.animations.length + 1}`, dur, []);
    const prevClips = ed.animations.slice();
    const prevIdx = ed.activeClipIndex;

    ed.animations = [...ed.animations, clip];
    ed.activeClipIndex = ed.animations.length - 1;
    const nextClips = ed.animations.slice();
    const nextIdx = ed.activeClipIndex;

    pushHistory({
      label: `Create ${clip.name}`,
      undo: () => {
        ed.animations = prevClips.slice();
        ed.activeClipIndex = prevIdx;
        syncAnimationsFromEditor({ selectIndex: prevIdx, play: false });
      },
      redo: () => {
        ed.animations = nextClips.slice();
        ed.activeClipIndex = nextIdx;
        syncAnimationsFromEditor({ selectIndex: nextIdx, play: false });
      },
    });
    syncAnimationsFromEditor({ selectIndex: ed.activeClipIndex, play: false });
    toast(`Created ${clip.name}`);
  });

  el.btnDelClip?.addEventListener("click", () => {
    if (ed.activeClipIndex < 0 || ed.activeClipIndex >= ed.animations.length) return;
    const prevClips = ed.animations.slice();
    const prevIdx = ed.activeClipIndex;
    const removed = ed.animations[prevIdx];

    ed.animations = ed.animations.filter((_, i) => i !== prevIdx);
    ed.activeClipIndex = Math.min(prevIdx, ed.animations.length - 1);
    const nextClips = ed.animations.slice();
    const nextIdx = ed.activeClipIndex;

    pushHistory({
      label: `Delete ${removed.name || "Clip"}`,
      undo: () => {
        ed.animations = prevClips.slice();
        ed.activeClipIndex = prevIdx;
        syncAnimationsFromEditor({ selectIndex: prevIdx, play: false });
      },
      redo: () => {
        ed.animations = nextClips.slice();
        ed.activeClipIndex = nextIdx;
        syncAnimationsFromEditor({ selectIndex: nextIdx, play: false });
      },
    });
    syncAnimationsFromEditor({ selectIndex: ed.activeClipIndex, play: false });
    toast(`Deleted clip ${removed.name || ""}`);
  });

  function recordNodesKeyframe(nodes, label) {
    if (!ed.currentScene || !nodes.length) return;
    if (ed.activeClipIndex < 0 || !ed.animations[ed.activeClipIndex]) {
      const dur = parseFloat(el.animGenDur?.value || "2.0") || 2.0;
      ed.animations = [...ed.animations, new THREE.AnimationClip(`Custom ${ed.animations.length + 1}`, dur, [])];
      ed.activeClipIndex = ed.animations.length - 1;
    }

    const clipIdx = ed.activeClipIndex;
    const oldClip = ed.animations[clipIdx].clone();
    const t = parseFloat(el.kfTime?.value || "0") || 0;
    const updatedClip = recordKeyframeToClip(ed.animations[clipIdx].clone(), ed.currentScene, nodes, t);

    ed.animations = ed.animations.map((c, i) => (i === clipIdx ? updatedClip : c));

    pushHistory({
      label,
      undo: () => {
        ed.animations = ed.animations.map((c, i) => (i === clipIdx ? oldClip : c));
        syncAnimationsFromEditor({ selectIndex: clipIdx, play: false });
      },
      redo: () => {
        ed.animations = ed.animations.map((c, i) => (i === clipIdx ? updatedClip : c));
        syncAnimationsFromEditor({ selectIndex: clipIdx, play: false });
      },
    });

    syncAnimationsFromEditor({ selectIndex: clipIdx, play: false });
    onSeekAnimation?.(clipIdx, t, { pause: true });
    toast(`Keyframed ${nodes.length} node(s) at ${t.toFixed(2)}s`);
  }

  el.btnKeySel?.addEventListener("click", () => {
    if (!ed.currentScene) return;
    const target = ed.selected || ed.currentScene;
    recordNodesKeyframe([target], `Keyframe ${getMeshLabel(target)}`);
  });

  el.btnKeyAll?.addEventListener("click", () => {
    if (!ed.currentScene) return;
    const info = inspectSkeleton(ed.currentScene);
    const nodes = info.isRigged ? info.bones : collectMeshes(ed.currentScene);
    recordNodesKeyframe(nodes, `Keyframe all (${nodes.length})`);
  });

  el.kfChips?.addEventListener("click", (e) => {
    const jump = e.target.closest(".kf-chip-jump");
    if (jump && ed.activeClipIndex >= 0) {
      const t = parseFloat(jump.dataset.kft) || 0;
      if (el.kfTime) el.kfTime.value = String(t.toFixed(2));
      if (el.kfTimeVal) el.kfTimeVal.textContent = `${t.toFixed(2)}s`;
      onSeekAnimation?.(ed.activeClipIndex, t, { pause: true });
      return;
    }
    const del = e.target.closest(".kf-chip-del");
    if (del && ed.activeClipIndex >= 0) {
      const t = parseFloat(del.dataset.kft) || 0;
      const clipIdx = ed.activeClipIndex;
      const oldClip = ed.animations[clipIdx].clone();
      const updatedClip = deleteKeyframeFromClip(ed.animations[clipIdx].clone(), t);
      ed.animations = ed.animations.map((c, i) => (i === clipIdx ? updatedClip : c));

      pushHistory({
        label: `Remove keyframe ${t.toFixed(2)}s`,
        undo: () => {
          ed.animations = ed.animations.map((c, i) => (i === clipIdx ? oldClip : c));
          syncAnimationsFromEditor({ selectIndex: clipIdx, play: false });
        },
        redo: () => {
          ed.animations = ed.animations.map((c, i) => (i === clipIdx ? updatedClip : c));
          syncAnimationsFromEditor({ selectIndex: clipIdx, play: false });
        },
      });
      syncAnimationsFromEditor({ selectIndex: clipIdx, play: false });
    }
  });

  /* -------------------------------------------------------------- measure */

  async function measureEstimatedSize() {
    if (!ed.currentScene) return null;
    try {
      const quantize = el.cmpQuantize?.checked ?? true;
      const { byteLength } = await exportGLB(ed.currentScene, ed.animations, {
        binary: true,
        compress: true,
        quantize,
      });
      ed.estimatedBytes = byteLength;
      updateCompareCard();
      onStatsChange?.(ed.currentScene, ed.entry, ed.estimatedBytes);
      return byteLength;
    } catch {
      return null;
    }
  }

  el.btnMeasureGlb?.addEventListener("click", async () => {
    if (!ed.currentScene) return;
    el.btnMeasureGlb.disabled = true;
    await measureEstimatedSize();
    el.btnMeasureGlb.disabled = false;
    if (ed.estimatedBytes !== null) {
      toast(`Estimated GLB size: ${formatBytes(ed.estimatedBytes)}`);
    }
  });

  /* --------------------------------------------------------------- export */

  async function performExport({ binary = true } = {}) {
    if (!ed.currentScene || !ed.entry) return;
    try {
      const quantize = el.cmpQuantize?.checked ?? true;
      const { blob, byteLength } = await exportGLB(
        ed.currentScene,
        ed.animations,
        { binary, compress: binary, quantize },
      );
      ed.estimatedBytes = binary ? byteLength : ed.estimatedBytes;
      updateCompareCard();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const base = ed.entry.file.replace(/\.(glb|gltf)$/i, "");
      a.href = url;
      a.download = `${base}-edited.${binary ? "glb" : "gltf"}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      toast(`Exported ${a.download} (${formatBytes(byteLength)})`);
    } catch (err) {
      console.error(err);
      toast(`Export failed: ${err?.message || "Unknown error"}`);
    }
  }

  el.btnExportGlb?.addEventListener("click", () => performExport({ binary: true }));
  el.btnExportGltf?.addEventListener("click", () => performExport({ binary: false }));
  el.btnExportHeader?.addEventListener("click", () => performExport({ binary: true }));

  /* -------------------------------------------------------- wire top & tabs */

  el.btnEdit?.addEventListener("click", () => setEditorOpen(!ed.open));
  el.editorClose?.addEventListener("click", () => setEditorOpen(false));

  el.tabs.forEach((t) => {
    t.addEventListener("click", () => setActiveTab(t.dataset.tab));
  });

  el.gizmoButtons.forEach((b) => {
    b.addEventListener("click", () => setGizmoMode(b.dataset.mode));
  });

  el.btnSpace?.addEventListener("click", toggleSpace);
  el.btnSnap?.addEventListener("click", toggleSnap);
  el.btnUndo?.addEventListener("click", undo);
  el.btnRedo?.addEventListener("click", redo);
  el.selClear?.addEventListener("click", () => selectTarget(null));

  el.btnResetAll?.addEventListener("click", () => {
    if (!ed.isEdited && ed.history.length === 0) return;
    onResetModel?.();
    toast("Reset model to original state");
  });

  /* -------------------------------------------------------- lifecycle hook */

  function onModelLoaded({ root, gltf, entry, bounds }) {
    ed.currentScene = root;
    ed.currentGltf = gltf;
    ed.animations = (gltf.animations || []).map((c) => c.clone());
    ed.activeClipIndex = ed.animations.length ? 0 : -1;
    ed.entry = entry;
    ed.bounds = bounds;
    ed.history.length = 0;
    ed.redoStack.length = 0;
    ed.estimatedBytes = null;
    ed.activeMaterial = null;

    // Record original transforms in WeakMap (so GLTFExporter doesn't serialize them)
    root.traverse((o) => {
      origTxMap.set(o, {
        pos: o.position.clone(),
        rot: o.rotation.clone(),
        scale: o.scale.clone(),
      });
    });

    // Suggest best rig template & motion preset based on the loaded asset
    const detected = detectRigPreset(root, entry?.name || entry?.file || "");
    if (el.rigPreset) el.rigPreset.value = "auto";
    if (el.animPreset) {
      const defaultAnim =
        detected === "vehicle" ? "drive" : detected === "avian" ? "flap" : detected === "chain" ? "turntable" : "walk";
      el.animPreset.value = defaultAnim;
    }

    const m = measureModel(root);
    ed.origMetrics = { ...m, bytes: entry?.bytes || 0 };

    // Reset lighting sliders to defaults
    if (el.litExposure) {
      el.litExposure.value = String(renderer.toneMappingExposure);
      el.litExposureVal.textContent = Number(renderer.toneMappingExposure).toFixed(2);
    }
    if (el.litEnv) {
      el.litEnv.value = String(scene.environmentIntensity);
      el.litEnvVal.textContent = Number(scene.environmentIntensity).toFixed(2);
    }

    updateHistoryUI();
    rebuildSkeletonOverlay();
    selectTarget(root, { silent: true });
    renderRigUI();
    updateCompareCard();
  }

  function onFrame() {
    syncBoneHandlePositions();
  }

  function handleKeyDown(e) {
    const tag = document.activeElement?.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
    if (typing) return false;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return true;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
      return true;
    }

    switch (e.key.toLowerCase()) {
      case "e":
        setEditorOpen(!ed.open);
        return true;
      case "1":
        if (ed.open) { setGizmoMode("select"); return true; }
        break;
      case "2":
        if (ed.open) { setGizmoMode("translate"); return true; }
        break;
      case "3":
        if (ed.open) { setGizmoMode("rotate"); return true; }
        break;
      case "4":
        if (ed.open) { setGizmoMode("scale"); return true; }
        break;
      case "delete":
      case "backspace":
        if (ed.open && ed.selected && ed.selected !== ed.currentScene && !ed.selected.isBone) {
          e.preventDefault();
          removePart(ed.selected);
          return true;
        }
        break;
    }
    return false;
  }

  // Initial open state
  setEditorOpen(ed.open);
  setActiveTab("transform");
  setGizmoMode("select");

  return {
    onModelLoaded,
    onFrame,
    handleKeyDown,
    exportGLB: () => performExport({ binary: true }),
    hasEdits: () => ed.isEdited,
    setEditorOpen,
    state: ed,
  };
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
