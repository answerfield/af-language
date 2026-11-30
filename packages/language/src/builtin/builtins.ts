import { DefaultWorkspaceManager, URI, type FileSystemNode, type LangiumDocument, type LangiumSharedCoreServices, type WorkspaceFolder } from 'langium';
import { PRELUDE } from './prelude.generated.js';
import { librariesOf } from './libraries.js';

export { PRELUDE };

/** URI scheme of the built-in document, the prelude: what the runtime implements itself. */
export const BUILTIN_SCHEME = 'af-builtin';

const PRELUDE_URI = URI.parse(`${BUILTIN_SCHEME}:///prelude.af`);

/** True if the URI points to the built-in document (the prelude). */
export function isBuiltinUri(uri: URI): boolean {
    return uri.scheme === BUILTIN_SCHEME;
}

/**
 * True for the prelude source in a checkout of AF or an installed package (language/src/builtin/prelude.af). It is
 * loaded as a built-in already; loaded again as a workspace file it would shadow it.
 */
export function isLibrarySource(path: string): boolean {
    return /(^|[\\/])language[\\/]src[\\/]builtin[\\/]prelude\.af$/.test(path);
}

/** URIs and sources of the built-in documents: the embedded prelude. */
export function builtinSources(): ReadonlyArray<{ uri: URI; text: string }> {
    return [{ uri: PRELUDE_URI, text: PRELUDE }];
}

/** Creates (but does not register or build) a document for the prelude and for each library the host gave (see createItemServices). */
export async function createBuiltinDocuments(shared: LangiumSharedCoreServices): Promise<LangiumDocument[]> {
    const factory = shared.workspace.LangiumDocumentFactory;
    const registry = librariesOf(shared);
    const libraries = registry.all().map(l => ({ uri: registry.uri(l.name), text: l.source }));
    return [...builtinSources(), ...libraries].map(({ uri, text }) => factory.fromString(text, uri));
}

/**
 * Adds the prelude and the host's libraries to the document store and builds them.
 * For tests and tools that run without a language server.
 */
export async function loadBuiltinDocuments(shared: LangiumSharedCoreServices): Promise<LangiumDocument[]> {
    const documents = shared.workspace.LangiumDocuments;
    const loaded = (await createBuiltinDocuments(shared)).filter(d => !documents.hasDocument(d.uri));
    loaded.forEach(d => documents.addDocument(d));
    await shared.workspace.DocumentBuilder.build(loaded, { validation: true });
    return loaded;
}

/** Workspace manager that adds the built-in libraries and the host's libraries to every workspace. */
export class ItemWorkspaceManager extends DefaultWorkspaceManager {
    protected readonly shared: LangiumSharedCoreServices;

    constructor(services: LangiumSharedCoreServices) {
        super(services);
        this.shared = services;
    }

    protected override async loadAdditionalDocuments(_folders: WorkspaceFolder[], collector: (document: LangiumDocument) => void): Promise<void> {
        (await createBuiltinDocuments(this.shared)).forEach(collector);
    }

    override shouldIncludeEntry(entry: FileSystemNode): boolean {
        return super.shouldIncludeEntry(entry)
            && !(entry.isFile && (isLibrarySource(entry.uri.path) || librariesOf(this.shared).hasFile(entry.uri.fsPath)));
    }
}
