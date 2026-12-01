// collector.mjs runs `await runFirstUse()` inside its module-level try. Every module-level const/let/class that the
// first-use path reads (runFirstUse and every module-level function it reaches) must be declared above that line,
// or it is in the temporal dead zone (OP Sepolia 2026-12-01: "Cannot access 'FIRST_USE_ARMS' before
// initialization", before any send).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export function firstUseTdz(source) {
  const lines = source.split('\n');
  const awaitLine = lines.findIndex(l => /^\s+await runFirstUse\(\);$/.test(l));
  // Module-level declarations start in column 0. A node's text runs to the next column-0 declaration.
  const decl = /^(?:export\s+)?(?:async\s+)?(function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/;
  const starts = lines.flatMap((l, i) => { const m = decl.exec(l); return m ? [{ kind: m[1], name: m[2], line: i }] : []; });
  const nodes = new Map(starts.map((s, k) => [s.name, { ...s, text: lines.slice(s.line, k + 1 < starts.length ? starts[k + 1].line : lines.length).join('\n') }]));
  const bindings = starts.filter(s => s.kind !== 'function' && s.kind !== 'function*');
  const refs = (text, name) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);
  // Reachability from runFirstUse over module-level names (functions and const arrow functions).
  const seen = new Set(['runFirstUse']), queue = ['runFirstUse'];
  while (queue.length) {
    const n = nodes.get(queue.shift()); if (!n) continue;
    for (const m of nodes.keys()) if (!seen.has(m) && refs(n.text, m) && /function|const|let/.test(nodes.get(m).kind)) { seen.add(m); queue.push(m); }
  }
  const reached = [...seen].map(n => nodes.get(n)).filter(Boolean);
  // A binding read by a reached node; a node's own declaration or a local shadow (`const name` inside a body) is not a read.
  const reads = bindings.filter(b => reached.some(n => n.name !== b.name && refs(n.text, b.name) &&
    !new RegExp(`\\b(?:const|let)\\s+${b.name}\\b`).test(n.text)));
  return { awaitLine, reached: reached.map(n => n.name), late: reads.filter(b => b.line > awaitLine).map(b => `${b.name}@${b.line + 1}`),
    reads: reads.map(b => b.name) };
}

const source = readFileSync('script/a6-collector/collector.mjs', 'utf8');

test('every module-level binding the first-use path reads is declared before `await runFirstUse()`', () => {
  const r = firstUseTdz(source);
  assert.ok(r.awaitLine > 0, 'await runFirstUse() line found');
  assert.ok(r.reached.length > 5 && r.reads.includes('FIRST_USE_ARMS'), 'the scan reaches the first-use path');
  assert.deepEqual(r.late, [], `declared after await runFirstUse() (line ${r.awaitLine + 1}) but read on the first-use path`);
});

test('the scan detects a first-use binding declared after the await (negative control)', () => {
  const moved = source.replace(/^const FIRST_USE_ARMS = \['SP','VPM','TPM'\];\n/m, '') + "\nconst FIRST_USE_ARMS = ['SP','VPM','TPM'];\n";
  assert.notEqual(moved, source);
  assert.deepEqual(firstUseTdz(moved).late.map(s => s.split('@')[0]), ['FIRST_USE_ARMS']);
});
