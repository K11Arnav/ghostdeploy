import type { CallerEvidence, FunctionLocation } from '../shared/types';

function validLocation(value: unknown): value is FunctionLocation {
  if (!value || typeof value !== 'object') return false;
  const { file, name, line } = value as FunctionLocation;
  return typeof file === 'string' && file.length <= 180 &&
    /^services\/(?:[\w.-]+\/)*[\w.-]+\.tsx?$/.test(file) &&
    !file.split('/').some(part => part === '..' || part === '.') &&
    typeof name === 'string' && /^[a-zA-Z_$][\w$]{0,79}$/.test(name) &&
    Number.isSafeInteger(line) && line > 0;
}

// Check annotations are untrusted repository data. Never use them to decide gates.
export function readCallers(message: string, sha: string, changed: Set<string>): CallerEvidence | undefined {
  const prefix = 'ghostdeploy-callers-v1:';
  if (!sha || !message.startsWith(prefix) || message.length > 25000) return;
  try {
    const data = JSON.parse(message.slice(prefix.length));
    if (data.headSha !== sha || !Array.isArray(data.paths) || data.paths.length > 24) return;
    const paths: FunctionLocation[][] = [];
    for (const path of data.paths) {
      if (!Array.isArray(path) || path.length < 2 || path.length > 4 ||
          !path.every(validLocation) || !changed.has(path[0].file)) continue;
      paths.push(path.map(({ file, name, line }) => ({ file, name, line })));
    }
    if (paths.length) return { paths, truncated: data.truncated === true || paths.length !== data.paths.length };
  } catch {
    return;
  }
}
