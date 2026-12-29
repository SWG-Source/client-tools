// Exercise the Classic constructor with both tagged shaders and legacy meshes.
// A material must use the coordinates supplied by the shader except for the
// game's original correction when the shader itself added a DOT3 placeholder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { source, definition, needsCompiler, run } from './native-cpp-unit.mjs';

const folder = 'source/engine/client/library/clientGraphics/src/shared/';
const text = source(folder + 'ShaderPrimitiveSet.cpp');

test('Classic keeps authored texture coordinates and only fills old DOT3 placeholders', needsCompiler, () => {
  const body = definition(text, 'ShaderPrimitiveSet::LocalShaderPrimitive::LocalShaderPrimitive(');
  const code = `
#include <cstdio>
#include <vector>
#include <cassert>
using uint8 = unsigned char;
#define NOT_NULL(x) assert(x)
const int TAG_DOT3 = 1;
struct ShaderPrimitive {};
struct Appearance {};
struct Shader { virtual ~Shader() {} void release() const {} };
struct StaticShader : Shader {
  bool placeholder;
  int dot3;
  bool addedDot3Placeholder() const { return placeholder; }
  StaticShader* fetchModifiable() const { return new StaticShader(*this); }
  void setTextureCoordinateSet(int tag, uint8 n) { assert(tag == TAG_DOT3); dot3 = n; }
};
struct StaticVertexBuffer {
  std::vector<int> dims;
  int getNumberOfTextureCoordinateSets() const { return dims.size(); }
  int getTextureCoordinateSetDimension(int n) const { return dims.at(n); }
};
struct ShaderPrimitiveSetTemplate {
  struct LocalShaderPrimitiveTemplate {
    StaticShader original;
    StaticVertexBuffer buffer;
    const Shader* fetchShader() const { return &original; }
    const StaticVertexBuffer* getVertexBuffer() const { return &buffer; }
    float getApproximateRadius() const { return 2; }
  };
};
struct ShaderPrimitiveSet {
  struct LocalShaderPrimitive : ShaderPrimitive {
    const Appearance &m_owner;
    const ShaderPrimitiveSetTemplate::LocalShaderPrimitiveTemplate &m_template;
    const Shader* m_constShader;
    StaticShader* m_modifiableShader;
    ShaderPrimitiveSet* m_parent;
    float m_radius;
    LocalShaderPrimitive(const Appearance&, ShaderPrimitiveSet*, const ShaderPrimitiveSetTemplate::LocalShaderPrimitiveTemplate&);
    ~LocalShaderPrimitive() { delete m_modifiableShader; }
  };
};
${body}
int main() {
  Appearance owner;
  for (bool placeholder : { false, true }) {
    for (auto const &dims : std::vector<std::vector<int>>{{}, {2}, {4}, {2,4}, {2,2,4}, {2,4,2}, {2,2,3,4}}) {
      ShaderPrimitiveSetTemplate::LocalShaderPrimitiveTemplate mesh;
      mesh.buffer.dims = dims;
      mesh.original.placeholder = placeholder;
      mesh.original.dot3 = 9;
      ShaderPrimitiveSet::LocalShaderPrimitive piece(owner, nullptr, mesh);
      assert(mesh.original.dot3 == 9);
      assert((piece.m_modifiableShader != nullptr) == placeholder);
      printf("%d ", static_cast<const StaticShader*>(piece.m_constShader)->dot3);
    }
    puts("");
  }
}`;
  assert.deepEqual(run(code, ['-fsanitize=address,undefined']).map(s => s.trim()), ['9 9 9 9 9 9 9', '9 9 0 9 2 9 3']);
});

test('the shader prefetches an authored filename only for a used, non-placeholder texture', () => {
  const material = source(folder + 'StaticShaderTemplate.cpp');
  assert.match(material, /if\s*\(!placeholder && tag != TAG_ENVM && usesTexture\(implementation, tag\) && iff\.enterChunk\(TAG_NAME, true\)\)\s*\{[^}]*iff\.read_string\(fileName,[^}]*TextureList::prefetch\(fileName\)/);
  assert.equal(material.match(/textureData\.texture = TextureList::fetch\(&iff\)/g)?.length, 3);
});
