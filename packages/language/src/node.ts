/// <reference types="node" />
// Node only (file access): finds the libraries of a workspace. Not part of the main entry, so that bundles for the
// browser do not pull in node:fs.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chooseLibraries, LIBRARY_NAME, type LibrarySource } from './builtin/libraries.js';

/**
 * Libraries for a workspace (one or more root folders), in three stages; the first with a name wins (see chooseLibraries):
 * 1. packages with `answerfield.library` in the workspace itself (e.g. `packages/lib-geometry`),
 * 2. such packages directly in `node_modules` of a root or a folder above it, the nearest first,
 * 3. the libraries the host bundles.
 * Returns the chosen libraries, problems (two packages with one library name in one stage, invalid names) and notes
 * on the implicit libraries (e.g. one replaces the bundled std).
 */
export function findLibraries(roots: string | readonly string[] | undefined, bundled: readonly LibrarySource[] = []): ReturnType<typeof chooseLibraries> {
    const folders = typeof roots === 'string' ? [roots] : roots ?? [];
    const candidates: LibrarySource[] = [];
    candidates.push(...folders.flatMap(workspacePackages).flatMap(dir => readLibrary(dir, 'workspace')));
    // roots in one repository share their node_modules: each package folder once
    candidates.push(...[...new Set(folders.flatMap(installedPackages))].flatMap(dir => readLibrary(dir, 'installed')));
    candidates.push(...bundled.map(l => ({ ...l, origin: 'bundled' as const })));
    return chooseLibraries(candidates);
}

/** Folders that hold no libraries of the workspace: dependencies, build output, caches. */
const SKIPPED = new Set(['node_modules', 'dist', 'out', 'build', 'target', 'coverage']);

/** Folders with a package.json below `root`, skipping dependencies, build output and hidden folders. */
function workspacePackages(root: string): string[] {
    const found: string[] = [];
    const walk = (dir: string) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        if (entries.some(e => e.isFile() && e.name === 'package.json')) found.push(dir);
        for (const e of entries) {
            if (e.isDirectory() && !SKIPPED.has(e.name) && !e.name.startsWith('.')) walk(join(dir, e.name));
        }
    };
    walk(root);
    return found;
}

/** Package folders directly in node_modules (`<name>`, `@scope/<name>`) of `root` and its parents; nearest first, one per package name. */
function installedPackages(root: string): string[] {
    const byName = new Map<string, string>();
    for (let dir = root; ; dir = dirname(dir)) {
        const modules = join(dir, 'node_modules');
        for (const name of list(modules)) {
            const folders = name.startsWith('@') ? list(join(modules, name)).map(n => `${name}/${n}`) : [name];
            for (const folder of folders) {
                if (!byName.has(folder)) byName.set(folder, join(modules, folder));
            }
        }
        if (dirname(dir) === dir) break;
    }
    return [...byName.values()];
}

function list(dir: string): string[] {
    try {
        return readdirSync(dir).filter(n => !n.startsWith('.'));
    } catch {
        return [];
    }
}

/** The library a package folder holds, if its package.json names one and its `.af` file exists. */
function readLibrary(dir: string, origin: LibrarySource['origin']): LibrarySource[] {
    let pkg: { name?: string; version?: string; answerfield?: { library?: string; language?: string; implicit?: boolean } };
    try {
        pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    } catch {
        return [];
    }
    const name = pkg.answerfield?.library;
    if (typeof name !== 'string') return [];
    const about = { name, version: pkg.version ?? '0.0.0', origin, ...(pkg.name ? { package: pkg.name } : {}) };
    // The name becomes a file name: an invalid one is never read, chooseLibraries reports it
    if (!LIBRARY_NAME.test(name)) return [{ ...about, source: '' }];
    const path = join(dir, `${name}.af`);
    if (!existsSync(path) || !statSync(path).isFile()) return [];
    return [{
        ...about, source: readFileSync(path, 'utf8'), path, ...(pkg.answerfield?.language ? { language: pkg.answerfield.language } : {}),
        ...(pkg.answerfield?.implicit === true ? { implicit: true } : {})
    }];
}
