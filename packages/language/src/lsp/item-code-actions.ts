import { AstUtils, CstUtils, DocumentValidator, GrammarUtils, type IndexManager, type LangiumDocument, type LinkingErrorData, type MaybePromise } from 'langium';
import type { CodeActionProvider } from 'langium/lsp';
import { CodeActionKind, type CodeAction, type CodeActionParams, type Command, type Diagnostic } from 'vscode-languageserver';
import { isBinaryExpression, isContentStatement, isReference, isValueArgument, type Document } from '../generated/ast.js';
import { numberedOptions } from '../options.js';
import { IssueCodes } from '../item-validator.js';
import { isLibraryUri, librariesOf, libraryName, type LibraryRegistry } from '../builtin/libraries.js';
import { useInsertion } from '../editing/edits.js';
import type { ItemServices } from '../item-module.js';

/** Quick fixes for diagnostics that carry a code (see {@link IssueCodes}) and for names a library declares. */
export class ItemCodeActionProvider implements CodeActionProvider {
    protected readonly index: IndexManager;
    protected readonly libraries: () => LibraryRegistry;
    protected readonly docs: ItemServices;

    constructor(services: ItemServices) {
        this.docs = services;
        this.index = services.shared.workspace.IndexManager;
        this.libraries = () => librariesOf(services.shared);
    }

    getCodeActions(document: LangiumDocument, params: CodeActionParams): MaybePromise<Array<Command | CodeAction>> {
        return params.context.diagnostics.flatMap(d => {
            if ((d.data as { code?: string } | undefined)?.code === DocumentValidator.LinkingError) {
                return [...this.useActions(document, d), ...this.similarAction(document, d)];
            }
            const action = this.createAction(document as LangiumDocument<Document>, d);
            return action ? [action] : [];
        });
    }

    /** Unknown name that a library declares: include the library. */
    protected useActions(document: LangiumDocument, diagnostic: Diagnostic): CodeAction[] {
        const name = (diagnostic.data as LinkingErrorData).refText;
        const registry = this.libraries();
        const libraries = this.index.allElements().filter(d => d.name === name && isLibraryUri(d.documentUri))
            .map(d => libraryName(d.documentUri)!).filter(l => !registry.isImplicit(l)).distinct().toArray().sort();
        return libraries.flatMap(library => {
            const use = useInsertion(document, library);
            if (!use) return [];
            const at = document.textDocument.positionAt(use.offset);
            return [{
                title: `use ${library} einfügen`, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic], isPreferred: libraries.length === 1,
                edit: { changes: { [document.textDocument.uri]: [{ range: { start: at, end: at }, newText: use.text }] } }
            }];
        });
    }

    /** Unknown name close to a known one (the linker's „Meintest du 'x'?“): replace it. */
    protected similarAction(document: LangiumDocument, diagnostic: Diagnostic): CodeAction[] {
        const similar = /Meintest du '([^']+)'\?/.exec(String(diagnostic.message))?.[1];
        if (!similar) return [];
        return [{
            title: `Durch '${similar}' ersetzen`, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic], isPreferred: true,
            edit: { changes: { [document.textDocument.uri]: [{ range: diagnostic.range, newText: similar }] } }
        }];
    }

    protected createAction(document: LangiumDocument<Document>, diagnostic: Diagnostic): CodeAction | undefined {
        const code = (diagnostic.data as { code?: string } | undefined)?.code;
        const root = document.parseResult.value.$cstNode;
        if (!code || !root) return undefined;
        const offset = document.textDocument.offsetAt(diagnostic.range.start);
        const leaf = CstUtils.findLeafNodeAtOffset(root, offset);
        if (!leaf) return undefined;
        const uri = document.textDocument.uri;
        const edit = (range: { start: number; end: number }, newText: string, title: string): CodeAction => ({
            title, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic], isPreferred: true,
            edit: { changes: { [uri]: [{ range: { start: document.textDocument.positionAt(range.start), end: document.textDocument.positionAt(range.end) }, newText }] } }
        });

        switch (code) {
            case IssueCodes.UnboundResponse: {
                const statement = AstUtils.getContainerOfType(leaf.astNode, isContentStatement);
                const call = statement && isReference(statement.expression) ? statement.expression : undefined;
                if (!statement?.$cstNode || !call) return undefined;
                const name = lowerFirst(call.target.$refText);
                return edit({ start: statement.$cstNode.offset, end: statement.$cstNode.offset }, `${name} = `, `Antwort als '${name}' binden`);
            }
            case IssueCodes.MissingLabel: {
                const call = AstUtils.getContainerOfType(leaf.astNode, isReference);
                const open = call?.$cstNode ? GrammarUtils.findNodeForKeyword(call.$cstNode, '(') : undefined;
                if (!call || !open) return undefined;
                const separator = call.arguments.length > 0 ? ', ' : '';
                return edit({ start: open.end, end: open.end }, `label: ""${separator}`, "'label' ergänzen");
            }
            case IssueCodes.OptionNumbers: {
                const comparison = AstUtils.getContainerOfType(leaf.astNode, isBinaryExpression);
                const numbered = comparison && numberedOptions(this.docs, comparison);
                if (!numbered?.target.$cstNode) return undefined;
                return edit({ start: numbered.target.$cstNode.offset, end: numbered.target.$cstNode.end }, numbered.text, `Als ${numbered.text} schreiben`);
            }
            case IssueCodes.PointNotation: {
                const call = AstUtils.getContainerOfType(leaf.astNode, isReference);
                const [x, y] = (call?.arguments ?? []).map(a => isValueArgument(a) ? a.value.$cstNode?.text : undefined);
                if (!call?.$cstNode || !x || !y) return undefined;
                return edit({ start: call.$cstNode.offset, end: call.$cstNode.end }, `(${x} | ${y})`, `Als (${x} | ${y}) schreiben`);
            }
        }
        return undefined;
    }
}

function lowerFirst(s: string): string {
    return s.charAt(0).toLowerCase() + s.slice(1);
}
