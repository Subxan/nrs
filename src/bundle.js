// All of the program's modules as one script. As separate files (over 40) an old computer or a weak connection had to
// get every one of them before anything worked, and a single stuck file left the page frozen until a refresh.
// It knows only the forms this project writes: import { a, b as c } from './x.js'; export { a } from './x.js';
// export const / function / async function / class. Anything else throws, and server.js then sends the files as they are.
import fs from 'node:fs/promises';
import path from 'node:path';

const IMPORT = /^import \{([^}]*)\} from '(\.[^']+\.js)';/gm;
const REEXPORT = /^export \{([^}]*)\} from '(\.[^']+\.js)';/gm;
const EXPORT = /^export ((?:async function|function|const|class) )(\w+)( = (?:async )?(?:\([^\n]*?\)|\w+) =>)?/gm;
const names = (list) => list.split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.split(/\s+as\s+/)).map(([from, to = from]) => ({ from, to }));

/** dir: the folder the addresses start from; entry: '/js/app.js'. */
export async function bundle(dir, entry) {
  const modules = new Map();
  const order = []; // as the browser would run them: what a module needs, then the module
  async function visit(file) {
    if (modules.has(file)) return;
    const m = { exports: new Map(), needs: [], again: [] };
    modules.set(file, m);
    let text = await fs.readFile(path.join(dir, file), 'utf8');
    const at = (rel) => path.posix.join(path.posix.dirname(file), rel);
    text = text.replace(IMPORT, (_, list, rel) => { m.needs.push({ file: at(rel), list: names(list) }); return ''; })
      .replace(REEXPORT, (_, list, rel) => { m.again.push({ file: at(rel), list: names(list) }); return ''; })
      .replace(EXPORT, (_, kind, name, arrow) => { m.exports.set(name, kind.includes('function') || !!arrow); return `${kind}${name}${arrow || ''}`; });
    const odd = /^(?:import|export)\b.*$/m.exec(text);
    if (odd) throw new Error(`${file}: ${odd[0]}`);
    m.text = text;
    // In the order they are written, as the browser does.
    const deps = [...m.needs, ...m.again];
    for (const d of deps) await visit(d.file);
    order.push(file);
  }
  await visit(entry);

  const done = new Set();
  const id = (file) => `$m[${JSON.stringify(file)}]`;
  const parts = order.map((file) => {
    const m = modules.get(file);
    const heads = m.needs.map(({ file: from, list }) => {
      const has = (n) => modules.get(from).exports.has(n) || modules.get(from).again.some((r) => r.list.some((x) => x.to === n));
      const lost = list.find((n) => !has(n.from));
      if (lost) throw new Error(`${file}: ${from} has no ${lost.from}`);
      if (done.has(from)) return `const { ${list.map((n) => (n.from === n.to ? n.from : `${n.from}: ${n.to}`)).join(', ')} } = ${id(from)};`;
      // Two modules that need each other: the other one hasn't run yet, so its functions are looked up when called.
      return list.map((n) => {
        if (modules.get(from).exports.get(n.from) === false) throw new Error(`${file}: ${n.from} of ${from} is needed before it is there`);
        return `const ${n.to} = (...a) => ${id(from)}.${n.from}(...a);`;
      }).join('\n');
    });
    const gives = [...m.exports.keys(), ...m.again.flatMap((r) => r.list.map((n) => `${n.to}: ${id(r.file)}.${n.from}`))];
    done.add(file);
    return `{ // ${file}\n${heads.join('\n')}\n${m.text}\n${id(file)} = { ${gives.join(', ')} };\n}`;
  });
  return `const $m = {};\n${parts.join('\n')}\n`;
}
