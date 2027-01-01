# Wave 3 Animation Integration Guide (`clientSkeletalAnimation` + `clientGame`)

All line numbers verified against `${SWG_NEXTGEN}` on 2026-12-19.
Standalone wire header: [`AnimNextGenWire.h`](AnimNextGenWire.h).
Draft unified diff: [`anim_wave3.diff`](anim_wave3.diff).
Machine-readable notes: [`anim_wire_notes.json`](anim_wire_notes.json).

> **Note:** Live engine `.cpp`/`.h` files are NOT edited here while Wave 1 finishes. Apply `anim_wave3.diff` during Wave 3 integration after Wave 1 merges.

---

## 1. `Skeleton.cpp:1468-1485` — Transform Modifier Pipeline (Foot IK + Procedural Pose + Ragdoll)

**File:** `src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/Skeleton.cpp`

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| `m_transformModifierMap` setup | `1383-1397` | Sets `modifierIt = begin()`, `modifierItPtr = &modifierIt` | Reuse existing `TransformModifier` mechanism! |
| Modifier dispatch loop | `1468-1485` | `while (modifierItPtr && ((*modifierItPtr)->first == globalTransformIndex))` calls `modifier->modifyTransform(...)` | **Safety fix:** Before the `==` loop, skip any stale entry with `(*modifierItPtr)->first < globalTransformIndex` so a modifier registered on a skipped joint cannot stall later modifiers. |
| Post-segment hardpoints | `1489` | Computes hardpoints from final `m_jointToRootTransforms` | Run post-solve Foot IK (`solveFootIk`), procedural breathing/lean (`evaluateProceduralPose`), and cosmetic ragdoll world-to-root override right before line `1489` so attached weapons/shields/capes stay locked to IK-adjusted hands/shoulders! |

---

## 2. `CreatureController.cpp` — Posture Death Trigger & Ground Normal Feed

**File:** `src/engine/client/library/clientGame/src/shared/controller/CreatureController.cpp`

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| `CreatureController::realAlter(float deltaTime)` | `223-310` | Calculates `terrainHeight`, `terrainNormal`, `m_isSwimming`, `waterHeight` at line `307` | Feed `terrainNormal`, `m_isSwimming`, `getCurrentSpeed()`, and exertion into `CharacterAnimNextGenState` (disables Foot IK cleanly while swimming/riding mount) |
| `Postures::Dead` (swim state path) | `546` | Maps dead/incapacitated/knockedDown swimming state | Suppress ragdoll while swimming (or switch to buoyancy mode) |
| `Postures::Dead` (set posture message) | `763` | Calls `ownerObject->setVisualPosture(posture)` at line `750` (and debug tracking at `763-766`) | Trigger `beginCosmeticDeathRagdoll(...)` on transition into `Postures::Dead` (strictly client-side visual bone override; authoritative `Object` capsule untouched!) |

---

## 3. `SoftwareBlendSkeletalShaderPrimitive.cpp` — Dynamic `TAG_BLTS` Morphs & XPBD Cloth

**Files:**
- `src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SoftwareBlendSkeletalShaderPrimitive.cpp`
- `src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SkeletalMeshGeneratorTemplate.cpp` (`TAG_BLTS` loaded at lines `70`, `2354`, `2671`, `3050`; hardpoint deformation at `3371-3388`)

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| `alter(real deltaTime)` | `423-426` | Only calls `return m_shader->alter(deltaTime);` | Advance `XpbdClothSolver::step(...)` for cape/robe/tail primitives when `enableXpbdCloth` is active |
| `skinData(...)` | `1380-1460` | Skins directly from immutable `m_sourceVectors` into `VertexBufferWriteIterator` | When dynamic `TAG_BLTS` morph weights are non-zero, blend sparse deltas via `evaluateDynamicMorphs(...)` into per-instance scratch arrays before skinning so shared template buffers remain untouched |
| `calculateBoundingBox(...)` | `615-661` | Computes AABB from `m_sourceVectors` | Account for cloth particle bounds if XPBD cloth is active so capes never frustum-cull prematurely |
| `calculateSkinnedGeometryNow()` | `806-842` | Evaluates CPU-skinned vertex positions | Mirror morph/cloth vertex source when `enableDynamicTagBltsMorphs` is enabled |

---

## 4. `SkeletalAppearance2.cpp:1452-1487` — Cosmetic Hit-Stop Seam

Shared seam with GameFeel (`CosmeticHitStop.h:109`):
```cpp
float const visualDt = swg::nextgen::wave3::GameFeelNextGenWireBridge::instance()
    .resolveVisualAlterDt(getOwner() ? getOwner()->getNetworkId().getValue() : 0u, deltaTime);
m_animationResolver->alter(visualDt);
```
See [`GameFeelWireGuide.md`](GameFeelWireGuide.md) for the exact diff hunk.
