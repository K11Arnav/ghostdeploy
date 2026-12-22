// Index the demo services without importing or executing any of their code.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const EXCLUDED_DIRS = new Set(['node_modules', 'dist']);
const IMPORT_EXTS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];
const SERVICE_TS_RE = /\.tsx?$/;
const IGNORED_TS_RE = /\.(test|spec|d)\.tsx?$/;
const GLOBAL_DECL_RE = /\bdeclare\s+(?:global|module)\b/;
const NON_TS_ASSET_RE = /\.(?:json|css|scss|less|svg|png|jpe?g|gif|webp|txt|md)$/i;

let tsModule;
let compilerOptions;
const libSourceCache = new Map();

function getTs() {
  if (!tsModule) {
    tsModule = require('typescript');
    compilerOptions = {
      module: tsModule.ModuleKind.NodeNext,
      allowImportingTsExtensions: true,
      noEmit: true,
      types: [],
      lib: ['lib.esnext.d.ts'],
    };
  }
  return tsModule;
}

function listServiceFiles(dir) {
  const out = [];
  function walk(current) {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      const full = join(current, name);
      // Stay within the checkout and avoid directory link cycles.
      if (entry.isSymbolicLink()) continue;
      const isDir = entry.isDirectory();
      const isFile = entry.isFile();
      if (isDir) {
        if (!EXCLUDED_DIRS.has(name)) walk(full);
      } else if (isFile && SERVICE_TS_RE.test(name) && !IGNORED_TS_RE.test(name)) {
        out.push(full);
      }
    }
  }
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) walk(dir);
  return out.sort();
}

function isNamedFunction(ts, node) {
  return ts.isFunctionLike(node) && Boolean(node.body) &&
    Boolean(node.name || ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent));
}

function countNamedFunctions(ts, sf) {
  let count = 0;
  function walk(node) {
    if (isNamedFunction(ts, node)) count++;
    ts.forEachChild(node, walk);
  }
  walk(sf);
  return count;
}

function resolveLocalImport(fromFile, spec, fileSet) {
  const base = resolve(dirname(fromFile), spec);
  const candidates = [base];
  if (/\.[cm]?jsx?$/.test(base)) {
    candidates.push(base.replace(/\.([cm])?jsx?$/, '.$1ts'));
    if (/\.jsx?$/.test(base)) candidates.push(base.replace(/\.jsx?$/, '.tsx'));
  }
  for (const candidate of candidates) {
    for (const ext of IMPORT_EXTS) {
      const full = candidate + ext;
      if (fileSet.has(full)) return full;
    }
  }
  return null;
}

function selectRelevantFiles(ts, files, changedFiles, fileTexts) {
  const fileSet = new Set(files);
  const reverseImports = new Map();
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return files;
    }
    fileTexts.set(file, text);
    if (GLOBAL_DECL_RE.test(text)) return files;
    const info = ts.preProcessFile(text, true, true);
    if (info.isLibFile || info.referencedFiles.length) return files;
    for (const imp of info.importedFiles) {
      const spec = imp.fileName;
      if (spec.startsWith('#')) return files;
      if (!spec.startsWith('.')) continue;
      const target = resolveLocalImport(file, spec, fileSet);
      if (target) {
        let importers = reverseImports.get(target);
        if (!importers) {
          importers = [];
          reverseImports.set(target, importers);
        }
        importers.push(file);
      } else if (!NON_TS_ASSET_RE.test(spec)) {
        // Relative import outside services/ could re-export a service module.
        return files;
      }
    }
  }
  const keep = new Set(changedFiles);
  const queue = [...changedFiles];
  for (const current of queue) {
    for (const importer of reverseImports.get(current) ?? []) {
      if (!keep.has(importer)) {
        keep.add(importer);
        queue.push(importer);
      }
    }
  }
  return files.filter(f => keep.has(f));
}

export function callers(root, changed) {
  const dir = resolve(root, 'services');
  const touched = new Set(changed);
  let maybeServiceChange = false;
  for (const entry of touched) {
    if (!entry || !SERVICE_TS_RE.test(entry) || IGNORED_TS_RE.test(entry)) continue;
    const abs = resolve(root, entry);
    if (relative(root, abs) !== entry) continue;
    const relFromDir = relative(dir, abs);
    if (!relFromDir || relFromDir.startsWith('..') || isAbsolute(relFromDir)) continue;
    if (relFromDir.split(/[\\/]/).some(part => EXCLUDED_DIRS.has(part))) continue;
    maybeServiceChange = true;
    break;
  }
  if (!maybeServiceChange) return { paths: [], truncated: false };

  const files = listServiceFiles(dir);
  const changedFiles = files.filter(f => touched.has(relative(root, f)));
  if (!changedFiles.length) return { paths: [], truncated: false };

  const ts = getTs();
  const fileTexts = new Map();
  let targetFiles = selectRelevantFiles(ts, files, changedFiles, fileTexts);

  let seedCount = 0;
  let hasScriptChanged = false;
  for (const file of changedFiles) {
    const text = fileTexts.get(file) ?? readFileSync(file, 'utf8');
    fileTexts.set(file, text);
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    if (!ts.isExternalModule(sf)) hasScriptChanged = true;
    seedCount += countNamedFunctions(ts, sf);
  }
  if (seedCount === 0) return { paths: [], truncated: false };
  if (hasScriptChanged) targetFiles = files;
  if (targetFiles.length === 1 && seedCount <= 1) return { paths: [], truncated: false };

  const baseHost = ts.createCompilerHost(compilerOptions);
  const libDir = baseHost.getDefaultLibLocation();
  const libPrefix = libDir.endsWith('/') || libDir.endsWith(sep) ? libDir : libDir + '/';
  const dirExistsCache = new Map();
  const fileExistsCache = new Map();
  const host = {
    ...baseHost,
    directoryExists(path) {
      let hit = dirExistsCache.get(path);
      if (hit === undefined) {
        hit = baseHost.directoryExists(path);
        dirExistsCache.set(path, hit);
      }
      return hit;
    },
    fileExists(path) {
      if (fileTexts.has(path)) return true;
      let hit = fileExistsCache.get(path);
      if (hit === undefined) {
        hit = baseHost.fileExists(path);
        fileExistsCache.set(path, hit);
      }
      return hit;
    },
    readFile(path) {
      const cached = fileTexts.get(path);
      return cached !== undefined ? cached : baseHost.readFile(path);
    },
    getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile) {
      if (fileName.startsWith(libPrefix)) {
        let sf = libSourceCache.get(fileName);
        if (!sf) {
          sf = baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
          if (sf) libSourceCache.set(fileName, sf);
        }
        return sf;
      }
      const text = fileTexts.get(fileName);
      if (text !== undefined) {
        return ts.createSourceFile(fileName, text, languageVersion, true);
      }
      return baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
    },
  };

  const program = ts.createProgram(targetFiles, compilerOptions, host);
  const checker = program.getTypeChecker();
  const sources = new Set();
  const relPaths = new Map();
  for (const file of targetFiles) {
    const sf = program.getSourceFile(file);
    if (sf) {
      sources.add(sf);
      relPaths.set(sf, relative(root, sf.fileName));
    }
  }

  const incoming = new Map();
  const seeds = new Set();
  const names = new Map();
  function label(fn) {
    let info = names.get(fn);
    if (!info) {
      const file = fn.getSourceFile();
      const name = fn.name ?? fn.parent.name;
      const line = file.getLineAndCharacterOfPosition(fn.getStart(file)).line + 1;
      info = { file: relPaths.get(file) ?? relative(root, file.fileName), name: name.getText(file), line };
      names.set(fn, info);
    }
    return info;
  }

  let modified = false;
  let currentCaller;
  function visit(node) {
    const prevCaller = currentCaller;
    // Keep inline callbacks attributed to the surrounding named function.
    if (isNamedFunction(ts, node)) {
      currentCaller = node;
      if (modified) seeds.add(node);
    }
    if (currentCaller && ts.isCallExpression(node)) {
      const target = checker.getResolvedSignature(node)?.declaration;
      if (target && sources.has(target.getSourceFile())) {
        let callersSet = incoming.get(target);
        if (!callersSet) {
          callersSet = new Set();
          incoming.set(target, callersSet);
        }
        callersSet.add(currentCaller);
      }
    }
    ts.forEachChild(node, visit);
    currentCaller = prevCaller;
  }

  for (const file of sources) {
    modified = touched.has(relPaths.get(file));
    currentCaller = undefined;
    visit(file);
  }

  // Breadth first, one shortest path per changed declaration and reachable caller.
  const paths = [];
  for (const seed of seeds) {
    if (!incoming.has(seed)) continue;
    const seen = new Set([seed]);
    const queue = [[seed]];
    for (const chain of queue) {
      for (const caller of incoming.get(chain.at(-1)) ?? []) {
        if (seen.has(caller)) continue;
        seen.add(caller);
        if (paths.length === 24) return { paths, truncated: true };
        const next = [...chain, caller];
        paths.push(next.map(label));
        if (next.length < 4) queue.push(next);
      }
    }
  }
  return { paths, truncated: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { HEAD_SHA, BASE_SHA } = process.env;
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  if (![HEAD_SHA, BASE_SHA].every(s => /^[a-f0-9]{40}$/.test(s)) ||
      git('rev-parse', 'HEAD').trim() !== HEAD_SHA) throw Error('Expected PR head checkout');
  const changed = git('diff', '--name-only', '-z', BASE_SHA + '...' + HEAD_SHA, '--', 'services/').split('\0');
  const result = callers(process.cwd(), changed);
  if (result.paths.length) {
    const json = JSON.stringify({ headSha: HEAD_SHA, ...result });
    if (Buffer.byteLength(json) <= 24000) {
      console.log('::notice::ghostdeploy-callers-v1:' + json.replaceAll('%', '%25'));
    }
  }
}
