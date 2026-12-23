// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// Lift a marked piece of content/shim.js out of its closure and run it on its
// own. The shim keeps its copies of the built-ins in one block at the top
// (`PRIM`) and shadows the globals with them, so a lifted snippet needs the
// same two blocks in front of it or every `StrSplit` / `ArrMap` / `ReExec` it
// uses is undefined.
//
//   liftFromShim(SHIM_SRC, snippetText, 'releasableUnderFailOpen')
export function liftFromShim(src, snippet, exportName) {
  const first = src.indexOf('const PRIM = (() => {');
  const innerOpen = src.indexOf('  (() => {\n  const {\n    Object, Array, ');
  const end = src.indexOf('// @@PRIMORDIALS-END@@');
  // A shim without the block (an older copy, run against these tests to prove
  // a test fails without the fix) is lifted bare, as it used to be.
  if (first < 0 || innerOpen < 0 || end < 0) return new Function(`${snippet}\n; return ${exportName};`)();
  const outer = src.slice(first, innerOpen);
  const shadow = src.slice(innerOpen + '  (() => {\n'.length, end);
  const body = `${outer}\nreturn (() => {\n${shadow}\n${snippet}\n; return ${exportName};\n})();`;
  return new Function(body)();
}
