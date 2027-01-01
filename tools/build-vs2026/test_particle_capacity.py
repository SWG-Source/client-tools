"""Exercise the complete emitter loop and pool predicates without game assets or a renderer."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
PARTICLES = ROOT / "src/engine/client/library/clientParticle/src/shared"


def method(path, signature):
    source = path.read_text(encoding="latin1")
    start = source.index(signature)
    return source[start:source.index("\n}\n", start) + 2]


# Substitute only the renderer, allocation and game state. Use a small budget
# to distinguish user-limited, priority and globally exhausted emitters.
HARNESS = r"""
#include <cassert>
#include <cmath>
#include <limits>
#include <stddef.h>
#include <vector>
#define DEBUG_FATAL(test, msg) assert(!(test))
namespace Random {
    int calls;
    int random(int lo, int hi) { assert(lo == hi); return lo; }
    float randomReal(float, float) { return 0.125f * (1 + calls++ % 8); }
}
struct Pool {
    int count;
    bool isFull() const { return count >= 10; }
} pool;
struct ParticleEffectAppearance { static int getGlobalUserLimit() { return 4; } };
namespace ParticleQuadNamespace { const int s_normalParticleMax = 6, s_priorityParticleMax = 8; }
struct ParticleQuad {
    static int getGlobalCount() { return pool.count; }
    static bool isParticlePoolFull(bool priority);
};
struct ParticleMesh { static bool isParticlePoolFull(); };
Pool* m_memoryBlockManager = &pool;
struct Rate { float value = 0; float getValue(int, float) const { return value; } };
struct ParticleEmitterDescription {
    enum { G_rate, G_distance } m_generationType = G_rate;
    bool m_emitterOneShot = false, m_emitterLoopImmediately = false, m_firstParticleImmediately = false;
    int m_emitterOneShotMin = 2, m_emitterOneShotMax = 2;
    float m_emitterMaxParticles = 32;
    Rate m_particleGenerationRate;
};
enum Kind { quad, priorityQuad, mesh };
struct ParticleEmitter {
    Kind kind;
    ParticleEmitterDescription m_particleEmitterDescription;
    std::vector<float> particles;
    std::vector<float>* m_particles = &particles;
    float m_newParticles = 0, m_lodPercent = 1, m_accumulatedDistance = 0;
    int m_iterParticleGenerationRate = 0, attempts = 0;
    bool m_frameFirst = false;
    float getAgePercent() const { return 0.5f; }
    const ParticleEmitter& getParentParticleEffectAppearance() const { return *this; }
    float scale = 1;
    float getScale_w() const { return scale; }
    explicit ParticleEmitter(Kind which) : kind(which) { Random::calls = 0; }
    void createNewParticles(float dt);
    void createSingleParticle(float dt) {
        // A count outside this range can leave the emitter loop spinning.
        assert(std::isfinite(m_newParticles) && m_newParticles - 1.0f < m_newParticles);
        ++attempts;
        if (kind == mesh ? ParticleMesh::isParticlePoolFull()
                         : ParticleQuad::isParticlePoolFull(kind == priorityQuad))
            return;
        ++pool.count;
        particles.push_back(dt);
    }
};
"""

COUNTDOWN = r"""
int main() {
    // Complete the invalid frame and restore emission on the next valid one.
    for (float input : {std::numeric_limits<float>::quiet_NaN(),
                        std::numeric_limits<float>::infinity(), 33554432.0f}) {
        pool.count = 0;
        ParticleEmitter emitter(quad);
        emitter.m_particleEmitterDescription.m_emitterMaxParticles = 1;
        emitter.m_newParticles = input;
        emitter.createNewParticles(1);
        assert(emitter.m_newParticles == 0);
        assert(emitter.particles.size() == (std::isnan(input) ? 0u : 1u));

        emitter.particles.clear();
        pool.count = 0;
        emitter.m_particleEmitterDescription.m_particleGenerationRate.value = 1;
        emitter.createNewParticles(1);
        assert(emitter.particles.size() == 1 && emitter.m_newParticles == 0);
    }

    // A stationary emitter at zero rate produces 0/0. A moving one at zero
    // scale produces infinity. Both must leave a usable pending count.
    for (bool moving : {false, true}) {
        pool.count = 0;
        ParticleEmitter emitter(mesh);
        auto& settings = emitter.m_particleEmitterDescription;
        settings.m_generationType = ParticleEmitterDescription::G_distance;
        settings.m_emitterMaxParticles = 1;
        settings.m_particleGenerationRate.value = moving ? 1 : 0;
        emitter.m_accumulatedDistance = moving ? 1 : 0;
        emitter.scale = moving ? 0 : 1;
        emitter.createNewParticles(1);
        assert(emitter.m_newParticles == 0 && emitter.m_accumulatedDistance == 0);
        assert(emitter.particles.size() == (moving ? 1u : 0u));
    }

    pool.count = 0;
    ParticleEmitter ordinary(quad);
    ordinary.m_newParticles = 0.25f;
    ordinary.createNewParticles(1);
    assert(ordinary.m_newParticles == 0.25f && ordinary.attempts == 0);
    ordinary.m_particleEmitterDescription.m_particleGenerationRate.value = 3.5f;
    ordinary.createNewParticles(1);
    assert(ordinary.m_newParticles == 0.75f && ordinary.particles.size() == 3);
}
"""

CAPACITY = r"""
int main() {
    for (Kind kind : {quad, priorityQuad, mesh}) {
        const int cap = kind == mesh ? 10 : (kind == priorityQuad ? 8 : 4);

        // A nonzero distance at zero generation rate produces infinity.
        // The emitter has local space but the pool cannot accept even one.
        pool.count = cap;
        ParticleEmitter blocked(kind);
        blocked.m_particleEmitterDescription.m_generationType = ParticleEmitterDescription::G_distance;
        blocked.m_accumulatedDistance = 1;
        blocked.createNewParticles(1);
        assert(blocked.particles.empty() && blocked.attempts == 1 && Random::calls == 1);
        assert(blocked.m_newParticles == 0 && blocked.m_accumulatedDistance == 0);

        // Two successful draws, one failed allocation, no further attempts.
        // On the next frame the pool has room and fractional credit survives.
        pool.count = cap - 2;
        ParticleEmitter partial(kind);
        partial.m_newParticles = 999999.75f;
        partial.createNewParticles(1);
        assert(partial.attempts == 3 && Random::calls == 3 && partial.m_newParticles == 0.75f);
        assert((partial.particles == std::vector<float>{0.125f, 0.25f}));
        pool.count = 2;
        partial.m_particleEmitterDescription.m_particleGenerationRate.value = 0.25f;
        partial.createNewParticles(1);
        assert(partial.m_newParticles == 0 && partial.particles.size() == 3);
        assert(partial.particles.back() == 0.5f && Random::calls == 4);

        // The emitter limit can stop creation before a second allocation.
        pool.count = 0;
        ParticleEmitter local(kind);
        local.m_particleEmitterDescription.m_emitterMaxParticles = 1;
        local.m_newParticles = 30.25f;
        local.createNewParticles(1);
        assert(local.attempts == 1 && Random::calls == 1 && local.m_newParticles == 0.25f);

        // One-shot emissions use the same start time and draw no jitter.
        // A blocked first frame leaves the emitter empty and able to retry.
        pool.count = cap;
        ParticleEmitter once(kind);
        once.m_particleEmitterDescription.m_emitterOneShot = true;
        once.createNewParticles(0.5f);
        assert(once.attempts == 1 && once.particles.empty() && once.m_newParticles == 0);
        pool.count = 0;
        once.createNewParticles(0.5f);
        assert((once.particles == std::vector<float>{0.5f, 0.5f}) && Random::calls == 0);
    }
}
"""


def exercise(scenario):
    compiler = shutil.which("cl.exe") or shutil.which("c++")
    if not compiler:
        raise unittest.SkipTest("C++17 compiler required for the particle capacity test")
    methods = [
        method(PARTICLES / "ParticleQuad.cpp", "bool ParticleQuad::isParticlePoolFull("),
        method(PARTICLES / "ParticleMesh.cpp", "bool ParticleMesh::isParticlePoolFull("),
        method(PARTICLES / "ParticleEmitter.cpp", "void ParticleEmitter::createNewParticles("),
    ]
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "capacity.cpp"
        path.write_text("\n".join([HARNESS, *methods, scenario]), encoding="ascii")
        program = path.with_suffix(".exe")
        if Path(compiler).name.lower() == "cl.exe":
            flags = ["/nologo", "/std:c++17", "/O2", "/EHsc", "/fp:precise", "/UNDEBUG", path]
        else:
            flags = ["-std=c++17", "-O2", "-UNDEBUG", path, "-o", program]
        subprocess.run([compiler, *flags], cwd=tmp, check=True, timeout=90)
        subprocess.run([program], cwd=tmp, check=True, timeout=10)


class ParticleCapacityTests(unittest.TestCase):
    def test_particle_countdown_progress(self):
        exercise(COUNTDOWN)

    def test_emitter_and_pool_capacity(self):
        exercise(CAPACITY)
