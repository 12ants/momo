import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import * as BufferGeometryUtils from "three/addons/utils/BufferGeometryUtils.js";
import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { MeshoptEncoder } from "../vendor/three/addons/libs/meshopt_encoder.module.js";

const gltfExporter = new GLTFExporter();

/**
 * Store exact quality-encoded texture payloads outside texture.userData
 * so GLTFExporter doesn't serialize raw byte arrays into glTF extras.
 * WeakMap<THREE.Texture, { bytes: Uint8Array, mimeType: string, width: number, height: number }>
 */
const encodedTexturePayloads = new WeakMap();

export function getEncodedTexturePayload(tex) {
  return encodedTexturePayloads.get(tex) || null;
}

export function setEncodedTexturePayload(tex, payload) {
  if (payload) encodedTexturePayloads.set(tex, payload);
  else encodedTexturePayloads.delete(tex);
}

/* ------------------------------------------------------------------ metrics */

export function measureModel(root) {
  let tris = 0;
  let verts = 0;
  let meshes = 0;
  let bones = 0;
  const materials = new Set();
  const textures = new Set();
  const texKeys = [
    "map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap", "alphaMap",
    "specularMap", "clearcoatMap", "clearcoatNormalMap", "clearcoatRoughnessMap",
    "sheenColorMap", "sheenRoughnessMap", "transmissionMap", "thicknessMap",
  ];

  root.traverse((o) => {
    if (o.isBone) bones++;
    if (!o.isMesh || !o.visible) return;
    meshes++;
    const geo = o.geometry;
    const pos = geo?.attributes?.position;
    if (pos) verts += pos.count;
    if (geo?.index) tris += geo.index.count / 3;
    else if (pos) tris += pos.count / 3;

    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const mat of mats) {
      if (!mat) continue;
      materials.add(mat);
      for (const k of texKeys) {
        if (mat[k]) textures.add(mat[k]);
      }
    }
  });

  return {
    tris: Math.round(tris),
    verts,
    meshes,
    materials: materials.size,
    textures: textures.size,
    bones,
  };
}

/* ---------------------------------------------------------------- simplify */

function ensureFloatAttribute(attr) {
  if (!attr) return null;
  if (attr.array instanceof Float32Array && !attr.isInterleavedBufferAttribute) return attr;
  const out = new Float32Array(attr.count * attr.itemSize);
  for (let i = 0; i < attr.count; i++) {
    for (let k = 0; k < attr.itemSize; k++) {
      out[i * attr.itemSize + k] = attr.getComponent(i, k);
    }
  }
  return new THREE.BufferAttribute(out, attr.itemSize, false);
}

function prepareGeometryForSimplification(geometry) {
  const clone = geometry.clone();
  for (const name of Object.keys(clone.attributes)) {
    if (name === "skinIndex" || name === "skinWeight") continue;
    const attr = clone.getAttribute(name);
    if (attr && (attr.normalized || attr.isInterleavedBufferAttribute)) {
      clone.setAttribute(name, ensureFloatAttribute(attr));
    }
  }
  if (clone.getIndex() === null) {
    return BufferGeometryUtils.mergeVertices(clone, 1e-4);
  }
  return clone;
}

function compactSimplifiedGeometry(workGeo, indices) {
  const indices32 = indices instanceof Uint32Array ? indices.slice() : new Uint32Array(indices);
  const [remap, unique] = MeshoptSimplifier.compactMesh(indices32);

  const simplified = new THREE.BufferGeometry();
  for (const name in workGeo.attributes) {
    const attr = workGeo.getAttribute(name);
    const itemSize = attr.itemSize;
    const ArrayCtor = attr.array?.constructor || Float32Array;
    const newArr = new ArrayCtor(unique * itemSize);
    const newAttr = new THREE.BufferAttribute(newArr, itemSize, attr.normalized);

    for (let i = 0; i < remap.length; i++) {
      const target = remap[i];
      if (target === 0xffffffff) continue;
      for (let k = 0; k < itemSize; k++) {
        newAttr.setComponent(target, k, attr.getComponent(i, k));
      }
    }
    simplified.setAttribute(name, newAttr);
  }

  const finalIndex = unique <= 65535 ? new Uint16Array(indices32) : indices32;
  simplified.setIndex(new THREE.BufferAttribute(finalIndex, 1));
  if (!simplified.attributes.normal) {
    simplified.computeVertexNormals();
  }
  simplified.computeBoundingBox();
  simplified.computeBoundingSphere();
  return simplified;
}

function weldIndicesByPosition(indices32, positions, vertexCount) {
  const remap = MeshoptSimplifier.generatePositionRemap(positions, 3);
  const weldedIdx = new Uint32Array(indices32.length);
  for (let i = 0; i < indices32.length; i++) {
    weldedIdx[i] = remap[indices32[i]];
  }
  // Remove degenerate triangles produced by welding identical positions
  let write = 0;
  for (let i = 0; i < weldedIdx.length; i += 3) {
    const a = weldedIdx[i];
    const b = weldedIdx[i + 1];
    const c = weldedIdx[i + 2];
    if (a !== b && b !== c && a !== c) {
      weldedIdx[write++] = a;
      weldedIdx[write++] = b;
      weldedIdx[write++] = c;
    }
  }
  // Map welded vertices back to a canonical original vertex so attributes remain indexed
  const invRemap = new Uint32Array(vertexCount);
  for (let i = vertexCount - 1; i >= 0; i--) {
    invRemap[remap[i]] = i;
  }
  return { weldedIdx: weldedIdx.subarray(0, write), remap, invRemap };
}

/**
 * Simplify mesh geometries using Meshopt edge-collapse decimation with
 * permissive & position-welded/sloppy fallbacks for hard-edged low-poly meshes.
 * @param {THREE.Mesh[]} meshes
 * @param {number} keepRatio - fraction of triangles to keep (0.05 .. 0.99)
 */
export async function simplifyMeshes(meshes, keepRatio) {
  await MeshoptSimplifier.ready;
  const clampedRatio = THREE.MathUtils.clamp(keepRatio, 0.05, 0.99);
  const changed = [];
  let beforeTris = 0;
  let afterTris = 0;
  let beforeVerts = 0;
  let afterVerts = 0;

  for (const mesh of meshes) {
    if (!mesh.isMesh || !mesh.geometry) continue;
    const origGeo = mesh.geometry;
    const origPos = origGeo.attributes.position;
    if (!origPos) continue;

    const origTris = origGeo.index ? origGeo.index.count / 3 : origPos.count / 3;
    beforeTris += origTris;
    beforeVerts += origPos.count;

    const hasMorphs = origGeo.morphAttributes && Object.keys(origGeo.morphAttributes).length > 0;
    const multiGroup = Array.isArray(mesh.material) && origGeo.groups.length > 1;
    if (origTris < 6 || hasMorphs || multiGroup) {
      afterTris += origTris;
      afterVerts += origPos.count;
      continue;
    }

    const workGeo = prepareGeometryForSimplification(origGeo);
    const workIndex = workGeo.getIndex();
    const workPos = workGeo.getAttribute("position");
    if (!workIndex || !workPos || workPos.count < 3 || workIndex.count < 12) {
      afterTris += origTris;
      afterVerts += origPos.count;
      if (workGeo !== origGeo) workGeo.dispose();
      continue;
    }

    const indices32 = workIndex.array instanceof Uint32Array
      ? workIndex.array
      : new Uint32Array(workIndex.array);

    const positions = ensureFloatAttribute(workPos).array;
    const targetIndexCount = Math.max(3, Math.floor((indices32.length * clampedRatio) / 3) * 3);

    if (targetIndexCount >= indices32.length) {
      afterTris += origTris;
      afterVerts += origPos.count;
      if (workGeo !== origGeo) workGeo.dispose();
      continue;
    }

    const normalAttr = workGeo.getAttribute("normal");
    const uvAttr = workGeo.getAttribute("uv");
    const attrStride = (normalAttr ? 3 : 0) + (uvAttr ? 2 : 0);

    let bestIndices = null;

    // Stage 1: attribute-aware simplification (preserves shading & UV seams when possible)
    if (attrStride > 0 && !mesh.isSkinnedMesh) {
      const vertexAttrs = new Float32Array(workPos.count * attrStride);
      const weights = [];
      if (normalAttr) weights.push(0.2, 0.2, 0.2);
      if (uvAttr) weights.push(0.4, 0.4);
      for (let i = 0, o = 0; i < workPos.count; i++) {
        if (normalAttr) {
          vertexAttrs[o++] = normalAttr.getX(i);
          vertexAttrs[o++] = normalAttr.getY(i);
          vertexAttrs[o++] = normalAttr.getZ(i);
        }
        if (uvAttr) {
          vertexAttrs[o++] = uvAttr.getX(i);
          vertexAttrs[o++] = uvAttr.getY(i);
        }
      }
      bestIndices = MeshoptSimplifier.simplifyWithAttributes(
        indices32,
        positions,
        3,
        vertexAttrs,
        attrStride,
        weights,
        null,
        targetIndexCount,
        0.5,
      )[0];
    }

    // Stage 2: permissive edge-collapse if Stage 1 barely reduced (common on low-poly hard edges)
    if (!bestIndices || bestIndices.length > targetIndexCount * 1.25) {
      const [perm] = MeshoptSimplifier.simplify(
        indices32,
        positions,
        3,
        targetIndexCount,
        1.0,
        ["Permissive"],
      );
      if (perm.length >= 3 && (!bestIndices || perm.length < bestIndices.length)) {
        bestIndices = perm;
      }
    }

    // Stage 3: position-welded or sloppy simplification if disconnected flat triangles blocked collapsing
    if (!bestIndices || bestIndices.length > Math.max(targetIndexCount * 1.35, indices32.length * 0.85)) {
      const { weldedIdx, invRemap } = weldIndicesByPosition(indices32, positions, workPos.count);
      if (weldedIdx.length >= 6) {
        const weldedTarget = Math.min(weldedIdx.length, targetIndexCount);
        const [wSimp] = MeshoptSimplifier.simplify(
          weldedIdx,
          positions,
          3,
          weldedTarget,
          1.5,
          ["Permissive"],
        );
        if (wSimp.length >= 3 && wSimp.length < (bestIndices ? bestIndices.length : indices32.length)) {
          for (let i = 0; i < wSimp.length; i++) {
            wSimp[i] = invRemap[wSimp[i]];
          }
          bestIndices = wSimp;
        }
      }

      if (!bestIndices || bestIndices.length > Math.max(targetIndexCount * 1.4, indices32.length * 0.85)) {
        const [sloppy] = MeshoptSimplifier.simplifySloppy(
          indices32,
          positions,
          3,
          null,
          targetIndexCount,
          1.0,
        );
        if (sloppy.length >= 3 && (!bestIndices || sloppy.length < bestIndices.length)) {
          bestIndices = sloppy;
        }
      }
    }

    if (!bestIndices || bestIndices.length < 3) {
      afterTris += origTris;
      afterVerts += origPos.count;
      if (workGeo !== origGeo) workGeo.dispose();
      continue;
    }

    const newTris = bestIndices.length / 3;
    if (newTris >= origTris && origGeo.index) {
      afterTris += origTris;
      afterVerts += origPos.count;
      if (workGeo !== origGeo) workGeo.dispose();
      continue;
    }

    const simplified = compactSimplifiedGeometry(workGeo, bestIndices);
    if (workGeo !== origGeo) workGeo.dispose();

    mesh.geometry = simplified;
    changed.push({ mesh, oldGeo: origGeo, newGeo: simplified });
    afterTris += simplified.index.count / 3;
    afterVerts += simplified.attributes.position.count;
  }

  return {
    beforeTris: Math.round(beforeTris),
    afterTris: Math.round(afterTris),
    beforeVerts,
    afterVerts,
    changed,
  };
}

/* ---------------------------------------------------------------- optimize */

function materialSignature(mat) {
  if (!mat) return "null";
  const texProps = [
    "map", "normalMap", "roughnessMap", "metalnessMap",
    "emissiveMap", "aoMap", "alphaMap",
  ];
  const texSig = texProps.map((k) => (mat[k] ? mat[k].uuid : "-")).join("|");
  const color = mat.color ? mat.color.getHexString() : "-";
  const emissive = mat.emissive ? mat.emissive.getHexString() : "-";
  return [
    mat.type,
    color,
    emissive,
    mat.emissiveIntensity ?? 1,
    Number(mat.roughness ?? 1).toFixed(3),
    Number(mat.metalness ?? 0).toFixed(3),
    Number(mat.opacity ?? 1).toFixed(3),
    Boolean(mat.transparent),
    Boolean(mat.flatShading),
    Boolean(mat.vertexColors),
    mat.side ?? THREE.FrontSide,
    texSig,
  ].join("::");
}

function reorderGeometryForMeshopt(geo) {
  if (!geo?.index || !geo.attributes?.position || !MeshoptEncoder.supported) return false;
  const idxAttr = geo.index;
  if (idxAttr.count < 6 || idxAttr.count % 3 !== 0) return false;

  const indices32 = new Uint32Array(idxAttr.array);
  const [remap, unique] = MeshoptEncoder.reorderMesh(indices32, true, true);
  if (!unique || unique < 3) return false;

  for (const name of Object.keys(geo.attributes)) {
    const attr = geo.getAttribute(name);
    if (!attr) continue;
    const itemSize = attr.itemSize;
    const ArrayCtor = attr.array?.constructor || Float32Array;
    const nextArr = new ArrayCtor(unique * itemSize);
    const nextAttr = new THREE.BufferAttribute(nextArr, itemSize, attr.normalized);

    for (let i = 0; i < remap.length; i++) {
      const target = remap[i];
      if (target === 0xffffffff) continue;
      for (let k = 0; k < itemSize; k++) {
        nextAttr.setComponent(target, k, attr.getComponent(i, k));
      }
    }
    geo.setAttribute(name, nextAttr);
  }

  const nextIdx = unique <= 65535 ? new Uint16Array(indices32) : indices32;
  geo.setIndex(new THREE.BufferAttribute(nextIdx, 1));
  return true;
}

/**
 * Optimize geometry & scene hierarchy:
 * - Weld duplicate vertices via BufferGeometryUtils.mergeVertices
 * - Reorder vertex cache & fetch order for Meshopt compression
 * - Strip unused attributes (uv1/uv2, tangent, vertex colors)
 * - Deduplicate identical materials
 * - Prune hidden meshes & empty non-bone hierarchy nodes
 * - Optionally merge static meshes that share the same material
 */
export async function optimizeScene(root, options = {}) {
  await MeshoptEncoder.ready.catch(() => {});
  const {
    weldVertices = true,
    stripUnused = true,
    dedupeMaterials = true,
    mergeStatic = false,
    pruneHidden = true,
  } = options;

  const before = measureModel(root);
  const undoActions = [];

  // Collect protected bones so we never prune skeleton joints
  const protectedNodes = new Set([root]);
  root.traverse((o) => {
    if (o.isBone) protectedNodes.add(o);
    if (o.isSkinnedMesh && o.skeleton) {
      for (const b of o.skeleton.bones) {
        let cur = b;
        while (cur) {
          protectedNodes.add(cur);
          if (cur === root) break;
          cur = cur.parent;
        }
      }
    }
  });

  // 1. Prune hidden meshes & empty non-bone container nodes
  if (pruneHidden) {
    const removed = [];
    const hiddenMeshes = [];
    root.traverse((o) => {
      if (o !== root && o.isMesh && !o.visible) hiddenMeshes.push(o);
    });
    for (const m of hiddenMeshes) {
      if (m.parent) {
        removed.push({ node: m, parent: m.parent });
        m.parent.remove(m);
      }
    }

    // Iteratively remove empty non-mesh leaf nodes (e.g., Sketchfab empty wrapper nodes)
    let prunedPass = true;
    while (prunedPass) {
      prunedPass = false;
      const leaves = [];
      root.traverse((o) => {
        if (
          o !== root &&
          !protectedNodes.has(o) &&
          !o.isMesh &&
          !o.isCamera &&
          !o.isLight &&
          o.children.length === 0
        ) {
          leaves.push(o);
        }
      });
      for (const leaf of leaves) {
        if (leaf.parent) {
          removed.push({ node: leaf, parent: leaf.parent });
          leaf.parent.remove(leaf);
          prunedPass = true;
        }
      }
    }

    if (removed.length) {
      undoActions.push({
        undo: () => {
          for (let i = removed.length - 1; i >= 0; i--) {
            removed[i].parent.add(removed[i].node);
          }
        },
        redo: () => {
          for (const r of removed) r.parent.remove(r.node);
        },
      });
    }
  }

  // 2. Geometry optimization (strip unused + weld + reorder + Uint16 indices)
  const geoChanges = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const origGeo = o.geometry;
    const hasMorphs = origGeo.morphAttributes && Object.keys(origGeo.morphAttributes).length > 0;
    if (hasMorphs) return;

    let geo = origGeo.clone();
    let changed = false;

    if (stripUnused) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const needsUv1 = mats.some((m) => m && (m.aoMap || m.lightMap));
      const needsNormalMap = mats.some((m) => m && m.normalMap);
      const needsColor = mats.some((m) => m && m.vertexColors);

      if (!needsUv1) {
        if (geo.attributes.uv1) { geo.deleteAttribute("uv1"); changed = true; }
        if (geo.attributes.uv2) { geo.deleteAttribute("uv2"); changed = true; }
      }
      if (!needsNormalMap && geo.attributes.tangent) {
        geo.deleteAttribute("tangent");
        changed = true;
      }
      if (!needsColor && geo.attributes.color) {
        geo.deleteAttribute("color");
        changed = true;
      }
    }

    if (weldVertices && !o.isSkinnedMesh) {
      const prevCount = geo.attributes.position?.count ?? 0;
      const wasIndexed = Boolean(geo.index);
      try {
        const welded = BufferGeometryUtils.mergeVertices(geo, 1e-4);
        const newCount = welded.attributes.position?.count ?? prevCount;
        if (!wasIndexed || newCount < prevCount) {
          geo.dispose();
          geo = welded;
          changed = true;
        } else {
          welded.dispose();
        }
      } catch {
        // Fallback if geometry has incompatible attributes
      }
    }

    if (geo.index && geo.groups.length <= 1) {
      try {
        if (reorderGeometryForMeshopt(geo)) changed = true;
      } catch {
        // Keep existing order if reorder fails
      }
    }

    if (geo.index && geo.index.array instanceof Uint32Array && geo.attributes.position.count <= 65535) {
      geo.setIndex(new THREE.BufferAttribute(new Uint16Array(geo.index.array), 1));
      changed = true;
    }

    if (changed) {
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      o.geometry = geo;
      geoChanges.push({ mesh: o, oldGeo: origGeo, newGeo: geo });
    } else {
      geo.dispose();
    }
  });

  if (geoChanges.length) {
    undoActions.push({
      undo: () => {
        for (const c of geoChanges) c.mesh.geometry = c.oldGeo;
      },
      redo: () => {
        for (const c of geoChanges) c.mesh.geometry = c.newGeo;
      },
    });
  }

  // 3. Deduplicate identical materials
  if (dedupeMaterials) {
    const sigMap = new Map();
    const matChanges = [];
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      if (Array.isArray(o.material)) {
        const oldMats = o.material.slice();
        let any = false;
        const newMats = oldMats.map((m) => {
          const sig = materialSignature(m);
          if (!sigMap.has(sig)) {
            sigMap.set(sig, m);
            return m;
          }
          const canonical = sigMap.get(sig);
          if (canonical !== m) any = true;
          return canonical;
        });
        if (any) {
          o.material = newMats;
          matChanges.push({ mesh: o, oldMat: oldMats, newMat: newMats });
        }
      } else {
        const sig = materialSignature(o.material);
        if (!sigMap.has(sig)) {
          sigMap.set(sig, o.material);
        } else {
          const canonical = sigMap.get(sig);
          if (canonical !== o.material) {
            matChanges.push({ mesh: o, oldMat: o.material, newMat: canonical });
            o.material = canonical;
          }
        }
      }
    });
    if (matChanges.length) {
      undoActions.push({
        undo: () => {
          for (const c of matChanges) c.mesh.material = c.oldMat;
        },
        redo: () => {
          for (const c of matChanges) c.mesh.material = c.newMat;
        },
      });
    }
  }

  // 4. Optional: Merge static meshes sharing the same material
  if (mergeStatic) {
    let hasSkinOrMorph = false;
    root.traverse((o) => {
      if (o.isSkinnedMesh || (o.geometry?.morphAttributes && Object.keys(o.geometry.morphAttributes).length)) {
        hasSkinOrMorph = true;
      }
    });

    if (!hasSkinOrMorph) {
      root.updateMatrixWorld(true);
      const invRoot = root.matrixWorld.clone().invert();
      const buckets = new Map();

      root.traverse((o) => {
        if (!o.isMesh || !o.visible || Array.isArray(o.material) || !o.geometry) return;
        const key = o.material.uuid;
        if (!buckets.has(key)) buckets.set(key, { material: o.material, meshes: [] });
        buckets.get(key).meshes.push(o);
      });

      const mergedNodes = [];
      const removedMeshes = [];

      for (const { material, meshes } of buckets.values()) {
        if (meshes.length < 2) continue;

        const baseAttrs = Object.keys(meshes[0].geometry.attributes).sort().join(",");
        let compatible = true;
        for (const m of meshes) {
          if (Object.keys(m.geometry.attributes).sort().join(",") !== baseAttrs) {
            compatible = false;
            break;
          }
        }
        if (!compatible) continue;

        const geosToMerge = [];
        for (const m of meshes) {
          let g = m.geometry.clone();
          for (const name of Object.keys(g.attributes)) {
            const attr = g.getAttribute(name);
            if (attr && attr.normalized) g.setAttribute(name, ensureFloatAttribute(attr));
          }
          if (!g.index) g = BufferGeometryUtils.mergeVertices(g, 1e-4);
          const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, m.matrixWorld);
          g.applyMatrix4(relMat);
          geosToMerge.push(g);
        }

        try {
          const mergedGeo = BufferGeometryUtils.mergeGeometries(geosToMerge, false);
          geosToMerge.forEach((g) => g.dispose());
          if (!mergedGeo) continue;

          if (mergedGeo.index && mergedGeo.index.array instanceof Uint32Array && mergedGeo.attributes.position.count <= 65535) {
            mergedGeo.setIndex(new THREE.BufferAttribute(new Uint16Array(mergedGeo.index.array), 1));
          }
          mergedGeo.computeBoundingBox();
          mergedGeo.computeBoundingSphere();

          const mergedMesh = new THREE.Mesh(mergedGeo, material);
          mergedMesh.name = `${material.name || "Merged"}_${mergedNodes.length + 1}`;
          mergedMesh.castShadow = true;
          mergedMesh.receiveShadow = true;

          for (const m of meshes) {
            if (m.parent) {
              removedMeshes.push({ mesh: m, parent: m.parent });
              m.parent.remove(m);
            }
          }
          root.add(mergedMesh);
          mergedNodes.push(mergedMesh);
        } catch {
          geosToMerge.forEach((g) => g.dispose());
        }
      }

      if (mergedNodes.length) {
        undoActions.push({
          undo: () => {
            for (const mn of mergedNodes) root.remove(mn);
            for (const rm of removedMeshes) rm.parent.add(rm.mesh);
          },
          redo: () => {
            for (const rm of removedMeshes) rm.parent.remove(rm.mesh);
            for (const mn of mergedNodes) root.add(mn);
          },
        });
      }
    }
  }

  const after = measureModel(root);

  return {
    before,
    after,
    undo: () => {
      for (let i = undoActions.length - 1; i >= 0; i--) undoActions[i].undo();
    },
    redo: () => {
      for (let i = 0; i < undoActions.length; i++) undoActions[i].redo();
    },
    hasChanges: undoActions.length > 0,
  };
}

/* --------------------------------------------------------------- compression */

function quantizeNormalAttr(attr) {
  if (!attr || attr.array instanceof Int8Array) return null;
  const arr = new Int8Array(attr.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < attr.count; i++) {
    v.fromBufferAttribute(attr, i).normalize();
    arr[i * 3 + 0] = THREE.MathUtils.clamp(Math.round(v.x * 127), -127, 127);
    arr[i * 3 + 1] = THREE.MathUtils.clamp(Math.round(v.y * 127), -127, 127);
    arr[i * 3 + 2] = THREE.MathUtils.clamp(Math.round(v.z * 127), -127, 127);
  }
  return new THREE.BufferAttribute(arr, 3, true);
}

function quantizeUvAttr(attr) {
  if (!attr || attr.array instanceof Uint16Array) return null;
  for (let i = 0; i < attr.count; i++) {
    const u = attr.getX(i);
    const v = attr.getY(i);
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  }
  const arr = new Uint16Array(attr.count * 2);
  for (let i = 0; i < attr.count; i++) {
    arr[i * 2 + 0] = Math.round(attr.getX(i) * 65535);
    arr[i * 2 + 1] = Math.round(attr.getY(i) * 65535);
  }
  return new THREE.BufferAttribute(arr, 2, true);
}

function canvasToBlobAsync(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`Failed to encode texture as ${mimeType}`));
      },
      mimeType,
      quality,
    );
  });
}

async function resizeAndEncodeTexture(tex, maxDim, mimeType, quality) {
  const img = tex.image;
  if (!img) return null;

  const srcW = img.width || img.videoWidth;
  const srcH = img.height || img.videoHeight;
  if (!srcW || !srcH) return null;

  const canvas = document.createElement("canvas");
  const scale = maxDim && maxDim > 0 ? Math.min(1, maxDim / Math.max(srcW, srcH)) : 1;
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  canvas.width = dstW;
  canvas.height = dstH;

  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (img.data) {
    const srcCanvas = document.createElement("canvas");
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const sCtx = srcCanvas.getContext("2d");
    const clamped = new Uint8ClampedArray(img.data.length);
    clamped.set(img.data);
    sCtx.putImageData(new ImageData(clamped, srcW, srcH), 0, 0);
    ctx.drawImage(srcCanvas, 0, 0, dstW, dstH);
  } else {
    ctx.drawImage(img, 0, 0, dstW, dstH);
  }

  // Use canvas.toBlob(mimeType, quality) so quality is actually applied & bytes are cached for GLB export
  const blob = await canvasToBlobAsync(canvas, mimeType, quality);
  const actualMime = blob.type || mimeType;
  const bytes = new Uint8Array(await blob.arrayBuffer());

  const prevPayload = encodedTexturePayloads.get(tex);
  if (
    prevPayload &&
    prevPayload.mimeType === actualMime &&
    prevPayload.width === dstW &&
    prevPayload.height === dstH &&
    prevPayload.quality === quality
  ) {
    return null;
  }

  const outImg = new Image();
  const objUrl = URL.createObjectURL(blob);
  outImg.src = objUrl;
  await outImg.decode().catch(() => {});
  URL.revokeObjectURL(objUrl);

  const newPayload = {
    bytes,
    mimeType: actualMime,
    width: dstW,
    height: dstH,
    quality,
  };

  return {
    oldImage: tex.image,
    oldMime: tex.userData?.mimeType,
    oldPayload: prevPayload || null,
    newImage: outImg.naturalWidth ? outImg : canvas,
    newMime: actualMime,
    newPayload,
    srcDims: `${srcW}×${srcH}`,
    dstDims: `${dstW}×${dstH}`,
  };
}

/**
 * Compress model geometry attributes and textures (downscale + WebP/JPEG with exact quality).
 */
export async function compressModel(root, options = {}) {
  const {
    quantize = true,
    maxTextureSize = 512,
    textureFormat = "image/webp",
    textureQuality = 0.82,
  } = options;

  const geoChanges = [];
  const texChanges = [];

  if (quantize) {
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const origGeo = o.geometry;
      const geo = origGeo.clone();
      let changed = false;

      if (geo.attributes.normal) {
        const qNorm = quantizeNormalAttr(geo.attributes.normal);
        if (qNorm) {
          geo.setAttribute("normal", qNorm);
          changed = true;
        }
      }
      if (geo.attributes.uv) {
        const qUv = quantizeUvAttr(geo.attributes.uv);
        if (qUv) {
          geo.setAttribute("uv", qUv);
          changed = true;
        }
      }
      if (geo.index && geo.index.array instanceof Uint32Array && geo.attributes.position?.count <= 65535) {
        geo.setIndex(new THREE.BufferAttribute(new Uint16Array(geo.index.array), 1));
        changed = true;
      }

      if (changed) {
        o.geometry = geo;
        geoChanges.push({ mesh: o, oldGeo: origGeo, newGeo: geo });
      } else {
        geo.dispose();
      }
    });
  }

  // Compress textures
  const seenTex = new Set();
  const texList = [];
  const texKeys = [
    "map", "normalMap", "roughnessMap", "metalnessMap",
    "emissiveMap", "aoMap", "alphaMap",
  ];
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const mat of mats) {
      if (!mat) continue;
      for (const k of texKeys) {
        const t = mat[k];
        if (t && !seenTex.has(t)) {
          seenTex.add(t);
          texList.push(t);
        }
      }
    }
  });

  for (const tex of texList) {
    try {
      const res = await resizeAndEncodeTexture(tex, maxTextureSize, textureFormat, textureQuality);
      if (res) {
        tex.image = res.newImage;
        tex.userData = { ...(tex.userData || {}), mimeType: res.newMime };
        encodedTexturePayloads.set(tex, res.newPayload);
        tex.needsUpdate = true;
        texChanges.push({ tex, ...res });
      }
    } catch {
      // Skip compressed or unreadable textures gracefully
    }
  }

  return {
    quantizedMeshes: geoChanges.length,
    compressedTextures: texChanges.length,
    hasChanges: geoChanges.length > 0 || texChanges.length > 0,
    undo: () => {
      for (const c of geoChanges) c.mesh.geometry = c.oldGeo;
      for (const t of texChanges) {
        t.tex.image = t.oldImage;
        if (t.oldMime === undefined) delete t.tex.userData?.mimeType;
        else t.tex.userData.mimeType = t.oldMime;
        setEncodedTexturePayload(t.tex, t.oldPayload);
        t.tex.needsUpdate = true;
      }
    },
    redo: () => {
      for (const c of geoChanges) c.mesh.geometry = c.newGeo;
      for (const t of texChanges) {
        t.tex.image = t.newImage;
        t.tex.userData = { ...(t.tex.userData || {}), mimeType: t.newMime };
        setEncodedTexturePayload(t.tex, t.newPayload);
        t.tex.needsUpdate = true;
      }
    },
  };
}

/* ----------------------------------------------------- GLB Meshopt Packer */

const COMP_BYTE_SIZE = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

const TYPE_NUM_COMPS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

function pad4(n) {
  return (n + 3) & ~3;
}

function addExtension(json, name, required = false) {
  if (!json.extensionsUsed) json.extensionsUsed = [];
  if (!json.extensionsUsed.includes(name)) json.extensionsUsed.push(name);
  if (required) {
    if (!json.extensionsRequired) json.extensionsRequired = [];
    if (!json.extensionsRequired.includes(name)) json.extensionsRequired.push(name);
  }
}

function stripRedundantExtras(obj) {
  if (!obj || typeof obj !== "object" || !obj.extras) return;
  delete obj.extras.__origTx;
  delete obj.extras.__savedMap;
  const keys = Object.keys(obj.extras);
  if (keys.length === 0 || (keys.length === 1 && keys[0] === "name" && obj.extras.name === obj.name)) {
    delete obj.extras;
  }
}

function parseGLB(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) throw new Error("Invalid GLB magic header");

  const jsonLen = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== 0x4e4f534a) throw new Error("Missing GLB JSON chunk");

  const jsonBytes = new Uint8Array(arrayBuffer, 20, jsonLen);
  const json = JSON.parse(new TextDecoder().decode(jsonBytes));

  let bin = new Uint8Array(0);
  const binHeaderOffset = 20 + jsonLen;
  if (binHeaderOffset + 8 <= arrayBuffer.byteLength) {
    const binLen = view.getUint32(binHeaderOffset, true);
    const binType = view.getUint32(binHeaderOffset + 4, true);
    if (binType === 0x004e4942) {
      bin = new Uint8Array(arrayBuffer, binHeaderOffset + 8, binLen);
    }
  }
  return { json, bin };
}

function buildGLB(json, binBytes) {
  const jsonStr = JSON.stringify(json);
  const rawJsonBytes = new TextEncoder().encode(jsonStr);
  const jsonPaddedLen = pad4(rawJsonBytes.length);
  const binPaddedLen = pad4(binBytes.length);
  const hasBin = binBytes.length > 0;
  const totalLen = 12 + 8 + jsonPaddedLen + (hasBin ? 8 + binPaddedLen : 0);

  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);

  // Header
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);

  // JSON chunk
  view.setUint32(12, jsonPaddedLen, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(rawJsonBytes, 20);
  for (let i = rawJsonBytes.length; i < jsonPaddedLen; i++) out[20 + i] = 0x20; // space padding

  // BIN chunk
  if (hasBin) {
    const binHeader = 20 + jsonPaddedLen;
    view.setUint32(binHeader, binPaddedLen, true);
    view.setUint32(binHeader + 4, 0x004e4942, true); // 'BIN\0'
    out.set(binBytes, binHeader + 8);
  }

  return out.buffer;
}

/**
 * Post-process an exported GLB ArrayBuffer:
 * - Inject quality-controlled texture blobs from compressModel
 * - Strip redundant editor/exporter extras
 * - Downcast UINT32 indices to UINT16 where vertex count <= 65535
 * - Apply Meshopt attribute filtering (EXPONENTIAL / OCTAHEDRAL) & EXT_meshopt_compression
 */
export async function compressGLBBuffer(arrayBuffer, options = {}) {
  const { quantize = true, markerToPayload = null } = options;
  await MeshoptEncoder.ready;

  const { json, bin } = parseGLB(arrayBuffer);
  if (!json.bufferViews || !json.bufferViews.length) return arrayBuffer;

  // Map marked textures back to their original names & collect custom image blobs
  const imageReplacementMap = new Map();
  if (markerToPayload && markerToPayload.size && json.textures) {
    for (const texDef of json.textures) {
      if (!texDef.name) continue;
      const entry = markerToPayload.get(texDef.name);
      if (!entry) continue;
      if (entry.origName) texDef.name = entry.origName;
      else delete texDef.name;

      const imgIdx = texDef.source ?? texDef.extensions?.EXT_texture_webp?.source;
      if (imgIdx !== undefined && entry.payload) {
        imageReplacementMap.set(imgIdx, entry.payload);
      }
    }
  }

  // Strip redundant extras on nodes/meshes/materials/scenes
  for (const arr of [json.nodes, json.meshes, json.materials, json.scenes, json.animations]) {
    if (Array.isArray(arr)) arr.forEach(stripRedundantExtras);
  }

  // Identify bufferView roles
  const bvToImage = new Map();
  if (json.images) {
    json.images.forEach((im, idx) => {
      if (im.bufferView !== undefined) bvToImage.set(im.bufferView, idx);
    });
  }

  const bvToAccessors = new Map();
  if (json.accessors) {
    for (const acc of json.accessors) {
      if (acc.bufferView === undefined) continue;
      if (!bvToAccessors.has(acc.bufferView)) bvToAccessors.set(acc.bufferView, []);
      bvToAccessors.get(acc.bufferView).push(acc);
    }
  }

  const accessorRole = new Map();
  const nonTriIndexAccessors = new Set();

  if (json.meshes) {
    for (const m of json.meshes) {
      for (const p of m.primitives || []) {
        const mode = p.mode ?? 4;
        if (p.indices !== undefined) {
          accessorRole.set(p.indices, "INDEX");
          if (mode !== 4) nonTriIndexAccessors.add(p.indices);
        }
        if (p.attributes) {
          for (const [attrName, accIdx] of Object.entries(p.attributes)) {
            if (attrName === "POSITION") accessorRole.set(accIdx, "POSITION");
            else if (attrName === "NORMAL") accessorRole.set(accIdx, "NORMAL");
            else if (attrName.startsWith("TEXCOORD")) accessorRole.set(accIdx, "TEXCOORD");
            else if (attrName.startsWith("COLOR")) accessorRole.set(accIdx, "COLOR");
            else accessorRole.set(accIdx, "ATTR");
          }
        }
      }
    }
  }

  if (json.animations) {
    for (const anim of json.animations) {
      for (const sampler of anim.samplers || []) {
        if (sampler.input !== undefined) accessorRole.set(sampler.input, "ANIM_INPUT");
        if (sampler.output !== undefined) accessorRole.set(sampler.output, "ANIM_OUTPUT");
      }
    }
  }

  if (json.skins) {
    for (const skin of json.skins) {
      if (skin.inverseBindMatrices !== undefined) accessorRole.set(skin.inverseBindMatrices, "IBM");
    }
  }

  const outChunks = [];
  let binOffset = 0;
  let fallbackOffset = 0;
  let usedMeshopt = false;
  let usedQuantization = false;

  const appendBinChunk = (bytes) => {
    const paddedPad = pad4(binOffset) - binOffset;
    if (paddedPad > 0) {
      outChunks.push(new Uint8Array(paddedPad));
      binOffset += paddedPad;
    }
    const start = binOffset;
    outChunks.push(bytes);
    binOffset += bytes.length;
    return start;
  };

  for (let bvIdx = 0; bvIdx < json.bufferViews.length; bvIdx++) {
    const bv = json.bufferViews[bvIdx];
    const origSlice = new Uint8Array(
      bin.buffer,
      bin.byteOffset + (bv.byteOffset || 0),
      bv.byteLength,
    );

    // 1. Images: swap with quality-encoded bytes if present & smaller (or format changed)
    if (bvToImage.has(bvIdx)) {
      const imgIdx = bvToImage.get(bvIdx);
      const rep = imageReplacementMap.get(imgIdx);
      let imgBytes = origSlice;
      if (rep && rep.bytes?.length) {
        const sameMime = json.images[imgIdx].mimeType === rep.mimeType;
        // If same format & GLTFExporter somehow produced smaller bytes, keep smaller
        if (!sameMime || rep.bytes.length <= origSlice.length) {
          imgBytes = rep.bytes;
          json.images[imgIdx].mimeType = rep.mimeType;
        }
      }
      const newOff = appendBinChunk(imgBytes);
      bv.buffer = 0;
      bv.byteOffset = newOff;
      bv.byteLength = imgBytes.length;
      continue;
    }

    // 2. Accessor bufferViews: check if eligible for Meshopt compression
    const accs = bvToAccessors.get(bvIdx) || [];
    const acc = accs[0];
    const isSingleLayout = accs.length === 1 && (acc.byteOffset || 0) === 0;

    if (!isSingleLayout || !acc || !MeshoptEncoder.supported) {
      const newOff = appendBinChunk(origSlice);
      bv.buffer = 0;
      bv.byteOffset = newOff;
      bv.byteLength = origSlice.length;
      continue;
    }

    const accIdx = json.accessors.indexOf(acc);
    const role = accessorRole.get(accIdx) || "OTHER";
    let compSize = COMP_BYTE_SIZE[acc.componentType] || 4;
    const numComps = TYPE_NUM_COMPS[acc.type] || 1;
    const count = acc.count;

    // 2A. Index buffer (ELEMENT_ARRAY_BUFFER)
    if (bv.target === 34963 || role === "INDEX") {
      let idxBytes = origSlice.subarray(0, count * compSize);

      // Downcast Uint32 indices -> Uint16 if max index fits in 16 bits
      if (acc.componentType === 5125 && count > 0) {
        const u32 = new Uint32Array(
          idxBytes.buffer,
          idxBytes.byteOffset,
          count,
        );
        let maxIdx = 0;
        for (let k = 0; k < u32.length; k++) {
          if (u32[k] > maxIdx) maxIdx = u32[k];
        }
        if (maxIdx <= 65535) {
          const u16 = new Uint16Array(u32);
          idxBytes = new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength);
          acc.componentType = 5123;
          compSize = 2;
        }
      }

      const mode = count % 3 === 0 && !nonTriIndexAccessors.has(accIdx) ? "TRIANGLES" : "INDICES";
      let compressed = null;
      if (count >= 12 && (compSize === 2 || compSize === 4)) {
        try {
          compressed = MeshoptEncoder.encodeGltfBuffer(idxBytes, count, compSize, mode);
        } catch {
          compressed = null;
        }
      }

      // Only wrap in EXT_meshopt_compression when it reduces total GLB size (accounts for ~110B JSON overhead)
      if (compressed && compressed.length + 110 < origSlice.length) {
        const cOff = appendBinChunk(compressed);
        const fbAligned = pad4(fallbackOffset);
        const rawUncompLen = count * compSize;
        bv.buffer = 1;
        bv.byteOffset = fbAligned;
        bv.byteLength = rawUncompLen;
        bv.extensions = {
          ...(bv.extensions || {}),
          EXT_meshopt_compression: {
            buffer: 0,
            byteOffset: cOff,
            byteLength: compressed.length,
            byteStride: compSize,
            mode,
            count,
          },
        };
        fallbackOffset = fbAligned + rawUncompLen;
        usedMeshopt = true;
      } else {
        const newOff = appendBinChunk(idxBytes);
        bv.buffer = 0;
        bv.byteOffset = newOff;
        bv.byteLength = idxBytes.length;
      }
      continue;
    }

    // 2B. Vertex attributes, skin IBMs, and animation keyframes
    const origElemSize = bv.byteStride || compSize * numComps;
    let elemSize = origElemSize;
    let payload = origSlice.subarray(0, count * elemSize);
    let filterName = null;
    let nextCompType = acc.componentType;
    let nextNormalized = acc.normalized;
    let clearMinMax = false;

    if (quantize && count >= 4 && acc.componentType === 5126) {
      if (role === "POSITION" && elemSize === 12) {
        const f32 = new Float32Array(count * 3);
        f32.set(new Float32Array(payload.buffer, payload.byteOffset, count * 3));
        try {
          payload = MeshoptEncoder.encodeFilterExp(f32, count, 12, 12, "SharedComponent");
          filterName = "EXPONENTIAL";
        } catch {
          // Keep unfiltered float32 on error
        }
      } else if (role === "NORMAL" && elemSize === 12) {
        const srcF32 = new Float32Array(payload.buffer, payload.byteOffset, count * 3);
        const f32x4 = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) {
          f32x4[i * 4 + 0] = srcF32[i * 3 + 0];
          f32x4[i * 4 + 1] = srcF32[i * 3 + 1];
          f32x4[i * 4 + 2] = srcF32[i * 3 + 2];
        }
        try {
          payload = MeshoptEncoder.encodeFilterOct(f32x4, count, 4, 8);
          elemSize = 4;
          nextCompType = 5120; // BYTE
          nextNormalized = true;
          clearMinMax = true;
          filterName = "OCTAHEDRAL";
        } catch {
          // Keep original normals on error
        }
      } else if (role === "TEXCOORD" && elemSize === 8) {
        const srcF32 = new Float32Array(payload.buffer, payload.byteOffset, count * 2);
        let inUnitRange = true;
        for (let k = 0; k < srcF32.length; k++) {
          if (srcF32[k] < 0 || srcF32[k] > 1) {
            inUnitRange = false;
            break;
          }
        }
        if (inUnitRange) {
          const u16 = new Uint16Array(count * 2);
          for (let k = 0; k < srcF32.length; k++) {
            u16[k] = Math.round(srcF32[k] * 65535);
          }
          payload = new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength);
          elemSize = 4;
          nextCompType = 5123; // UNSIGNED_SHORT
          nextNormalized = true;
          clearMinMax = true;
        } else {
          const f32 = new Float32Array(srcF32);
          try {
            payload = MeshoptEncoder.encodeFilterExp(f32, count, 8, 12, "SharedComponent");
            filterName = "EXPONENTIAL";
          } catch {
            // Keep unfiltered
          }
        }
      } else if (role === "ANIM_OUTPUT" && (elemSize === 12 || elemSize === 16)) {
        const f32 = new Float32Array(count * (elemSize / 4));
        f32.set(new Float32Array(payload.buffer, payload.byteOffset, f32.length));
        try {
          payload = MeshoptEncoder.encodeFilterExp(f32, count, elemSize, 12, "Separate");
          filterName = "EXPONENTIAL";
        } catch {
          // Keep unfiltered
        }
      }
    }

    let compressed = null;
    if (elemSize > 0 && elemSize <= 256 && elemSize % 4 === 0 && count >= 4) {
      try {
        compressed = MeshoptEncoder.encodeVertexBufferLevel(payload, count, elemSize, 3, 1);
      } catch {
        compressed = null;
      }
    }

    const applyMutatedAccessor = () => {
      acc.componentType = nextCompType;
      if (nextNormalized) acc.normalized = true;
      if (clearMinMax) {
        delete acc.min;
        delete acc.max;
      }
      if (bv.target === 34962) bv.byteStride = elemSize;
      if (nextCompType === 5120 || (nextCompType === 5123 && nextNormalized && acc.type === "VEC2")) {
        usedQuantization = true;
      }
    };

    if (compressed && compressed.length + 110 < origSlice.length && (filterName || compressed.length < payload.length)) {
      applyMutatedAccessor();
      const cOff = appendBinChunk(compressed);
      const fbAligned = pad4(fallbackOffset);
      const rawUncompLen = count * elemSize;
      bv.buffer = 1;
      bv.byteOffset = fbAligned;
      bv.byteLength = rawUncompLen;
      const extDef = {
        buffer: 0,
        byteOffset: cOff,
        byteLength: compressed.length,
        byteStride: elemSize,
        mode: "ATTRIBUTES",
        count,
      };
      if (filterName) extDef.filter = filterName;
      bv.extensions = { ...(bv.extensions || {}), EXT_meshopt_compression: extDef };
      fallbackOffset = fbAligned + rawUncompLen;
      usedMeshopt = true;
    } else if (!filterName && payload.length < origSlice.length) {
      applyMutatedAccessor();
      const newOff = appendBinChunk(payload);
      bv.buffer = 0;
      bv.byteOffset = newOff;
      bv.byteLength = payload.length;
    } else {
      if (acc.componentType === 5120 || (acc.componentType === 5123 && acc.normalized && acc.type === "VEC2")) {
        usedQuantization = true;
      }
      const newOff = appendBinChunk(origSlice);
      bv.buffer = 0;
      bv.byteOffset = newOff;
      bv.byteLength = origSlice.length;
    }
  }

  // Reassemble binary chunk
  const binBytes = new Uint8Array(binOffset);
  let cursor = 0;
  for (const chunk of outChunks) {
    binBytes.set(chunk, cursor);
    cursor += chunk.length;
  }

  json.buffers = [{ byteLength: pad4(binBytes.length) }];
  if (usedMeshopt) {
    json.buffers.push({
      byteLength: pad4(fallbackOffset),
      extensions: { EXT_meshopt_compression: { fallback: true } },
    });
    addExtension(json, "EXT_meshopt_compression", true);
  }
  if (usedQuantization) {
    addExtension(json, "KHR_mesh_quantization", true);
  }

  return buildGLB(json, binBytes);
}

/* ------------------------------------------------------------------- export */

export async function exportGLB(root, animations = [], options = {}) {
  const { binary = true, compress = true, quantize = true } = options;

  // Tag any textures with quality-controlled compressed bytes temporarily via unique name
  const markerToPayload = new Map();
  const renamedTextures = [];
  let markerCounter = 0;

  if (binary && compress) {
    const seen = new Set();
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (!m) continue;
        for (const k of Object.keys(m)) {
          const val = m[k];
          if (val && val.isTexture && !seen.has(val)) {
            seen.add(val);
            const payload = encodedTexturePayloads.get(val);
            if (payload) {
              const marker = `__mv_tex_${markerCounter++}`;
              renamedTextures.push({ tex: val, origName: val.name });
              markerToPayload.set(marker, { origName: val.name || "", payload });
              val.name = marker;
            }
          }
        }
      }
    });
  }

  let result;
  try {
    result = await gltfExporter.parseAsync(root, {
      binary,
      onlyVisible: true,
      animations: animations || [],
    });
  } finally {
    for (const r of renamedTextures) {
      r.tex.name = r.origName;
    }
  }

  if (binary) {
    const finalBuf = compress
      ? await compressGLBBuffer(result, { quantize, markerToPayload })
      : result;
    const blob = new Blob([finalBuf], { type: "model/gltf-binary" });
    return { blob, byteLength: blob.size, buffer: finalBuf };
  }

  const json = JSON.stringify(result, null, 2);
  const blob = new Blob([json], { type: "model/gltf+json" });
  return { blob, byteLength: blob.size };
}
