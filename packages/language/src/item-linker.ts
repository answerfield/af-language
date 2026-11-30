import { AstUtils, DefaultLinker, type AstNodeDescription, type LinkingError, type ReferenceInfo } from 'langium';
import { isReference, type Document } from './generated/ast.js';
import type { ItemServices } from './item-module.js';
import { isLibraryUri, librariesOf, libraryName } from './builtin/libraries.js';
import { similarName } from './similar.js';

/** German noun for each reference target type, used in linking error messages. */
const KIND: Readonly<Record<string, string>> = {
    NamedElement: 'Name',
    Parameter: 'Parameter',
    EventDecl: 'Ereignis',
    StateDecl: 'Zustand',
    Writable: 'Zustand',
    Binding: 'Antwort',
    Item: 'Aufgabe'
};

/**
 * Linker with German messages for unresolved references: lists the allowed members when an enum value is expected,
 * names the library that declares an unknown name, and suggests a similar name (a quick fix replaces it, see
 * `item-code-actions.ts`, which reads the suggestion from the message).
 */
export class ItemLinker extends DefaultLinker {
    constructor(protected readonly services: ItemServices) {
        super(services);
    }

    protected override createLinkingError(refInfo: ReferenceInfo, targetDescription?: AstNodeDescription): LinkingError {
        const error = super.createLinkingError(refInfo, targetDescription);
        const name = refInfo.reference.$refText;
        const container = refInfo.container;
        const expected = isReference(container) ? this.services.types.TypeSystem.expectedEnum(container) : undefined;
        if (expected) {
            const similar = similarName(name, expected.members.map(m => m.name));
            return { ...error, message: `'${name}' gibt es bei ${expected.name} nicht.${meant(similar)} Erlaubt: ${expected.members.map(m => m.name).join(', ')}.` };
        }
        const kind = KIND[this.reflection.getReferenceType(refInfo)] ?? 'Name';
        // a library this document does not include yet; one it includes hides the name for another reason
        const used = new Set((AstUtils.getDocument(container).parseResult.value as Document).uses?.map(u => u.library) ?? []);
        const libraries = this.services.shared.workspace.IndexManager.allElements()
            .filter(d => d.name === name && isLibraryUri(d.documentUri)).map(d => libraryName(d.documentUri)!)
            .filter(l => !used.has(l) && !librariesOf(this.services.shared).isImplicit(l)).distinct().toArray().sort();
        if (libraries.length > 0) {
            const uses = libraries.map(l => `\`use ${l}\``).join(' oder ');
            return { ...error, message: `'${name}' steht in der Bibliothek ${libraries.join(' und ')}: mit ${uses} am Anfang der Datei einbinden.` };
        }
        const similar = similarName(name, this.scopeProvider.getScope(refInfo).getAllElements().map(d => d.name));
        return { ...error, message: `${kind} '${name}' ist hier nicht bekannt.${meant(similar)}` };
    }
}

/** „ Meintest du 'x'?“, or nothing; the quick fix reads the name back from this sentence. */
function meant(similar: string | undefined): string {
    return similar ? ` Meintest du '${similar}'?` : '';
}
