import { AstUtils, type AstNode, type LangiumDocument, type MaybePromise } from 'langium';
import type { Hover, HoverParams } from 'vscode-languageserver';
import { MultilineCommentHoverProvider, type LangiumServices } from 'langium/lsp';
import {
    isBinding, isCodingRule, isComponent, isElementDecl, isEnumMember, isForVariable, isFunctionDecl, isItem,
    isLetDecl, isParameter, isStateDecl, isBooklet, type Parameter, type TypeParameter
} from '../generated/ast.js';
import { declarationDoc, declarationTags, parameterDoc, type DocServices } from '../docs.js';
import { printType, type TypeSystem } from '../type-system.js';
import type { ItemAddedServices } from '../item-module.js';
import { builtinElementOf, isScoreRule, itemRefOf } from '../item-scope.js';
import { libraryName, librariesOf, type LibraryRegistry } from '../builtin/libraries.js';
import { libraryMarkdown, libraryOverview } from '../library-overview.js';
import type { ItemServices } from '../item-module.js';
import { useAt } from './item-definition.js';

/** Hover showing a declaration's signature (with inferred types) followed by its doc comment. */
export class ItemHoverProvider extends MultilineCommentHoverProvider {
    protected readonly types: TypeSystem;
    protected readonly docs: DocServices;
    protected readonly libraries: LibraryRegistry;

    constructor(services: LangiumServices & ItemAddedServices) {
        super(services);
        this.types = services.types.TypeSystem;
        this.docs = services;
        this.libraries = librariesOf(services.shared);
    }

    /** Over `use geometry`: what the library is and contains (the name is no reference in the grammar). */
    override async getHoverContent(document: LangiumDocument, params: HoverParams): Promise<Hover | undefined> {
        const use = useAt(document, document.textDocument.offsetAt(params.position));
        if (!use) return super.getHoverContent(document, params);
        const overview = libraryOverview(this.docs as ItemServices, use.library);
        return { contents: { kind: 'markdown', value: overview ? libraryMarkdown(overview) : `Bibliothek \`${use.library}\` gibt es hier nicht.` } };
    }

    protected override getAstNodeHoverContent(node: AstNode): MaybePromise<string | undefined> {
        const signature = this.signature(node);
        const comment = isParameter(node) ? parameterDoc(this.docs, node) : this.describe(node);
        const parts = [signature ? '```af\n' + signature + '\n```' : undefined, comment, this.origin(node)].filter(Boolean);
        return parts.length > 0 ? parts.join('\n\n---\n\n') : undefined;
    }

    /** For a declaration from a library: which one, in which version. */
    protected origin(node: AstNode): string | undefined {
        const name = libraryName(AstUtils.getDocument(node).uri);
        const library = name ? this.libraries.get(name) : undefined;
        return library ? `Bibliothek \`${library.name}\` (${library.package ?? library.name} ${library.version})` : undefined;
    }

    /** Description without tags, then the parameters (`@param name text`) as a list, then the example (`@example`). */
    protected describe(node: AstNode): string | undefined {
        const { text, params } = declarationDoc(this.docs, node);
        const list = params.map(([name, about]) => `- \`${name}\`: ${about}`).join('\n');
        const { example, see } = declarationTags(this.docs, node);
        return [text, list, example ? 'Beispiel:\n\n```af\n' + example + '\n```' : '', see ? `[In der Referenz ↗](${see})` : '']
            .filter(Boolean).join('\n\n') || undefined;
    }

    protected signature(node: AstNode): string | undefined {
        const type = (n: AstNode) => printType(this.types.typeOfDeclaration(n));
        if (isComponent(node)) {
            const response = node.responseType ? `: response ${printType(this.types.declaredType(node.responseType))}` : '';
            return `component ${node.name}(${params(node.parameters)})${response}`;
        }
        if (isElementDecl(node)) {
            const events = node.events.length > 0 ? `\n  events ${node.events.map(e => e.name).join(', ')}` : '';
            return `element ${node.name}${typeParams(node.typeParameters)}(${params(node.parameters)})${node.acceptsChildren ? ' { … }' : ''}${events}`;
        }
        if (isFunctionDecl(node)) {
            return `fn ${node.name}${typeParams(node.typeParameters)}(${params(node.parameters)}): ${node.returnType.$cstNode?.text ?? ''}`;
        }
        if (isItem(node)) return `item ${node.name}${node.title ? ' "' + node.title + '"' : ''}`;
        if (isBooklet(node)) {
            const parts = node.body.filter(s => builtinElementOf(s) === 'part');
            const items = AstUtils.streamAllContents(node).filter(n => itemRefOf(n) !== undefined).count();
            return `booklet ${node.name}${node.title ? ' "' + node.title + '"' : ''}\n  ${parts.length} Teil(e), ${items} Aufgabe(n)`;
        }
        if (isParameter(node)) return `(Parameter) ${param(node)}`;
        if (isStateDecl(node)) return `state ${node.name}: ${type(node)}`;
        if (isLetDecl(node)) return `let ${node.name}: ${type(node)}`;
        if (isForVariable(node)) return `(Schleifenvariable) ${node.name}: ${type(node)}`;
        if (isBinding(node)) {
            const owner = AstUtils.getContainerOfType(node, isItem);
            return `(Antwort${owner ? ' in ' + owner.name : ''}) ${node.name}: ${type(node)}`;
        }
        if (isCodingRule(node)) return isScoreRule(node) ? `(Score) ${node.name}: ${type(node)}` : `(Kodierregel) ${node.name}`;
        if (isEnumMember(node)) return `${node.$container.name}.${node.name}`;
        return undefined;
    }
}

function typeParams(tps: TypeParameter[]): string {
    return tps.length > 0 ? `<${tps.map(t => t.name).join(', ')}>` : '';
}

function params(ps: Parameter[]): string {
    return ps.map(param).join(', ');
}

function param(p: Parameter): string {
    const def = p.defaultValue?.$cstNode ? ` = ${p.defaultValue.$cstNode.text}` : '';
    return `${p.variadic ? '...' : p.isState ? 'state ' : ''}${p.name}: ${p.type.$cstNode?.text ?? ''}${def}`;
}
