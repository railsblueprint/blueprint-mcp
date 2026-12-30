/**
 * Unit tests for browser_evaluate: which code is called as a function
 */

const { UnifiedBackend } = require('../../src/unifiedBackend');

describe('browser_evaluate', () => {
  // Evaluates like the browser: indirect eval, promises awaited
  const evaluate = async (args) => {
    const backend = new UnifiedBackend({}, {
      sendCommand: async (method, { params }) => {
        try {
          return { result: { value: await (0, eval)(params.expression) } };
        } catch (error) {
          return { exceptionDetails: { exception: { description: String(error) } } };
        }
      }
    });
    const reply = await backend._handleEvaluate(args, { rawResult: true });
    return reply.success ? reply.value : reply.message;
  };

  test.each([
    ["(() => { return 'a'; })()", 'a'],
    ["(() => { return 'a'; })();\n", 'a'],
    ["(async () => { return 'a'; })()", 'a'],
    ["(function () { return 'a'; })()", 'a'],
    ['((x) => x + 1)(2)', 3],
    ["(() => { globalThis.seen = 'a'; })(); globalThis.seen + 'b'", 'ab'],
    ["() => 'a'", 'a'],
    ["() => 'a';", 'a'],
    ["(() => 'a')", 'a'],
    ["async () => 'a'", 'a'],
    ["() => 'a' // comment", 'a'],
    ['function () { return 1; }', 1],
    ['1 + 1', 2],
    ['let z = 4; z * 2', 8]
  ])('expression %s', async (expression, value) => {
    expect(await evaluate({ expression })).toBe(value);
  });

  test.each([
    ["() => 'a'", 'a'],
    ["async () => 'a';", 'a'],
    ["function named() { return 'a'; }", 'a'],
    ["x => 'a'", 'a'],
    ["(() => { return 'a'; })()", 'a']
  ])('function %s', async (code, value) => {
    expect(await evaluate({ function: code })).toBe(value);
  });

  test('a syntax error is reported', async () => {
    expect(await evaluate({ function: '() => {' })).toMatch(/SyntaxError/);
    expect(await evaluate({ expression: '(() => { return }' })).toMatch(/SyntaxError/);
  });
});
