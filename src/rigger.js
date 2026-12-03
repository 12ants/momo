import * as THREE from "three";

/* ------------------------------------------------------------------ helpers */

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _invRoot = new THREE.Matrix4();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _euler = new THREE.Euler();

export const RIG_PRESETS = [
  { id: "auto", label: "Auto-Detect Best Rig" },
  { id: "humanoid", label: "Humanoid (Biped)" },
  { id: "quadruped", label: "Quadruped (Creature)" },
  { id: "avian", label: "Avian (Wings)" },
  { id: "vehicle", label: "Vehicle (Chassis & Wheels)" },
  { id: "chain", label: "Spine / Multi-Joint Chain" },
];

export const ANIM_PRESETS = [
  { id: "idle", label: "Idle / Breathe" },
  { id: "walk", label: "Walk Cycle" },
  { id: "run", label: "Run / Sprint" },
  { id: "wave", label: "Wave Hello" },
  { id: "jump", label: "Jump / Hop" },
  { id: "dance", label: "Dance Groove" },
  { id: "flap", label: "Wing Flap / Fly" },
  { id: "drive", label: "Wheel Drive & Bounce" },
  { id: "turntable", label: "Turntable / Hover" },
];

/**
 * Compute bounding box of all visible meshes in `root`-local coordinate space.
 */
export function computeRootLocalBounds(root) {
  root.updateMatrixWorld(true);
  _invRoot.copy(root.matrixWorld).invert();

  const box = new THREE.Box3();
  const samplePoints = [];

  root.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
    _mat.multiplyMatrices(_invRoot, o.matrixWorld);
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / 1200));
    for (let i = 0; i < pos.count; i += step) {
      _v0.fromBufferAttribute(pos, i).applyMatrix4(_mat);
      box.expandByPoint(_v0);
      samplePoints.push(_v0.clone());
    }
  });

  if (box.isEmpty()) {
    box.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
  }

  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  return { box, size, center, samplePoints };
}

function estimateHorizontalSpanAtHeight(samplePoints, minY, maxY, yFracLow, yFracHigh, axis = "x") {
  const h = Math.max(maxY - minY, 1e-4);
  const lo = minY + h * yFracLow;
  const hi = minY + h * yFracHigh;
  let minVal = Infinity;
  let maxVal = -Infinity;
  let count = 0;
  for (const p of samplePoints) {
    if (p.y >= lo && p.y <= hi) {
      const v = p[axis];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
      count++;
    }
  }
  return count > 0 ? { min: minVal, max: maxVal, span: maxVal - minVal, center: (minVal + maxVal) * 0.5 } : null;
}

/**
 * Guess best rig template based on mesh aspect ratios and naming hints.
 */
export function detectRigPreset(root, modelName = "") {
  const hint = `${modelName} ${root.name || ""}`.toLowerCase();
  if (/(gun|rifle|g36|thompson|smg|weapon|sword|axe|tv|crt|prop)/i.test(hint)) return "chain";
  if (/(car|bus|van|rv|winnebago|saab|golf|truck|cart|vehicle|wheel)/i.test(hint)) return "vehicle";
  if (/(bird|eagle|hawk|owl|wing|bat|dragon)/i.test(hint)) return "avian";
  if (/(pig|dog|cat|horse|wolf|cow|bear|quad)/i.test(hint)) return "quadruped";
  if (/(kermit|man|character|suit|npc|human|person|hero|robot|guy)/i.test(hint)) return "humanoid";

  const { size } = computeRootLocalBounds(root);
  const maxHoriz = Math.max(size.x, size.z);
  const minHoriz = Math.max(Math.min(size.x, size.z), 1e-4);
  const aspectHoriz = maxHoriz / minHoriz;

  if (size.x > size.y * 1.45 && size.x > size.z * 1.35) return "avian";
  if (size.y >= maxHoriz * 1.15) return "humanoid";
  if (aspectHoriz > 3.0) return "chain";
  if (maxHoriz > size.y * 1.35 && aspectHoriz > 1.4) return "vehicle";
  return "chain";
}

/* ----------------------------------------------------- skeleton inspection */

function classifyBoneRole(name) {
  const n = (name || "").toLowerCase();
  const isLeft =
    /(^|[^a-z])(l|left)([^a-z]|$)|\.l($|_)|\bl_/i.test(n) ||
    /(^|[._-])l(?=[a-z])/.test(n) ||
    n.includes("left");
  const isRight =
    /(^|[^a-z])(r|right)([^a-z]|$)|\.r($|_)|\br_/i.test(n) ||
    /(^|[._-])r(?=[a-z])/.test(n) ||
    n.includes("right");
  const side = isLeft && !isRight ? "L" : isRight && !isLeft ? "R" : null;

  if (/wheel/.test(n)) {
    const front = /fl|fr|front/.test(n);
    const rear = /rl|rr|rear|back/.test(n);
    if (side === "L" && front) return "wheelFL";
    if (side === "R" && front) return "wheelFR";
    if (side === "L" && rear) return "wheelRL";
    if (side === "R" && rear) return "wheelRR";
    return "wheel";
  }
  if (/chassis/.test(n)) return "chassis";
  if (/hips|pelvis|lowerbody|root/.test(n) && !/rootjoint/.test(n)) return "hips";
  if (/upperchest|chest|spine2/.test(n)) return "chest";
  if (/spine|middlebody|torso|body/.test(n)) return "spine";
  if (/neck/.test(n)) return "neck";
  if (/head/.test(n) && !/end/.test(n)) return "head";
  if (/tail/.test(n)) return "tail";
  if (/wing/.test(n)) {
    if (side === "L") return /tip|outer|b3|b4/.test(n) ? "wingTipL" : "wingL";
    if (side === "R") return /tip|outer|b3|b4/.test(n) ? "wingTipR" : "wingR";
  }
  if (/shoulder|clavicle/.test(n)) return side === "L" ? "shoulderL" : side === "R" ? "shoulderR" : null;
  if (/forearm|lowerarm|elbow/.test(n)) return side === "L" ? "foreArmL" : side === "R" ? "foreArmR" : null;
  if (/upperarm|arm/.test(n) && !/hand|finger/.test(n)) return side === "L" ? "upperArmL" : side === "R" ? "upperArmR" : null;
  if (/hand/.test(n) && !/finger/.test(n)) return side === "L" ? "handL" : side === "R" ? "handR" : null;
  if (/upperleg|upleg|thigh|hip_/.test(n) && side) return side === "L" ? "thighL" : "thighR";
  if (/shin|calf|lowerleg|leg/.test(n) && side && !/(upperleg|upleg)/.test(n)) return side === "L" ? "shinL" : "shinR";
  if (/foot|ankle/.test(n) && side) return side === "L" ? "footL" : "footR";
  if (/b[12]\.l/.test(n)) return "wingL";
  if (/b[34]\.l/.test(n)) return "wingTipL";
  if (/b[12]\.r/.test(n)) return "wingR";
  if (/b[34]\.r/.test(n)) return "wingTipR";
  if (/joint/.test(n)) return "chain";
  return null;
}

/**
 * Inspect existing skeleton, bones, and skinned meshes inside `root`.
 */
export function inspectSkeleton(root) {
  const bones = [];
  const boneSet = new Set();
  const skinnedMeshes = [];
  const skeletons = new Set();

  if (!root) {
    return { isRigged: false, bones: [], rootBones: [], skinnedMeshes: [], skeletons: [], roleMap: new Map(), isCustomRig: false };
  }

  root.traverse((o) => {
    if (o.isBone && !boneSet.has(o)) {
      boneSet.add(o);
      bones.push(o);
    }
    if (o.isSkinnedMesh) {
      skinnedMeshes.push(o);
      if (o.skeleton) {
        skeletons.add(o.skeleton);
        for (const b of o.skeleton.bones) {
          if (b && !boneSet.has(b)) {
            boneSet.add(b);
            bones.push(b);
          }
        }
      }
    }
  });

  const rootBones = bones.filter((b) => !b.parent || !b.parent.isBone);

  // Build ordered depth list from rootBones
  const ordered = [];
  const visited = new Set();
  const walk = (node, depth) => {
    if (visited.has(node)) return;
    visited.add(node);
    if (node.isBone) ordered.push({ bone: node, depth });
    for (const c of node.children) walk(c, node.isBone ? depth + 1 : depth);
  };
  for (const rb of rootBones) walk(rb, 0);
  for (const b of bones) {
    if (!visited.has(b)) ordered.push({ bone: b, depth: 0 });
  }

  const roleMap = new Map();
  for (const { bone } of ordered) {
    const role = bone.userData?.rigRole || classifyBoneRole(bone.name);
    if (role && !roleMap.has(role)) roleMap.set(role, bone);
  }

  const isCustomRig = ordered.some(({ bone }) => Boolean(bone.userData?.mvRigBone));

  return {
    isRigged: bones.length > 0,
    bones: ordered.map((x) => x.bone),
    boneTree: ordered,
    rootBones,
    skinnedMeshes,
    skeletons: [...skeletons],
    roleMap,
    isCustomRig,
  };
}

/* ----------------------------------------------------- bone blueprint build */

function createBoneSpec(name, role, worldPosInRoot, parentSpec = null, side = null) {
  return { name, role, pos: worldPosInRoot.clone(), parent: parentSpec, side };
}

function buildRigBlueprint(root, presetId = "humanoid") {
  const { box, size, center, samplePoints } = computeRootLocalBounds(root);
  const minY = box.min.y;
  const maxY = box.max.y;
  const h = Math.max(size.y, 0.05);
  const w = Math.max(size.x, 0.05);
  const d = Math.max(size.z, 0.05);
  const cx = center.x;
  const cz = center.z;

  const yAt = (frac) => minY + h * frac;
  const specs = [];
  const add = (name, role, x, y, z, parent = null, side = null) => {
    const s = createBoneSpec(name, role, new THREE.Vector3(x, y, z), parent, side);
    specs.push(s);
    return s;
  };

  if (presetId === "humanoid") {
    const chestSpan = estimateHorizontalSpanAtHeight(samplePoints, minY, maxY, 0.68, 0.84, "x");
    const hipSpan = estimateHorizontalSpanAtHeight(samplePoints, minY, maxY, 0.4, 0.52, "x");
    const armReach = chestSpan ? Math.max(chestSpan.span * 0.45, w * 0.36) : w * 0.4;
    const shoulderX = Math.min(w * 0.16, armReach * 0.36);
    const elbowX = shoulderX + (armReach - shoulderX) * 0.52;
    const handX = Math.max(elbowX + 0.02, armReach * 0.94);
    const hipX = hipSpan ? Math.min(hipSpan.span * 0.22, w * 0.14) : w * 0.1;

    // Detect if arms are A-pose (angled down) or T-pose
    const outerArmSpan = estimateHorizontalSpanAtHeight(samplePoints, minY, maxY, 0.45, 0.65, "x");
    const aPose = outerArmSpan && outerArmSpan.span > (chestSpan?.span || 0) * 0.85 && outerArmSpan.span > w * 0.55;
    const elbowY = aPose ? yAt(0.66) : yAt(0.77);
    const handY = aPose ? yAt(0.51) : yAt(0.76);

    const hips = add("Rig_Hips", "hips", cx, yAt(0.47), cz, null);
    const spine = add("Rig_Spine", "spine", cx, yAt(0.58), cz, hips);
    const chest = add("Rig_Chest", "chest", cx, yAt(0.73), cz, spine);
    const neck = add("Rig_Neck", "neck", cx, yAt(0.84), cz, chest);
    add("Rig_Head", "head", cx, yAt(0.93), cz, neck);

    const shL = add("Rig_Shoulder_L", "shoulderL", cx + shoulderX * 0.5, yAt(0.79), cz, chest, "L");
    const uaL = add("Rig_UpperArm_L", "upperArmL", cx + shoulderX, yAt(0.78), cz, shL, "L");
    const faL = add("Rig_ForeArm_L", "foreArmL", cx + elbowX, elbowY, cz, uaL, "L");
    add("Rig_Hand_L", "handL", cx + handX, handY, cz, faL, "L");

    const shR = add("Rig_Shoulder_R", "shoulderR", cx - shoulderX * 0.5, yAt(0.79), cz, chest, "R");
    const uaR = add("Rig_UpperArm_R", "upperArmR", cx - shoulderX, yAt(0.78), cz, shR, "R");
    const faR = add("Rig_ForeArm_R", "foreArmR", cx - elbowX, elbowY, cz, uaR, "R");
    add("Rig_Hand_R", "handR", cx - handX, handY, cz, faR, "R");

    const thL = add("Rig_Thigh_L", "thighL", cx + hipX, yAt(0.45), cz, hips, "L");
    const snL = add("Rig_Shin_L", "shinL", cx + hipX, yAt(0.24), cz, thL, "L");
    add("Rig_Foot_L", "footL", cx + hipX, yAt(0.05), cz + d * 0.08, snL, "L");

    const thR = add("Rig_Thigh_R", "thighR", cx - hipX, yAt(0.45), cz, hips, "R");
    const snR = add("Rig_Shin_R", "shinR", cx - hipX, yAt(0.24), cz, thR, "R");
    add("Rig_Foot_R", "footR", cx - hipX, yAt(0.05), cz + d * 0.08, snR, "R");
    return specs;
  }

  if (presetId === "quadruped") {
    const forwardZ = d >= w;
    const len = forwardZ ? d : w;
    const side = forwardZ ? w : d;
    const pt = (along, yFrac, lat) =>
      forwardZ
        ? [cx + lat * side, yAt(yFrac), box.min.z + len * along]
        : [box.min.x + len * along, yAt(yFrac), cz + lat * side];

    const pelvis = add("Rig_Hips", "hips", ...pt(0.28, 0.55, 0), null);
    const spine = add("Rig_Spine", "spine", ...pt(0.5, 0.58, 0), pelvis);
    const chest = add("Rig_Chest", "chest", ...pt(0.72, 0.6, 0), spine);
    const neck = add("Rig_Neck", "neck", ...pt(0.84, 0.72, 0), chest);
    add("Rig_Head", "head", ...pt(0.93, 0.78, 0), neck);

    const tail = add("Rig_Tail", "tail", ...pt(0.14, 0.58, 0), pelvis);
    add("Rig_TailTip", "tailTip", ...pt(0.03, 0.56, 0), tail);

    const flUpper = add("Rig_FrontLeg_L", "upperArmL", ...pt(0.72, 0.45, 0.24), chest, "L");
    add("Rig_FrontFoot_L", "foreArmL", ...pt(0.72, 0.08, 0.24), flUpper, "L");
    const frUpper = add("Rig_FrontLeg_R", "upperArmR", ...pt(0.72, 0.45, -0.24), chest, "R");
    add("Rig_FrontFoot_R", "foreArmR", ...pt(0.72, 0.08, -0.24), frUpper, "R");

    const hlUpper = add("Rig_HindLeg_L", "thighL", ...pt(0.28, 0.45, 0.24), pelvis, "L");
    add("Rig_HindFoot_L", "shinL", ...pt(0.28, 0.08, 0.24), hlUpper, "L");
    const hrUpper = add("Rig_HindLeg_R", "thighR", ...pt(0.28, 0.45, -0.24), pelvis, "R");
    add("Rig_HindFoot_R", "shinR", ...pt(0.28, 0.08, -0.24), hrUpper, "R");
    return specs;
  }

  if (presetId === "avian") {
    const body = add("Rig_Body", "spine", cx, yAt(0.52), cz, null);
    const neck = add("Rig_Neck", "neck", cx, yAt(0.65), cz + d * 0.22, body);
    add("Rig_Head", "head", cx, yAt(0.76), cz + d * 0.4, neck);
    add("Rig_Tail", "tail", cx, yAt(0.5), cz - d * 0.42, body);

    const wl1 = add("Rig_WingRoot_L", "wingL", cx + w * 0.12, yAt(0.56), cz, body, "L");
    const wl2 = add("Rig_WingMid_L", "wingMidL", cx + w * 0.3, yAt(0.58), cz - d * 0.04, wl1, "L");
    add("Rig_WingTip_L", "wingTipL", cx + w * 0.47, yAt(0.56), cz - d * 0.1, wl2, "L");

    const wr1 = add("Rig_WingRoot_R", "wingR", cx - w * 0.12, yAt(0.56), cz, body, "R");
    const wr2 = add("Rig_WingMid_R", "wingMidR", cx - w * 0.3, yAt(0.58), cz - d * 0.04, wr1, "R");
    add("Rig_WingTip_R", "wingTipR", cx - w * 0.47, yAt(0.56), cz - d * 0.1, wr2, "R");
    return specs;
  }

  if (presetId === "vehicle") {
    const forwardZ = d >= w;
    const wheelY = minY + Math.min(h * 0.22, Math.max(w, d) * 0.14);
    const chassis = add("Rig_Chassis", "chassis", cx, wheelY, cz, null);
    add("Rig_Body", "spine", cx, yAt(0.58), cz, chassis);

    if (forwardZ) {
      const lx = box.min.x + w * 0.14;
      const rx = box.max.x - w * 0.14;
      const fz = box.max.z - d * 0.2;
      const rz = box.min.z + d * 0.2;
      add("Rig_Wheel_FL", "wheelFL", rx, wheelY, fz, chassis, "L");
      add("Rig_Wheel_FR", "wheelFR", lx, wheelY, fz, chassis, "R");
      add("Rig_Wheel_RL", "wheelRL", rx, wheelY, rz, chassis, "L");
      add("Rig_Wheel_RR", "wheelRR", lx, wheelY, rz, chassis, "R");
    } else {
      const lz = box.min.z + d * 0.14;
      const rz = box.max.z - d * 0.14;
      const fx = box.max.x - w * 0.2;
      const rx = box.min.x + w * 0.2;
      add("Rig_Wheel_FL", "wheelFL", fx, wheelY, lz, chassis, "L");
      add("Rig_Wheel_FR", "wheelFR", fx, wheelY, rz, chassis, "R");
      add("Rig_Wheel_RL", "wheelRL", rx, wheelY, lz, chassis, "L");
      add("Rig_Wheel_RR", "wheelRR", rx, wheelY, rz, chassis, "R");
    }
    return specs;
  }

  // Default: Multi-joint Spine / Chain along longest axis
  const axis = h >= w && h >= d ? "y" : w >= d ? "x" : "z";
  const count = 5;
  let parent = null;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const p = new THREE.Vector3(
      axis === "x" ? THREE.MathUtils.lerp(box.min.x + w * 0.08, box.max.x - w * 0.08, t) : cx,
      axis === "y" ? THREE.MathUtils.lerp(minY + h * 0.08, maxY - h * 0.08, t) : center.y,
      axis === "z" ? THREE.MathUtils.lerp(box.min.z + d * 0.08, box.max.z - d * 0.08, t) : cz,
    );
    const role = i === 0 ? "hips" : i === count - 1 ? "head" : i === 2 ? "spine" : "chain";
    parent = add(`Rig_Joint_${i + 1}`, role, p.x, p.y, p.z, parent);
  }
  return specs;
}

/* ----------------------------------------------------- skin weight binding */

function distPointToSegmentSq(p, a, b) {
  _v1.subVectors(b, a);
  const lenSq = _v1.lengthSq();
  if (lenSq < 1e-8) return p.distanceToSquared(a);
  const t = THREE.MathUtils.clamp(_v2.subVectors(p, a).dot(_v1) / lenSq, 0, 1);
  _v2.copy(a).addScaledVector(_v1, t);
  return p.distanceToSquared(_v2);
}

/**
 * Compute skinIndex & skinWeight for a mesh's geometry relative to `bones` in `root`-local space.
 */
function assignSkinWeightsToGeometry(geometry, meshMatrixInRoot, bones, boneSegments, options = {}) {
  const { skinMode = "smooth", softness = 0.6, rootCenterX = 0, mirrorDeadzone = 0.01 } = options;
  const posAttr = geometry.attributes.position;
  const vCount = posAttr.count;

  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  const power = THREE.MathUtils.lerp(6.5, 2.0, THREE.MathUtils.clamp(softness, 0, 1));
  const vPos = new THREE.Vector3();

  // Pre-allocate top-4 slots
  const topIdx = [0, 0, 0, 0];
  const topW = [0, 0, 0, 0];

  for (let i = 0; i < vCount; i++) {
    vPos.fromBufferAttribute(posAttr, i).applyMatrix4(meshMatrixInRoot);

    if (skinMode === "rigid") {
      let bestBone = 0;
      let bestDistSq = Infinity;
      for (let b = 0; b < boneSegments.length; b++) {
        const seg = boneSegments[b];
        let d2 = distPointToSegmentSq(vPos, seg.start, seg.end);
        // Respect L/R side symmetry if vertex clearly lies on opposite side
        if (seg.side === "L" && vPos.x < rootCenterX - mirrorDeadzone) d2 *= 6.0;
        else if (seg.side === "R" && vPos.x > rootCenterX + mirrorDeadzone) d2 *= 6.0;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestBone = b;
        }
      }
      skinIndices[i * 4 + 0] = bestBone;
      skinWeights[i * 4 + 0] = 1;
      continue;
    }

    topIdx[0] = topIdx[1] = topIdx[2] = topIdx[3] = 0;
    topW[0] = topW[1] = topW[2] = topW[3] = 0;

    for (let b = 0; b < boneSegments.length; b++) {
      const seg = boneSegments[b];
      let d2 = distPointToSegmentSq(vPos, seg.start, seg.end);
      if (seg.side === "L" && vPos.x < rootCenterX - mirrorDeadzone) d2 *= 9.0;
      else if (seg.side === "R" && vPos.x > rootCenterX + mirrorDeadzone) d2 *= 9.0;

      const dist = Math.sqrt(d2) + 0.004;
      const w = 1 / Math.pow(dist, power);

      // Insert into top 4 descending
      if (w > topW[3]) {
        let posSlot = 3;
        while (posSlot > 0 && w > topW[posSlot - 1]) {
          topW[posSlot] = topW[posSlot - 1];
          topIdx[posSlot] = topIdx[posSlot - 1];
          posSlot--;
        }
        topW[posSlot] = w;
        topIdx[posSlot] = b;
      }
    }

    const sum = topW[0] + topW[1] + topW[2] + topW[3];
    if (sum > 0) {
      const invSum = 1 / sum;
      for (let k = 0; k < 4; k++) {
        skinIndices[i * 4 + k] = topIdx[k];
        skinWeights[i * 4 + k] = topW[k] * invSum;
      }
    } else {
      skinIndices[i * 4 + 0] = 0;
      skinWeights[i * 4 + 0] = 1;
    }
  }

  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));
}

function buildBoneSegmentsInRoot(root, bones) {
  root.updateMatrixWorld(true);
  _invRoot.copy(root.matrixWorld).invert();

  const worldPositions = bones.map((b) => {
    const p = new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
    return p.applyMatrix4(_invRoot);
  });

  return bones.map((b, idx) => {
    const start = worldPositions[idx];
    const firstChildBone = b.children.find((c) => c.isBone);
    let end = start;
    if (firstChildBone) {
      const cIdx = bones.indexOf(firstChildBone);
      if (cIdx !== -1) end = worldPositions[cIdx];
    }
    return {
      bone: b,
      start,
      end,
      side: b.userData?.rigSide || null,
    };
  });
}

/* ----------------------------------------------------- rig / rebind / unrig */

/**
 * Create a skeleton rig on `root` and convert static meshes to SkinnedMeshes.
 * Supports full undo/redo restoration.
 */
export function rigModel(root, options = {}) {
  const {
    preset = "auto",
    modelName = "",
    skinMode = "smooth",
    softness = 0.6,
  } = options;

  const existing = inspectSkeleton(root);
  if (existing.isRigged && !existing.isCustomRig) {
    throw new Error("Model already has an imported skeleton. Use Re-bind or animate existing bones directly.");
  }

  // If re-rigging a custom rig, first restore original static meshes cleanly
  let priorUnrigUndo = null;
  if (existing.isRigged && existing.isCustomRig) {
    priorUnrigUndo = unrigModel(root);
  }

  const chosenPreset = preset === "auto" ? detectRigPreset(root, modelName) : preset;
  const specs = buildRigBlueprint(root, chosenPreset);
  const bounds = computeRootLocalBounds(root);
  const mirrorDeadzone = Math.max(bounds.size.x * 0.03, 0.005);

  // Instantiate THREE.Bone hierarchy in root-local coordinates
  const specToBone = new Map();
  const bones = [];
  let rootBone = null;

  for (const s of specs) {
    const bone = new THREE.Bone();
    bone.name = s.name;
    bone.userData.mvRigBone = true;
    bone.userData.rigRole = s.role;
    bone.userData.rigPreset = chosenPreset;
    if (s.side) bone.userData.rigSide = s.side;

    if (s.parent) {
      const parentBone = specToBone.get(s.parent);
      bone.position.copy(s.pos).sub(s.parent.pos);
      parentBone.add(bone);
    } else {
      bone.position.copy(s.pos);
      rootBone = bone;
    }

    specToBone.set(s, bone);
    bones.push(bone);
  }

  root.add(rootBone);
  root.updateMatrixWorld(true);

  const boneSegments = buildBoneSegmentsInRoot(root, bones);
  _invRoot.copy(root.matrixWorld).invert();

  // Collect static meshes to skin
  const targetMeshes = [];
  root.traverse((o) => {
    if (o.isMesh && !o.isSkinnedMesh && o.geometry?.attributes?.position) {
      targetMeshes.push(o);
    }
  });

  if (!targetMeshes.length) {
    root.remove(rootBone);
    throw new Error("No skinnable meshes found in the model.");
  }

  const replacements = [];
  const skeleton = new THREE.Skeleton(bones);

  for (const mesh of targetMeshes) {
    const parent = mesh.parent;
    if (!parent) continue;
    const childIndex = parent.children.indexOf(mesh);

    const skinnedGeo = mesh.geometry.clone();
    const meshMatrixInRoot = new THREE.Matrix4().multiplyMatrices(_invRoot, mesh.matrixWorld);
    assignSkinWeightsToGeometry(skinnedGeo, meshMatrixInRoot, bones, boneSegments, {
      skinMode,
      softness,
      rootCenterX: bounds.center.x,
      mirrorDeadzone,
    });

    const skinned = new THREE.SkinnedMesh(skinnedGeo, mesh.material);
    skinned.name = mesh.name;
    skinned.position.copy(mesh.position);
    skinned.rotation.copy(mesh.rotation);
    skinned.scale.copy(mesh.scale);
    skinned.visible = mesh.visible;
    skinned.castShadow = mesh.castShadow;
    skinned.receiveShadow = mesh.receiveShadow;
    skinned.frustumCulled = false;
    skinned.userData = { ...mesh.userData, mvWasStaticMesh: true };

    // Insert at exact same index
    parent.remove(mesh);
    parent.add(skinned);
    const curIdx = parent.children.indexOf(skinned);
    if (curIdx !== childIndex && childIndex >= 0 && childIndex < parent.children.length) {
      parent.children.splice(curIdx, 1);
      parent.children.splice(childIndex, 0, skinned);
    }

    skinned.updateMatrixWorld(true);
    skinned.bind(skeleton, skinned.matrixWorld.clone());
    replacements.push({ parent, childIndex, oldMesh: mesh, newMesh: skinned });
  }

  // Calculate bone inverses once all bones have final matrixWorld
  skeleton.calculateInverses();
  skeleton.update();

  const applyRig = () => {
    if (rootBone.parent !== root) root.add(rootBone);
    for (const r of replacements) {
      r.parent.remove(r.oldMesh);
      r.parent.add(r.newMesh);
      const curIdx = r.parent.children.indexOf(r.newMesh);
      if (curIdx !== r.childIndex && r.childIndex >= 0 && r.childIndex < r.parent.children.length) {
        r.parent.children.splice(curIdx, 1);
        r.parent.children.splice(r.childIndex, 0, r.newMesh);
      }
      r.newMesh.bind(skeleton, r.newMesh.bindMatrix);
    }
    skeleton.pose();
  };

  const revertRig = () => {
    for (const r of replacements) {
      r.parent.remove(r.newMesh);
      r.parent.add(r.oldMesh);
      const curIdx = r.parent.children.indexOf(r.oldMesh);
      if (curIdx !== r.childIndex && r.childIndex >= 0 && r.childIndex < r.parent.children.length) {
        r.parent.children.splice(curIdx, 1);
        r.parent.children.splice(r.childIndex, 0, r.oldMesh);
      }
    }
    if (rootBone.parent) rootBone.parent.remove(rootBone);
    if (priorUnrigUndo) priorUnrigUndo.undo();
  };

  return {
    preset: chosenPreset,
    bones,
    skeleton,
    skinnedMeshes: replacements.map((r) => r.newMesh),
    undo: revertRig,
    redo: applyRig,
  };
}

/**
 * Recompute skin weights and update bind inverses using the skeleton's current bone pose.
 */
export function rebindRigWeights(root, options = {}) {
  const { skinMode = "smooth", softness = 0.6 } = options;
  const info = inspectSkeleton(root);
  if (!info.isRigged || !info.skinnedMeshes.length) {
    throw new Error("No rigged SkinnedMesh found to re-bind.");
  }

  const bounds = computeRootLocalBounds(root);
  const mirrorDeadzone = Math.max(bounds.size.x * 0.03, 0.005);
  root.updateMatrixWorld(true);
  _invRoot.copy(root.matrixWorld).invert();

  const changes = [];
  for (const sm of info.skinnedMeshes) {
    const bones = sm.skeleton?.bones;
    if (!bones?.length) continue;
    const boneSegments = buildBoneSegmentsInRoot(root, bones);
    const oldGeo = sm.geometry;
    const newGeo = oldGeo.clone();
    const oldInverses = sm.skeleton.boneInverses.map((m) => m.clone());
    const oldBindMatrix = sm.bindMatrix.clone();

    const meshMatrixInRoot = new THREE.Matrix4().multiplyMatrices(_invRoot, sm.matrixWorld);
    assignSkinWeightsToGeometry(newGeo, meshMatrixInRoot, bones, boneSegments, {
      skinMode,
      softness,
      rootCenterX: bounds.center.x,
      mirrorDeadzone,
    });

    sm.geometry = newGeo;
    sm.bind(sm.skeleton, sm.matrixWorld.clone());
    sm.skeleton.calculateInverses();

    const newInverses = sm.skeleton.boneInverses.map((m) => m.clone());
    const newBindMatrix = sm.bindMatrix.clone();
    changes.push({ sm, oldGeo, newGeo, oldInverses, newInverses, oldBindMatrix, newBindMatrix });
  }

  return {
    count: changes.length,
    undo: () => {
      for (const c of changes) {
        c.sm.geometry = c.oldGeo;
        c.sm.bindMatrix.copy(c.oldBindMatrix);
        c.sm.bindMatrixInverse.copy(c.oldBindMatrix).invert();
        c.sm.skeleton.boneInverses.forEach((m, i) => m.copy(c.oldInverses[i]));
      }
    },
    redo: () => {
      for (const c of changes) {
        c.sm.geometry = c.newGeo;
        c.sm.bindMatrix.copy(c.newBindMatrix);
        c.sm.bindMatrixInverse.copy(c.newBindMatrix).invert();
        c.sm.skeleton.boneInverses.forEach((m, i) => m.copy(c.newInverses[i]));
      }
    },
  };
}

/**
 * Remove custom or existing rig and convert SkinnedMeshes back into static Meshes.
 */
export function unrigModel(root) {
  const info = inspectSkeleton(root);
  if (!info.isRigged) return null;

  const swapped = [];
  for (const sm of info.skinnedMeshes) {
    const parent = sm.parent;
    if (!parent) continue;
    const childIndex = parent.children.indexOf(sm);
    const geo = sm.geometry.clone();
    geo.deleteAttribute("skinIndex");
    geo.deleteAttribute("skinWeight");

    const mesh = new THREE.Mesh(geo, sm.material);
    mesh.name = sm.name;
    mesh.position.copy(sm.position);
    mesh.rotation.copy(sm.rotation);
    mesh.scale.copy(sm.scale);
    mesh.visible = sm.visible;
    mesh.castShadow = sm.castShadow;
    mesh.receiveShadow = sm.receiveShadow;
    mesh.userData = { ...sm.userData };
    delete mesh.userData.mvWasStaticMesh;

    parent.remove(sm);
    parent.add(mesh);
    const curIdx = parent.children.indexOf(mesh);
    if (curIdx !== childIndex && childIndex >= 0 && childIndex < parent.children.length) {
      parent.children.splice(curIdx, 1);
      parent.children.splice(childIndex, 0, mesh);
    }
    swapped.push({ parent, childIndex, oldSkinned: sm, newMesh: mesh });
  }

  const detachedRoots = info.rootBones.map((rb) => ({ node: rb, parent: rb.parent })).filter((x) => x.parent);
  for (const r of detachedRoots) r.parent.remove(r.node);

  return {
    undo: () => {
      for (const r of detachedRoots) r.parent.add(r.node);
      for (const s of swapped) {
        s.parent.remove(s.newMesh);
        s.parent.add(s.oldSkinned);
        const curIdx = s.parent.children.indexOf(s.oldSkinned);
        if (curIdx !== s.childIndex && s.childIndex >= 0 && s.childIndex < s.parent.children.length) {
          s.parent.children.splice(curIdx, 1);
          s.parent.children.splice(s.childIndex, 0, s.oldSkinned);
        }
      }
    },
    redo: () => {
      for (const s of swapped) {
        s.parent.remove(s.oldSkinned);
        s.parent.add(s.newMesh);
        const curIdx = s.parent.children.indexOf(s.newMesh);
        if (curIdx !== s.childIndex && s.childIndex >= 0 && s.childIndex < s.parent.children.length) {
          s.parent.children.splice(curIdx, 1);
          s.parent.children.splice(s.childIndex, 0, s.newMesh);
        }
      }
      for (const r of detachedRoots) r.parent.remove(r.node);
    },
  };
}

/* ----------------------------------------------------- procedural animations */

function isValidTrackNodeName(name) {
  if (!name || !name.trim()) return false;
  try {
    const parsed = THREE.PropertyBinding.parseTrackName(`${name}.quaternion`);
    return Boolean(parsed && parsed.nodeName === name && parsed.propertyName === "quaternion");
  } catch {
    return false;
  }
}

function ensureUniqueBindableNames(root) {
  const used = new Set();
  root.traverse((o) => {
    if (!o.name || !o.name.trim()) {
      o.name = o.isBone ? `Bone_${used.size + 1}` : `Node_${used.size + 1}`;
    } else if (!isValidTrackNodeName(o.name)) {
      const sanitized = THREE.PropertyBinding.sanitizeNodeName(o.name);
      o.name = sanitized && sanitized.trim() ? sanitized : (o.isBone ? `Bone_${used.size + 1}` : `Node_${used.size + 1}`);
    }
    let candidate = o.name;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${o.name}_${suffix++}`;
    }
    o.name = candidate;
    used.add(candidate);
  });
}

function makeDeltaQuatTrack(node, times, eulerDeltas) {
  const baseQ = node.quaternion.clone();
  const values = new Float32Array(times.length * 4);
  for (let i = 0; i < times.length; i++) {
    const [rx, ry, rz] = eulerDeltas[i];
    _euler.set(rx, ry, rz, "XYZ");
    _q0.setFromEuler(_euler);
    _q1.copy(baseQ).multiply(_q0);
    values[i * 4 + 0] = _q1.x;
    values[i * 4 + 1] = _q1.y;
    values[i * 4 + 2] = _q1.z;
    values[i * 4 + 3] = _q1.w;
  }
  return new THREE.QuaternionKeyframeTrack(`${node.name}.quaternion`, times, values);
}

function makeDeltaPosTrack(node, times, posDeltas) {
  const baseP = node.position.clone();
  const values = new Float32Array(times.length * 3);
  for (let i = 0; i < times.length; i++) {
    const [dx, dy, dz] = posDeltas[i];
    values[i * 3 + 0] = baseP.x + dx;
    values[i * 3 + 1] = baseP.y + dy;
    values[i * 3 + 2] = baseP.z + dz;
  }
  return new THREE.VectorKeyframeTrack(`${node.name}.position`, times, values);
}

function sampleTimes(duration, steps = 25) {
  const times = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    times[i] = (i / (steps - 1)) * duration;
  }
  return times;
}

/**
 * Generate a looping THREE.AnimationClip for either a rigged skeleton or rigid-part/whole model.
 */
export function generateProceduralClip(root, presetId = "idle", options = {}) {
  const { duration = 2.0, intensity = 1.0, name = "" } = options;
  ensureUniqueBindableNames(root);

  const info = inspectSkeleton(root);
  const { size } = computeRootLocalBounds(root);
  const ampScale = Math.max(Math.max(size.x, size.y, size.z) * 0.08, 0.02) * intensity;
  const times = sampleTimes(duration, 29);
  const tracks = [];
  const roleMap = info.roleMap;

  const getBone = (role) => roleMap.get(role) || null;
  const rotFn = (node, fn) => {
    if (!node) return;
    const samples = Array.from(times, (_, i) => fn((i / (times.length - 1)) * Math.PI * 2));
    tracks.push(makeDeltaQuatTrack(node, times, samples));
  };
  const posFn = (node, fn) => {
    if (!node) return;
    const samples = Array.from(times, (_, i) => fn((i / (times.length - 1)) * Math.PI * 2));
    tracks.push(makeDeltaPosTrack(node, times, samples));
  };

  const hips = getBone("hips") || getBone("chassis") || info.rootBones[0] || null;
  const spine = getBone("spine");
  const chest = getBone("chest");
  const head = getBone("head");
  const neck = getBone("neck");
  const tail = getBone("tail");
  const upperArmL = getBone("upperArmL");
  const upperArmR = getBone("upperArmR");
  const foreArmL = getBone("foreArmL");
  const foreArmR = getBone("foreArmR");
  const thighL = getBone("thighL");
  const thighR = getBone("thighR");
  const shinL = getBone("shinL");
  const shinR = getBone("shinR");
  const wingL = getBone("wingL");
  const wingMidL = getBone("wingMidL");
  const wingTipL = getBone("wingTipL");
  const wingR = getBone("wingR");
  const wingMidR = getBone("wingMidR");
  const wingTipR = getBone("wingTipR");
  const wheels = info.bones.filter((b) => (b.userData?.rigRole || classifyBoneRole(b.name) || "").startsWith("wheel"));
  const chainBones = info.bones.filter((b) => b !== info.rootBones[0]);

  const k = intensity;

  if (info.isRigged) {
    switch (presetId) {
      case "idle": {
        posFn(hips, (p) => [0, Math.sin(p) * ampScale * 0.25, 0]);
        rotFn(spine, (p) => [Math.sin(p) * 0.04 * k, 0, 0]);
        rotFn(chest, (p) => [Math.sin(p - 0.5) * 0.05 * k, 0, 0]);
        rotFn(head, (p) => [Math.sin(p * 0.5) * 0.04 * k, Math.sin(p) * 0.09 * k, 0]);
        rotFn(upperArmL, (p) => [0, 0, Math.sin(p) * 0.04 * k - 0.08 * k]);
        rotFn(upperArmR, (p) => [0, 0, -Math.sin(p) * 0.04 * k + 0.08 * k]);
        rotFn(tail, (p) => [0, Math.sin(p * 2) * 0.16 * k, 0]);
        break;
      }

      case "walk": {
        posFn(hips, (p) => [Math.sin(p) * ampScale * 0.22, Math.abs(Math.sin(p)) * ampScale * 0.42, 0]);
        rotFn(hips, (p) => [0.04 * k, Math.sin(p) * 0.08 * k, Math.cos(p) * 0.04 * k]);
        rotFn(spine, (p) => [0.05 * k, -Math.sin(p) * 0.06 * k, 0]);
        rotFn(head, (p) => [-0.04 * k, -Math.sin(p) * 0.04 * k, 0]);
        rotFn(thighL, (p) => [Math.sin(p) * 0.52 * k, 0, 0]);
        rotFn(thighR, (p) => [-Math.sin(p) * 0.52 * k, 0, 0]);
        rotFn(shinL, (p) => [Math.max(0, -Math.cos(p)) * 0.62 * k, 0, 0]);
        rotFn(shinR, (p) => [Math.max(0, Math.cos(p)) * 0.62 * k, 0, 0]);
        rotFn(upperArmL, (p) => [-Math.sin(p) * 0.42 * k, 0, -0.08 * k]);
        rotFn(upperArmR, (p) => [Math.sin(p) * 0.42 * k, 0, 0.08 * k]);
        rotFn(foreArmL, (p) => [Math.min(0, -Math.sin(p) * 0.25 - 0.22) * k, 0, 0]);
        rotFn(foreArmR, (p) => [Math.min(0, Math.sin(p) * 0.25 - 0.22) * k, 0, 0]);
        rotFn(tail, (p) => [0, Math.sin(p) * 0.18 * k, 0]);
        break;
      }

      case "run": {
        posFn(hips, (p) => [0, Math.abs(Math.sin(p)) * ampScale * 0.72, 0]);
        rotFn(hips, (p) => [0.16 * k, Math.sin(p) * 0.12 * k, 0]);
        rotFn(spine, (p) => [0.18 * k, -Math.sin(p) * 0.12 * k, 0]);
        rotFn(head, (p) => [-0.14 * k, 0, 0]);
        rotFn(thighL, (p) => [Math.sin(p) * 0.85 * k - 0.15 * k, 0, 0]);
        rotFn(thighR, (p) => [-Math.sin(p) * 0.85 * k - 0.15 * k, 0, 0]);
        rotFn(shinL, (p) => [Math.max(0, -Math.cos(p) + 0.3) * 0.9 * k, 0, 0]);
        rotFn(shinR, (p) => [Math.max(0, Math.cos(p) + 0.3) * 0.9 * k, 0, 0]);
        rotFn(upperArmL, (p) => [-Math.sin(p) * 0.78 * k, 0, -0.15 * k]);
        rotFn(upperArmR, (p) => [Math.sin(p) * 0.78 * k, 0, 0.15 * k]);
        rotFn(foreArmL, () => [-0.85 * k, 0, 0]);
        rotFn(foreArmR, () => [-0.85 * k, 0, 0]);
        break;
      }

      case "wave": {
        posFn(hips, (p) => [0, Math.sin(p) * ampScale * 0.18, 0]);
        rotFn(spine, (p) => [0, Math.sin(p) * 0.08 * k, Math.sin(p) * 0.05 * k]);
        rotFn(head, (p) => [Math.sin(p * 2) * 0.06 * k, -0.15 * k, Math.sin(p) * 0.08 * k]);
        rotFn(upperArmR, (p) => [0, 0, 1.35 * k + Math.sin(p * 2) * 0.18 * k]);
        rotFn(foreArmR, (p) => [0, 0, 0.35 * k + Math.sin(p * 3) * 0.45 * k]);
        rotFn(upperArmL, (p) => [Math.sin(p) * 0.08 * k, 0, -0.12 * k]);
        break;
      }

      case "jump": {
        posFn(hips, (p) => {
          const jumpArc = Math.max(0, Math.sin(p - 0.6)) * ampScale * 2.4;
          const crouch = Math.min(0, Math.sin(p * 2 - 0.4)) * ampScale * 0.55;
          return [0, jumpArc + crouch, 0];
        });
        rotFn(spine, (p) => [Math.sin(p) * 0.16 * k, 0, 0]);
        rotFn(thighL, (p) => [-Math.max(0, Math.sin(p - 0.6)) * 0.72 * k, 0, 0]);
        rotFn(thighR, (p) => [-Math.max(0, Math.sin(p - 0.6)) * 0.72 * k, 0, 0]);
        rotFn(shinL, (p) => [Math.max(0, Math.sin(p - 0.6)) * 0.85 * k, 0, 0]);
        rotFn(shinR, (p) => [Math.max(0, Math.sin(p - 0.6)) * 0.85 * k, 0, 0]);
        rotFn(upperArmL, (p) => [0, 0, -0.85 * Math.max(0, Math.sin(p - 0.6)) * k - 0.15]);
        rotFn(upperArmR, (p) => [0, 0, 0.85 * Math.max(0, Math.sin(p - 0.6)) * k + 0.15]);
        break;
      }

      case "dance": {
        posFn(hips, (p) => [Math.sin(p) * ampScale * 0.45, Math.abs(Math.sin(p * 2)) * ampScale * 0.48, 0]);
        rotFn(hips, (p) => [0, Math.sin(p) * 0.24 * k, Math.sin(p) * 0.14 * k]);
        rotFn(spine, (p) => [Math.sin(p * 2) * 0.08 * k, -Math.sin(p) * 0.18 * k, -Math.sin(p) * 0.1 * k]);
        rotFn(chest, (p) => [Math.cos(p * 2) * 0.1 * k, Math.sin(p) * 0.15 * k, 0]);
        rotFn(head, (p) => [Math.sin(p * 2) * 0.14 * k, Math.sin(p) * 0.2 * k, Math.cos(p) * 0.12 * k]);
        rotFn(upperArmL, (p) => [Math.sin(p) * 0.65 * k, 0, -0.55 * k - Math.sin(p * 2) * 0.35 * k]);
        rotFn(upperArmR, (p) => [-Math.sin(p) * 0.65 * k, 0, 0.55 * k + Math.cos(p * 2) * 0.35 * k]);
        rotFn(foreArmL, (p) => [-0.7 * k + Math.cos(p * 2) * 0.3 * k, 0, 0]);
        rotFn(foreArmR, (p) => [-0.7 * k + Math.sin(p * 2) * 0.3 * k, 0, 0]);
        rotFn(thighL, (p) => [Math.max(0, Math.sin(p)) * 0.35 * k, 0, 0]);
        rotFn(thighR, (p) => [Math.max(0, -Math.sin(p)) * 0.35 * k, 0, 0]);
        break;
      }

      case "flap": {
        posFn(hips, (p) => [0, Math.sin(p - 0.5) * ampScale * 0.9, 0]);
        rotFn(spine, (p) => [Math.sin(p) * 0.08 * k, 0, 0]);
        rotFn(neck, (p) => [-Math.sin(p) * 0.08 * k, 0, 0]);
        rotFn(tail, (p) => [Math.sin(p + 0.8) * 0.25 * k, 0, 0]);
        rotFn(wingL || upperArmL, (p) => [0, 0, Math.sin(p) * 0.65 * k]);
        rotFn(wingMidL || foreArmL, (p) => [0, 0, Math.sin(p - 0.6) * 0.45 * k]);
        rotFn(wingTipL, (p) => [0, 0, Math.sin(p - 1.1) * 0.35 * k]);
        rotFn(wingR || upperArmR, (p) => [0, 0, -Math.sin(p) * 0.65 * k]);
        rotFn(wingMidR || foreArmR, (p) => [0, 0, -Math.sin(p - 0.6) * 0.45 * k]);
        rotFn(wingTipR, (p) => [0, 0, -Math.sin(p - 1.1) * 0.35 * k]);
        break;
      }

      case "drive": {
        posFn(hips, (p) => [0, Math.sin(p * 4) * ampScale * 0.14, 0]);
        rotFn(spine, (p) => [Math.sin(p * 2) * 0.025 * k, 0, Math.sin(p) * 0.03 * k]);
        for (const w of wheels) {
          rotFn(w, (p) => [p * Math.round(Math.max(1, k)), 0, 0]);
        }
        break;
      }

      case "turntable":
      default: {
        posFn(hips, (p) => [0, Math.sin(p) * ampScale * 0.35, 0]);
        rotFn(hips, (p) => [0, p, 0]);
        break;
      }
    }

    // Fallback for generic Chain bones if no semantic character bones matched
    if (tracks.length <= 2 && chainBones.length > 0 && presetId !== "turntable") {
      chainBones.forEach((b, idx) => {
        rotFn(b, (p) => [
          Math.sin(p - idx * 0.45) * 0.22 * k,
          Math.cos(p - idx * 0.35) * 0.14 * k,
          0,
        ]);
      });
    }
  } else {
    // Non-rigged model: animate child parts / whole root directly
    const parts = [];
    root.traverse((o) => {
      if (o !== root && o.isMesh && o.visible) parts.push(o);
    });
    let target = parts.length === 1 ? parts[0] : root;
    if (target === root && root.isScene) {
      const direct = root.children.filter((c) => c.visible);
      target = direct[0] || parts[0] || root;
    }

    if (presetId === "turntable" || presetId === "drive") {
      rotFn(target, (p) => [0, p, 0]);
      if (presetId === "drive" && parts.length > 1) {
        parts.forEach((m, idx) => {
          if (/wheel|tire|rim/i.test(m.name)) {
            rotFn(m, (p) => [p * 2, 0, 0]);
          } else {
            posFn(m, (p) => [0, Math.sin(p * 2 + idx) * ampScale * 0.1, 0]);
          }
        });
      }
    } else if (presetId === "jump") {
      posFn(target, (p) => [0, Math.abs(Math.sin(p)) * ampScale * 2.2, 0]);
      rotFn(target, (p) => [Math.sin(p * 2) * 0.1 * k, 0, 0]);
    } else if (presetId === "dance" || presetId === "wave") {
      posFn(target, (p) => [Math.sin(p) * ampScale * 0.35, Math.abs(Math.sin(p * 2)) * ampScale * 0.4, 0]);
      rotFn(target, (p) => [Math.sin(p * 2) * 0.08 * k, Math.sin(p) * 0.28 * k, Math.cos(p) * 0.1 * k]);
    } else {
      // idle / walk / run / flap fallback
      posFn(target, (p) => [0, (Math.sin(p) * 0.5 + 0.5) * ampScale * 0.6, 0]);
      rotFn(target, (p) => [Math.sin(p) * 0.06 * k, Math.sin(p * 0.5) * 0.12 * k, 0]);
    }
  }

  const label = ANIM_PRESETS.find((a) => a.id === presetId)?.label || presetId;
  const clip = new THREE.AnimationClip(name.trim() || label, duration, tracks);
  clip.optimize();
  return clip;
}

/* ----------------------------------------------------- keyframe clip editor */

function findOrCreateTrack(clip, nodeName, prop, TrackCtor, defaultValueArray) {
  const fullName = `${nodeName}.${prop}`;
  let track = clip.tracks.find((t) => t.name === fullName);
  if (!track) {
    track = new TrackCtor(fullName, [0], defaultValueArray);
    clip.tracks.push(track);
  }
  return track;
}

function upsertTrackSample(track, time, valueArr, stride) {
  const eps = 0.015;
  const times = Array.from(track.times);
  const values = Array.from(track.values);

  let idx = times.findIndex((t) => Math.abs(t - time) <= eps);
  if (idx !== -1) {
    times[idx] = time;
    for (let k = 0; k < stride; k++) values[idx * stride + k] = valueArr[k];
  } else {
    let insertAt = times.findIndex((t) => t > time);
    if (insertAt === -1) insertAt = times.length;
    times.splice(insertAt, 0, time);
    values.splice(insertAt * stride, 0, ...valueArr);
  }

  track.times = new Float32Array(times);
  track.values = new Float32Array(values);
}

function removeTrackSampleAt(track, time) {
  const eps = 0.02;
  const stride = track.getValueSize();
  const times = [];
  const values = [];
  for (let i = 0; i < track.times.length; i++) {
    if (Math.abs(track.times[i] - time) <= eps) continue;
    times.push(track.times[i]);
    for (let k = 0; k < stride; k++) values.push(track.values[i * stride + k]);
  }
  if (times.length === 0) return false;
  track.times = new Float32Array(times);
  track.values = new Float32Array(values);
  return true;
}

/**
 * Record current local position & quaternion (and scale if non-unit) of `nodes` at `time` into `clip`.
 */
export function recordKeyframeToClip(clip, root, nodes, time) {
  ensureUniqueBindableNames(root);
  const t = Math.max(0, Number(time) || 0);

  for (const node of nodes) {
    if (!node) continue;
    const pArr = [node.position.x, node.position.y, node.position.z];
    const qArr = [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w];

    const posTrack = findOrCreateTrack(clip, node.name, "position", THREE.VectorKeyframeTrack, pArr);
    upsertTrackSample(posTrack, t, pArr, 3);

    const rotTrack = findOrCreateTrack(clip, node.name, "quaternion", THREE.QuaternionKeyframeTrack, qArr);
    upsertTrackSample(rotTrack, t, qArr, 4);
  }

  let maxT = t;
  for (const tr of clip.tracks) {
    if (tr.times.length) maxT = Math.max(maxT, tr.times[tr.times.length - 1]);
  }
  clip.duration = Math.max(clip.duration || 0, maxT, 0.5);
  return clip;
}

export function deleteKeyframeFromClip(clip, time) {
  const kept = [];
  for (const tr of clip.tracks) {
    if (removeTrackSampleAt(tr, time)) kept.push(tr);
  }
  clip.tracks = kept;
  return clip;
}

export function getClipKeyframeTimes(clip) {
  if (!clip?.tracks?.length) return [];
  const unique = [];
  const eps = 0.02;
  for (const tr of clip.tracks) {
    for (let i = 0; i < tr.times.length; i++) {
      const t = tr.times[i];
      if (!unique.some((u) => Math.abs(u - t) <= eps)) unique.push(t);
    }
  }
  return unique.sort((a, b) => a - b);
}
