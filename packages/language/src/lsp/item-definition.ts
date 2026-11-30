import { CstUtils, type LangiumDocument, type MaybePromise } from 'langium';
import { DefaultDefinitionProvider, type LangiumServices } from 'langium/lsp';
import type { DefinitionParams, LocationLink } from 'vscode-languageserver';
import { isUse } from '../generated/ast.js';
import { librariesOf } from '../builtin/libraries.js';

/** Go to definition, also from `use geometry` to the library's file (which is no reference in the grammar). */
export class ItemDefinitionProvider extends DefaultDefinitionProvider {
    constructor(protected readonly services: LangiumServices) {
        super(services);
    }

    override getDefinition(document: LangiumDocument, params: DefinitionParams): MaybePromise<LocationLink[] | undefined> {
        const use = useAt(document, document.textDocument.offsetAt(params.position));
        if (!use) return super.getDefinition(document, params);
        const registry = librariesOf(this.services.shared);
        if (!registry.get(use.library)) return undefined;
        const start = { line: 0, character: 0 };
        return [{
            targetUri: registry.uri(use.library).toString(), targetRange: { start, end: start }, targetSelectionRange: { start, end: start },
            ...(use.$cstNode ? { originSelectionRange: use.$cstNode.range } : {})
        }];
    }
}

/** The `use` line at an offset, if any. */
export function useAt(document: LangiumDocument, offset: number) {
    const root = document.parseResult.value.$cstNode;
    const leaf = root && CstUtils.findLeafNodeAtOffset(root, offset);
    return leaf && isUse(leaf.astNode) ? leaf.astNode : undefined;
}
