import { URI, type LangiumSharedCoreServices } from 'langium';

/** Version of this package; libraries name the versions they are checked against (`answerfield.language`). */
export const LANGUAGE_VERSION = '0.2.0';

/** URI scheme of library documents (`af-library:///geometry.af`). */
export const LIBRARY_SCHEME = 'af-library';

/** Where a host found a library; the first stage with a name wins. */
export type LibraryOrigin = 'workspace' | 'installed' | 'bundled';

/** A library as a host hands it to the language: its `.af` text and the fields of its package.json. */
export interface LibrarySource {
    /** Library name (`answerfield.library`), used in `use <name>`. */
    name: string;
    /** Package version. */
    version: string;
    /** `.af` text. */
    source: string;
    /** Range of language versions the library is checked against (`answerfield.language`), e.g. `^0.2.0`. */
    language?: string;
    /**
     * Included in every document without `use` (`answerfield.implicit`), e.g. std; its names rank like the prelude's
     * and cannot be shadowed. Official packages (`@answerfield/`) set it; a library that replaces a bundled implicit one
     * inherits it, with a note (otherwise every document would lose its names); other packages lose it.
     */
    implicit?: boolean;
    /** Package name, e.g. `@answerfield/lib-geometry`. */
    package?: string;
    origin?: LibraryOrigin;
    /** File of the `.af` text, if the host read it from disk; never loaded as an ordinary workspace file. */
    path?: string;
    /** Warnings about how the host chose this library (e.g. it overrides a bundled one); shown at `use`. */
    notes?: string[];
}

/** Libraries known to one set of services. */
export class LibraryRegistry {
    protected readonly byName = new Map<string, LibrarySource>();
    protected readonly implicitNames: readonly string[];

    constructor(libraries: readonly LibrarySource[] = []) {
        libraries.forEach(l => this.byName.set(l.name, l));
        // asked for on every resolved reference: computed once
        this.implicitNames = this.all().filter(l => l.implicit).map(l => l.name);
    }

    get(name: string): LibrarySource | undefined {
        return this.byName.get(name);
    }

    all(): LibrarySource[] {
        return [...this.byName.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    /** True for the `.af` file of a library the host read from disk. */
    hasFile(path: string): boolean {
        const normal = (p: string) => p.replace(/\\/g, '/');
        return [...this.byName.values()].some(l => l.path !== undefined && normal(l.path) === normal(path));
    }

    /** Names of the libraries every document includes without `use`. */
    implicit(): readonly string[] {
        return this.implicitNames;
    }

    /** True for a library every document includes without `use`. */
    isImplicit(name: string | undefined): boolean {
        return name !== undefined && this.byName.get(name)?.implicit === true;
    }

    /** Document URI of a library. */
    uri(name: string): URI {
        return URI.parse(`${LIBRARY_SCHEME}:///${name}.af`);
    }
}

const registries = new WeakMap<object, LibraryRegistry>();

/** Registers the libraries of a set of shared services (see createItemServices). */
export function setLibraries(shared: LangiumSharedCoreServices, libraries: readonly LibrarySource[]): void {
    registries.set(shared, new LibraryRegistry(libraries));
}

/** The libraries of a set of shared services; none if the host gave none. */
export function librariesOf(shared: LangiumSharedCoreServices): LibraryRegistry {
    let registry = registries.get(shared);
    if (!registry) registries.set(shared, registry = new LibraryRegistry());
    return registry;
}

/** True if the URI points to a library document. */
export function isLibraryUri(uri: URI): boolean {
    return uri.scheme === LIBRARY_SCHEME;
}

/** Name of the library behind a library URI. */
export function libraryName(uri: URI): string | undefined {
    return isLibraryUri(uri) ? uri.path.replace(/^\//, '').replace(/\.af$/, '') : undefined;
}

/** Library names: lower case, digits and `_`; `prelude` is the built-in document. */
export const LIBRARY_NAME = /^[a-z][a-z0-9_]*$/;
const RESERVED = new Set(['prelude']);

/**
 * Picks one library per name from candidates in the order of their stages (workspace, installed, bundled): the first
 * stage with a name wins. Two candidates of one name in one stage are a problem; so are invalid names. A library from
 * the workspace or installed that replaces a bundled one gets a note, as does a name without `_` (reserved for the
 * official libraries) from a package outside `@answerfield/`. `implicit` holds for official packages; a library that
 * replaces a bundled implicit one inherits it, whether it sets it or not; others lose it with a note. No `use` shows what concerns an implicit library,
 * so the host reports it: its notes in `notes`, a language version it is not checked against in `problems`.
 */
export function chooseLibraries(candidates: readonly LibrarySource[]): { libraries: LibrarySource[]; problems: string[]; notes: string[] } {
    const stages: LibraryOrigin[] = ['workspace', 'installed', 'bundled'];
    const problems: string[] = [];
    const chosen = new Map<string, LibrarySource>();
    const implicit = new Set(candidates.filter(c => c.implicit && (official(c) || (c.origin ?? 'bundled') === 'bundled')).map(c => c.name));
    for (const stage of stages) {
        const here = candidates.filter(c => (c.origin ?? 'bundled') === stage);
        const counts = new Map<string, LibrarySource[]>();
        here.forEach(c => counts.set(c.name, [...counts.get(c.name) ?? [], c]));
        for (const [name, list] of counts) {
            if (!LIBRARY_NAME.test(name) || RESERVED.has(name)) {
                problems.push(`Bibliothek '${name}' (${list.map(describe).join(', ')}): ungültiger Name; erlaubt sind Kleinbuchstaben, Ziffern und _, nicht prelude.`);
                continue;
            }
            if (list.length > 1) {
                problems.push(`Bibliothek '${name}' gibt es mehrfach: ${list.map(describe).join(', ')}.`);
                continue;
            }
            const earlier = chosen.get(name);
            if (earlier) {
                // The same package in the same version (e.g. the workspace package of the monorepo) replaces nothing
                const same = earlier.package === list[0].package && earlier.version === list[0].version && earlier.source === list[0].source;
                if (stage === 'bundled' && earlier.origin !== 'bundled' && !same) {
                    earlier.notes = [...earlier.notes ?? [], `ersetzt die mitgelieferte Bibliothek '${name}' ${list[0].version}.`];
                }
                continue;
            }
            const notes = [...list[0].notes ?? []];
            const library: LibrarySource = { ...list[0], notes };
            if (!name.includes('_') && library.package && !official(library)) {
                notes.push(`Namen ohne _ sind den offiziellen Bibliotheken vorbehalten; eigene tragen den Namen der Organisation voran (z. B. firma_${name}).`);
            }
            if (implicit.has(name)) library.implicit = true;
            else if (library.implicit) {
                delete library.implicit;
                notes.push('nur offizielle Bibliotheken sind ohne use eingebunden (implicit); diese braucht use.');
            }
            chosen.set(name, library);
        }
    }
    const included = [...chosen.values()].filter(l => l.implicit);
    for (const library of included) {
        if (library.language && !satisfies(LANGUAGE_VERSION, library.language)) {
            problems.push(`Bibliothek '${library.name}' (${describe(library)}) ist für die Sprachversion ${library.language} geprüft, hier ist ${LANGUAGE_VERSION}.`);
        }
    }
    const notes = included.flatMap(l => (l.notes ?? []).map(note => `Bibliothek '${l.name}' (${describe(l)}): ${note}`));
    return { libraries: [...chosen.values()], problems, notes };
}

function official(library: LibrarySource): boolean {
    return library.package?.startsWith('@answerfield/') ?? false;
}

function describe(library: LibrarySource): string {
    return `${library.package ?? library.name} ${library.version}`;
}

/**
 * Does `version` satisfy `range`? Supports what libraries use: exact versions, `^x.y.z`, `~x.y.z`, `>=x.y.z` (also
 * combined with `<x.y.z`, separated by spaces) and `*`. `^0.y.z` covers `0.y.*` only, as in npm.
 */
export function satisfies(version: string, range: string): boolean {
    const v = parse(version);
    if (!v) return false;
    return range.trim().split(/\s*\|\|\s*/).some(alternative =>
        alternative.split(/\s+/).filter(Boolean).every(part => satisfiesPart(v, part)));
}

type Version = [number, number, number];

function parse(text: string): Version | undefined {
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(text.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function compare(a: Version, b: Version): number {
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function satisfiesPart(v: Version, part: string): boolean {
    if (part === '*' || part === 'x') return true;
    const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(part);
    const bound = m && parse(m[2]);
    if (!m || !bound) return false;
    const c = compare(v, bound);
    switch (m[1]) {
        case '^': {
            if (c < 0) return false;
            const upper: Version = bound[0] > 0 ? [bound[0] + 1, 0, 0] : bound[1] > 0 ? [0, bound[1] + 1, 0] : [0, 0, bound[2] + 1];
            return compare(v, upper) < 0;
        }
        case '~': return c >= 0 && compare(v, [bound[0], bound[1] + 1, 0]) < 0;
        case '>=': return c >= 0;
        case '<=': return c <= 0;
        case '>': return c > 0;
        case '<': return c < 0;
        default: return c === 0;
    }
}
