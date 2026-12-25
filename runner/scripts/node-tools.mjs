// How setup and the backend deploy start npm and the repo's own command-line
// tools (Convex's, static hosting's) on each system. Node built-ins only, as
// setup runs before any package is installed.
//
// On a Mac and Linux that's the npm and npx beside this Node. On Windows
// both are .cmd files, which Node won't start without a shell (EINVAL), and a
// shell would take the quotes and | in what they're given (a function's JSON)
// as its own. So there npm's script, and each tool's, run on this Node with
// no shell at all. Each tool has to be installed first.
import path from 'node:path';
import { npmBeside, runOnNode } from '../src/platform.ts';

const TOOLS = {
  convex: ['convex', 'bin', 'main.js'],
  'static-hosting': ['@convex-dev', 'static-hosting', 'dist', 'cli', 'index.js'],
};

const here = () => ({ platform: process.platform, node: process.execPath });

// Each returns [program, arguments], for spawn.
export function npmCommand(args, { platform, node } = here()) {
  return runOnNode(npmBeside(node, platform), args, node);
}

// `env` with this Node's folder first on its PATH. Windows calls it Path, and
// a copy of the environment with both spellings may pass on the wrong one.
export function withNodeFirst(env, { platform, node } = here()) {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const isPath = (k) => k === 'PATH' || (win && k.toUpperCase() === 'PATH');
  const was = env.PATH ?? Object.entries(env).find(([k]) => isPath(k))?.[1] ?? '';
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !isPath(k))), PATH: [P.dirname(node), was].join(P.delimiter) };
}

// `dir` is the folder whose node_modules has the tool.
export function toolCommand(dir, tool, args, { platform, node } = here()) {
  if (!Object.hasOwn(TOOLS, tool)) throw new Error(`No tool called ${tool}`);
  if (platform === 'win32') return runOnNode(path.win32.join(dir, 'node_modules', ...TOOLS[tool]), args, node);
  return [path.posix.join(path.posix.dirname(node), 'npx'), [tool, ...args]];
}
