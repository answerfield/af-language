import { AstUtils, stream, type AstNodeDescription, type IndexManager, type LangiumDocument, type ReferenceInfo, type Stream } from 'langium';
import { DefaultCompletionProvider, type CompletionContext, type CompletionValueItem, type LangiumServices } from 'langium/lsp';
import { CompletionItemKind, type CompletionList, type CompletionParams } from 'vscode-languageserver';
import { isLibraryUri, librariesOf, libraryName } from '../builtin/libraries.js';
import { usesOf } from '../item-scope.js';
import { useInsertion } from '../editing/edits.js';
import { libraryMarkdown, libraryOverviews, ORIGIN_NAMES } from '../library-overview.js';
import type { ItemServices } from '../item-module.js';

/**
 * Completion that also offers the declarations of libraries a document does not include yet; choosing one adds
 * `use <library>`.
 */
export class ItemCompletionProvider extends DefaultCompletionProvider {
    protected readonly index: IndexManager;

    constructor(protected readonly services: LangiumServices) {
        super(services);
        this.index = services.shared.workspace.IndexManager;
    }

    /** After `use`: the libraries the document does not include yet, with version, origin and contents. */
    override async getCompletion(document: LangiumDocument, params: CompletionParams): Promise<CompletionList | undefined> {
        const line = document.textDocument.getText({ start: { line: params.position.line, character: 0 }, end: params.position });
        const typed = /^\s*use\s+([a-z0-9_]*)$/.exec(line);
        if (!typed) return super.getCompletion(document, params);
        const uses = usesOf(document);
        const start = { line: params.position.line, character: params.position.character - typed[1].length };
        return {
            isIncomplete: false,
            items: libraryOverviews(this.services as ItemServices).filter(o => !uses.includes(o.name) && !librariesOf(this.services.shared).isImplicit(o.name)).map(o => ({
                label: o.name, kind: CompletionItemKind.Module, detail: `${o.version}, ${ORIGIN_NAMES[o.origin]}`,
                documentation: { kind: 'markdown', value: libraryMarkdown(o) },
                textEdit: { range: { start, end: params.position }, newText: o.name }
            }))
        };
    }

    protected override getReferenceCandidates(refInfo: ReferenceInfo, context: CompletionContext): Stream<AstNodeDescription> {
        const visible = super.getReferenceCandidates(refInfo, context).toArray();
        if (refInfo.property !== 'target') return stream(visible);
        const names = new Set(visible.map(d => d.name));
        const uses = usesOf(AstUtils.getDocument(refInfo.container));
        const types = new Set(visible.map(d => d.type));
        const more = this.index.allElements()
            .filter(d => isLibraryUri(d.documentUri) && !uses.includes(libraryName(d.documentUri)!) && !names.has(d.name) && types.has(d.type));
        return stream(visible, more);
    }

    protected override createReferenceCompletionItem(description: AstNodeDescription, refInfo: ReferenceInfo, context: CompletionContext): CompletionValueItem {
        const item = super.createReferenceCompletionItem(description, refInfo, context);
        const library = libraryName(description.documentUri);
        const use = library && !librariesOf(this.services.shared).isImplicit(library) ? useInsertion(context.document, library) : undefined;
        if (!library || !use) return item;
        const at = context.textDocument.positionAt(use.offset);
        return { ...item, detail: `use ${library}`, additionalTextEdits: [{ range: { start: at, end: at }, newText: use.text }] };
    }
}
