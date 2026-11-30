import { Cancellation, DefaultLangiumDocumentFactory, DocumentState, URI, type AstNode, type LangiumDocument, type LangiumSharedCoreServices } from 'langium';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { isBuiltinUri } from './builtin/builtins.js';
import { isLibraryUri, librariesOf, libraryName, setLibraries, type LibrarySource } from './builtin/libraries.js';

/**
 * Document factory that knows the texts of the libraries: they have no file, so a rebuild after
 * {@link replaceLibraries} reads their new text from the registry.
 */
export class ItemDocumentFactory extends DefaultLangiumDocumentFactory {
    private readonly shared: LangiumSharedCoreServices;

    constructor(services: LangiumSharedCoreServices) {
        super(services);
        this.shared = services;
    }

    protected override getInitialText(uri: URI, token: Cancellation.CancellationToken): Promise<string> {
        return this.memoryText(uri) ?? super.getInitialText(uri, token);
    }

    protected override getUpdatedText<T extends AstNode>(document: LangiumDocument<T>, textDocument: TextDocument | undefined, token: Cancellation.CancellationToken): Promise<string> {
        return this.memoryText(document.uri) ?? super.getUpdatedText(document, textDocument, token);
    }

    private memoryText(uri: URI): Promise<string> | undefined {
        if (!isLibraryUri(uri)) return undefined;
        return Promise.resolve(librariesOf(this.shared).get(libraryName(uri) ?? '')?.source ?? '');
    }
}

/**
 * Replaces the libraries of a running workspace and rebuilds it: library documents come, go or get their new text,
 * a `.af` file that became (or stopped being) a library leaves (or joins) the workspace, and every other document is
 * linked and validated again, without reading it anew (`use`, scopes and checks depend on the libraries).
 * Call it under the workspace lock, as the language server does for its own updates.
 */
export async function replaceLibraries(shared: LangiumSharedCoreServices, libraries: readonly LibrarySource[], token = Cancellation.CancellationToken.None): Promise<void> {
    const before = librariesOf(shared);
    const oldFiles = before.all().flatMap(l => l.path ? [l.path] : []);
    setLibraries(shared, libraries);
    const after = librariesOf(shared);
    const documents = shared.workspace.LangiumDocuments;
    const factory = shared.workspace.LangiumDocumentFactory;

    const deleted: URI[] = [];
    // libraries that are gone, and files that are libraries now (they were ordinary documents)
    for (const library of before.all()) if (!after.get(library.name)) deleted.push(before.uri(library.name));
    for (const library of after.all()) {
        const file = library.path && URI.file(library.path);
        if (file && documents.hasDocument(file)) deleted.push(file);
    }
    // new libraries need a document before the update can rebuild it
    for (const library of after.all()) {
        const uri = after.uri(library.name);
        if (!documents.hasDocument(uri)) documents.addDocument(factory.fromString(library.source, uri));
    }
    // libraries with a new text are parsed again (the factory reads it from the registry)
    const changed = after.all().filter(l => { const old = before.get(l.name); return old && old.source !== l.source; }).map(l => after.uri(l.name));
    // files that stopped being libraries become ordinary documents again
    for (const path of oldFiles) if (!after.hasFile(path)) changed.push(URI.file(path));
    // everything else: link and validate again
    const builder = shared.workspace.DocumentBuilder;
    const gone = new Set(deleted.map(String));
    for (const document of documents.all) {
        if (!isBuiltinUri(document.uri) && !gone.has(document.uri.toString()) && document.state > DocumentState.ComputedScopes) {
            builder.resetToState(document, DocumentState.ComputedScopes);
        }
    }
    await builder.update(changed, deleted, token);
}

/** Errors in the text of each library (it then loads, but what follows the error is missing), by library name. */
export function libraryErrors(shared: LangiumSharedCoreServices): Map<string, string[]> {
    const registry = librariesOf(shared);
    const result = new Map<string, string[]>();
    for (const library of registry.all()) {
        const document = shared.workspace.LangiumDocuments.getDocument(registry.uri(library.name));
        const errors = (document?.diagnostics ?? []).filter(d => d.severity === 1)
            .map(d => `Zeile ${d.range.start.line + 1}: ${typeof d.message === 'string' ? d.message : String(d.message)}`);
        if (errors.length > 0) result.set(library.name, errors);
    }
    return result;
}
