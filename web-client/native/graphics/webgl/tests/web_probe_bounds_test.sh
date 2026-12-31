#!/usr/bin/env bash
# Test the engine cell transitions and probe math without a client or GPU.
set -euo pipefail
tests=$(cd "$(dirname "$0")" && pwd)
src="$tests/../../../source/engine"
graphics="$src/client/library/clientGraphics"
math="$src/shared/library/sharedMath"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

sed -n '/^AxialBox::AxialBox() /,/^}/p; /^AxialBox::AxialBox ( Vector const/,/^}/p
  /^void AxialBox::clear /,/^}/p; /^void AxialBox::add\(Min\|Max\)\? ( Vector const/,/^}/p
  /^bool AxialBox::isEmpty /,/^}/p' "$math/src/shared/core/AxialBox.cpp" > "$scratch/box.inc"
sed -n '/^ReflectionProbeManager::ProbeEntry::ProbeEntry()/,/^}/p
  /^bool ReflectionProbeManager::isSupported()/,/^}/p
  /^bool ReflectionProbeManager::computeCellWorldBounds(/,/^}/p
  /^int ReflectionProbeManager::fillBoxProjIblConstants(/,/^}/p' \
  "$graphics/src/shared/NextGen/ReflectionProbeManager.cpp" > "$scratch/probe.inc"
sed -n '/^extern "C" .* swgWebLighting.*Probe(/p
  /^void ShaderPrimitiveSorter::Phase::pushCell()/,/^using namespace ShaderPrimitiveSorterNamespace;/p
  /^ShaderPrimitiveSorterNamespace::FogData::FogData(/,/^}/p
  /^void ShaderPrimitiveSorter::pushCell(/,/^}/p; /^void ShaderPrimitiveSorter::popCell()/,/^}/p' \
  "$graphics/src/shared/ShaderPrimitiveSorter.cpp" > "$scratch/sorter.inc"
sed -n '/^extern "C" bool swgWebLightingNeedsProbe()/,/^}/p
  /^extern "C" void swgWebLightingProbe(/,/^}/p' "$tests/../draw/WebLighting.inc" > "$scratch/renderer.inc"
for hooks in 1 0; do
  "${CXX:-c++}" -std=c++14 -Wall -Wextra -Werror -DPLATFORM_WASM=1 -DWITH_HOOKS="$hooks" \
    -I"$scratch" -I"$math/include/public" -I"$graphics/include/public" -I"$graphics/src/shared" \
    "$tests/web_probe_bounds_test.cpp" -o "$scratch/probe"
  "$scratch/probe"
done
