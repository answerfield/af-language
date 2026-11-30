import type { LibraryInfo } from '@answerfield/editing';
import { AstUtils, type LangiumDocument, type URI } from 'langium';
import { isComponent, isEnumDecl, isFunctionDecl, isMetadataDecl, type Document } from './generated/ast.js';
import { librariesOf, libraryName, type LibraryOrigin } from './builtin/libraries.js';
import { usesOf } from './item-scope.js';
import { declarationDoc, declarationTags, summaryOf } from './docs.js';
import type { ItemServices } from './item-module.js';
import { libraryErrors } from './library-reload.js';

/** Where a library comes from, in the words of messages and views. */
export const ORIGIN_NAMES: Readonly<Record<LibraryOrigin, string>> = { workspace: 'im Arbeitsbereich', installed: 'installiert', bundled: 'mitgeliefert' };

/** One declaration of a library as listed in hover and overview. */
export interface LibraryEntry {
    name: string;
    kind: 'component' | 'function' | 'enum' | 'metadata';
    /** Component with a response (an item type). */
    response?: boolean;
    /** Short description (first sentence of the doc comment). */
    doc?: string;
    icon?: string;
}

/** What a library is and contains, without the declarations marked `@intern`. */
export interface LibraryOverview {
    name: string;
    version: string;
    package?: string;
    origin: LibraryOrigin;
    entries: LibraryEntry[];
    /** Notes of the host about how it chose the library (e.g. it replaces a bundled one). */
    notes: string[];
}

/** The libraries the host gave, by name. */
export function libraryOverviews(services: ItemServices): LibraryOverview[] {
    return librariesOf(services.shared).all().map(l => libraryOverview(services, l.name)).filter((o): o is LibraryOverview => o !== undefined);
}

/** One library with its declarations in the order of its file; undefined if the host has no library of this name. */
export function libraryOverview(services: ItemServices, name: string): LibraryOverview | undefined {
    const registry = librariesOf(services.shared);
    const library = registry.get(name);
    if (!library) return undefined;
    const document = services.shared.workspace.LangiumDocuments.getDocument(registry.uri(name)) as LangiumDocument<Document> | undefined;
    const types = services.types.TypeSystem;
    const entries: LibraryEntry[] = [];
    for (const decl of document?.parseResult.value.elements ?? []) {
        if (!isComponent(decl) && !isFunctionDecl(decl) && !isEnumDecl(decl) && !isMetadataDecl(decl)) continue;
        const tags = declarationTags(services, decl);
        if (tags.intern) continue;
        const text = declarationDoc(services, decl).text;
        const kind = isComponent(decl) ? 'component' : isFunctionDecl(decl) ? 'function' : isEnumDecl(decl) ? 'enum' : 'metadata';
        entries.push({
            name: decl.name, kind,
            ...(isComponent(decl) && types.responseType(decl) !== undefined ? { response: true } : {}),
            ...(text ? { doc: summaryOf(text) } : {}),
            ...(tags.icon ? { icon: tags.icon } : {})
        });
    }
    return {
        name, version: library.version, ...(library.package ? { package: library.package } : {}),
        origin: library.origin ?? 'bundled', entries, notes: library.notes ?? []
    };
}

/**
 * The libraries for the overview, seen from document `from`: whether it includes each one, and whether it uses something
 * from it (references into the library's document).
 */
export function libraryInfos(services: ItemServices, from?: URI): LibraryInfo[] {
    const document = from && services.shared.workspace.LangiumDocuments.getDocument(from);
    const uses = document ? usesOf(document) : [];
    const targets = document ? document.references.map(r => ('ref' in r ? r.ref : undefined)).filter(t => t !== undefined) : [];
    const registry = librariesOf(services.shared);
    const used = new Set(targets.map(t => libraryName(AstUtils.getDocument(t).uri)).filter(Boolean));
    const errors = libraryErrors(services.shared);
    return libraryOverviews(services).map(o => ({
        name: o.name, version: o.version, ...(o.package ? { package: o.package } : {}), origin: ORIGIN_NAMES[o.origin],
        included: uses.includes(o.name) || registry.isImplicit(o.name), ...(registry.isImplicit(o.name) ? { implicit: true } : {}), used: used.has(o.name), entries: o.entries, notes: o.notes,
        ...(errors.has(o.name) ? { problems: errors.get(o.name) } : {})
    }));
}

/** A library as Markdown: name, version and origin, then its building blocks and functions, each with its short description. */
export function libraryMarkdown(overview: LibraryOverview): string {
    const head = `**Bibliothek \`${overview.name}\`** ${overview.version} (${overview.package ?? overview.name}, ${ORIGIN_NAMES[overview.origin]})`;
    const list = (kinds: LibraryEntry['kind'][], title: string) => {
        const shown = overview.entries.filter(e => kinds.includes(e.kind));
        return shown.length === 0 ? '' : `${title}:\n\n${shown.map(e => `- \`${e.name}\`${e.doc ? `: ${e.doc}` : ''}`).join('\n')}`;
    };
    return [head, list(['component'], 'Bausteine'), list(['function'], 'Funktionen'), list(['enum', 'metadata'], 'Aufzählungen und Metadaten'),
        ...overview.notes].filter(Boolean).join('\n\n');
}
