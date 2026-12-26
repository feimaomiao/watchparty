import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const REPO = path.join(import.meta.dirname, '..');
const SOURCE = /\.(tsx?|py)$/;
const OURS = /^(watchparty|web\/src)\//;
const WIDTH = 200;

interface Said {
  line: number;
  name: string;
  text: string;
  shared: boolean;
}
interface Source {
  lines: number;
  says: Said[];
  uses: { file: string; names: string[] }[];
}

const flat = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > WIDTH ? line.slice(0, WIDTH) + '…' : line;
};

function head(node: ts.Node, body: ts.Node | undefined): string {
  const file = node.getSourceFile();
  return flat(file.text.slice(node.getStart(), body ? body.getStart() : node.end)).replace(/ (=>|=)$/, '');
}

function variable(d: ts.VariableDeclaration): string {
  const made = d.initializer;
  if (made && ts.isArrowFunction(made)) return 'const ' + head(d, made.body);
  return 'const ' + head(d, made);
}

function readTs(file: string, text: string): Source {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const says: Said[] = [];
  const uses: Source['uses'] = [];
  const say = (node: ts.Node, name: string, said: string, shared: boolean) =>
    says.push({ line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, name, text: said, shared });
  const use = (from: ts.Expression | undefined, names: string[]) => {
    if (from && ts.isStringLiteral(from) && from.text.startsWith('.'))
      uses.push({ file: path.posix.join(path.posix.dirname(file), from.text), names });
  };
  for (const node of tree.statements) {
    const shared =
      ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isImportDeclaration(node)) {
      const named = node.importClause?.namedBindings;
      const names =
        named && ts.isNamedImports(named) ? named.elements.map(e => (e.propertyName ?? e.name).text) : ['*'];
      use(node.moduleSpecifier, names);
    } else if (ts.isExportDeclaration(node)) {
      const names =
        node.exportClause && ts.isNamedExports(node.exportClause)
          ? node.exportClause.elements.map(e => (e.propertyName ?? e.name).text)
          : ['*'];
      use(node.moduleSpecifier, names);
      for (const name of names) say(node, name, flat(node.getText()), true);
    } else if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) say(d, d.name.getText(), variable(d), shared);
    } else if (ts.isFunctionDeclaration(node)) {
      say(node, node.name?.text ?? 'default', head(node, node.body).replace(/^export /, ''), shared);
    } else if (ts.isInterfaceDeclaration(node)) {
      const members = node.members.map(m => m.name?.getText() ?? '…').join(', ');
      say(node, node.name.text, flat(`interface ${node.name.text} { ${members} }`), shared);
    } else if (ts.isClassDeclaration(node)) {
      const members = node.members.map(m => m.name?.getText() ?? 'constructor').join(', ');
      say(node, node.name?.text ?? 'default', flat(`class ${node.name?.text ?? ''} { ${members} }`), shared);
    } else if (ts.isTypeAliasDeclaration(node)) {
      say(node, node.name.text, flat(node.getText()).replace(/^export /, ''), shared);
    }
  }
  return { lines: tree.getLineStarts().length - 1, says, uses };
}

function readPy(file: string, text: string, there: ReadonlySet<string>): Source {
  const lineOf = (at: number) => text.slice(0, at).split('\n').length;
  const says: Said[] = [];
  for (const m of text.matchAll(/^( {4})?((?:async )?def|class) (\w+)[\s\S]*?:(?: \.\.\.)?$/gm)) {
    const [all, inside, , name = ''] = m;
    says.push({
      line: lineOf(m.index),
      name,
      text: (inside ? '  ' : '') + flat(all.replace(/:(?: \.\.\.)?$/, '')),
      shared: !inside
    });
  }
  for (const m of text.matchAll(/^(\w+)(?:: [^=\n]+)? = .*$/gm))
    says.push({ line: lineOf(m.index), name: m[1] ?? '', text: flat(m[0]), shared: true });
  const uses = [...text.matchAll(/^ *from (watchparty[\w.]*|helpers) import (\([^)]*\)|[^\n]+)/gm)].flatMap(m => {
    const at =
      m[1] === 'helpers' ? path.posix.join(path.posix.dirname(file), 'helpers') : (m[1] ?? '').replaceAll('.', '/');
    const names = (m[2] ?? '')
      .replace(/#.*|[()]/g, '')
      .split(',')
      .flatMap(n => n.trim().split(' ')[0] || []);
    if (there.has(at + '.py')) return [{ file: at + '.py', names }];
    return names.map(n => ({ file: `${at}/${n}.py`, names: ['*'] }));
  });
  return { lines: lineOf(text.length) - 1, says: says.sort((a, b) => a.line - b.line), uses };
}

function readAll(root: string): Map<string, Source> {
  const listed = execFileSync(
    'git',
    ['-C', root, 'ls-files', '-co', '--exclude-standard', 'watchparty', 'web/src', 'tests'],
    { encoding: 'utf8' }
  );
  const files = listed
    .split('\n')
    .filter(f => SOURCE.test(f) && fs.existsSync(path.join(root, f)))
    .sort();
  const there = new Set(files);
  return new Map(
    files.map(f => {
      const text = fs.readFileSync(path.join(root, f), 'utf8');
      return [f, f.endsWith('.py') ? readPy(f, text, there) : readTs(f, text)];
    })
  );
}

function usersOf(all: ReadonlyMap<string, Source>, file: string, name?: string): string[] {
  return [...all].flatMap(([from, { uses }]) =>
    uses.some(u => u.file === file && (!name || u.names.includes(name) || u.names.includes('*'))) ? from : []
  );
}

function from(users: string[], file: string): string {
  const near = path.posix.dirname(file) + '/';
  const short = users.map(u => (u.startsWith(near) ? './' + u.slice(near.length) : u.replace(/^web\/src\//, '')));
  return short.length ? ' <- ' + short.slice(0, 8).join(' ') + (short.length > 8 ? ` +${short.length - 8}` : '') : '';
}

function folders(all: ReadonlyMap<string, Source>, under: string): string[] {
  const inside = new Map<string, string[]>();
  for (const file of all.keys()) {
    if (!file.startsWith(under) || !(under || OURS.test(file))) continue;
    const dir = path.posix.dirname(file);
    if (dir + '/' !== under) inside.set(dir, [...(inside.get(dir) ?? []), path.posix.basename(file)]);
  }
  return [...inside].map(([dir, files]) => `${dir}/  ${files.join(' ')}`);
}

function folder(all: ReadonlyMap<string, Source>, dir: string): string[] {
  const files = [...all].flatMap(([file, { lines, says }]) => {
    if (path.posix.dirname(file) !== dir) return [];
    const names = [...new Set(says.filter(s => s.shared).map(s => s.name))];
    return `${file} (${lines})  ${names.join(' ')}${from(usersOf(all, file), file)}`;
  });
  return [...files, ...folders(all, dir + '/')];
}

function outline(all: ReadonlyMap<string, Source>, file: string, { lines, says }: Source): string[] {
  const rows = says.map(
    s => `${s.line}: ${s.text}${s.shared && !file.endsWith('.py') ? from(usersOf(all, file, s.name), file) : ''}`
  );
  return [`${file} (${lines})${from(usersOf(all, file), file)}`, ...rows];
}

function named(all: ReadonlyMap<string, Source>, name: string): string[] {
  return [...all].flatMap(([file, { says }]) =>
    says.flatMap(s =>
      s.name === name
        ? `${file}:${s.line}  ${s.text.trim()}${s.shared ? from(usersOf(all, file, name), file) : ''}`
        : []
    )
  );
}

export function map(root: string, asked: string | undefined): string[] {
  const all = readAll(root);
  if (!asked) return folders(all, '');
  const at = path.relative(root, path.resolve(root, asked)).replaceAll(path.sep, '/');
  const source = all.get(at);
  if (source) return outline(all, at, source);
  const inside = folder(all, at);
  return inside.length ? inside : named(all, asked);
}

if (import.meta.main) {
  const said = map(REPO, process.argv[2]);
  if (said.length) console.log(said.join('\n'));
  else {
    console.error(
      'usage: node tests/map.ts [folder | file | name]: nothing in watchparty/, web/src/ or tests/ is called that'
    );
    process.exitCode = 1;
  }
}
