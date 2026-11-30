import { isJSDoc, parseJSDoc, type AstNode, type CommentProvider, type DocumentationProvider, type JSDocComment, type JSDocTag } from 'langium';
import { isEnumDecl, type EnumDecl, type Parameter } from './generated/ast.js';
import type { TypeSystem } from './type-system.js';

/** What the doc texts need: comments, Langium's documentation and the declared types (for enumeration values). */
export interface DocServices {
    documentation: { CommentProvider: CommentProvider; DocumentationProvider: DocumentationProvider };
    types: { TypeSystem: TypeSystem };
}

/** Doc comment as JSDoc, if the node has one. */
export function jsdocOf(services: DocServices, node: AstNode): JSDocComment | undefined {
    const comment = services.documentation.CommentProvider.getComment(node);
    return comment && isJSDoc(comment) ? parseJSDoc(comment) : undefined;
}

/**
 * Doc comment of a declaration as Markdown: the description without tags, and the `@param` lines as
 * `[name, text]`. Without a JSDoc comment, Langium's documentation is the description.
 */
export function declarationDoc(services: DocServices, node: AstNode): { text?: string; params: Array<[string, string]> } {
    const doc = jsdocOf(services, node);
    if (!doc) {
        const text = services.documentation.DocumentationProvider.getDocumentation(node);
        return { ...(text ? { text } : {}), params: [] };
    }
    const text = doc.elements.filter(e => !isTag(e)).map(e => e.toMarkdown()).join('\n\n').trim();
    const params = doc.getTags('param').map(paramTag).filter((t): t is [string, string] => t !== undefined);
    return { ...(text ? { text } : {}), params };
}

/**
 * Doc of a parameter as Markdown: its own doc comment, else the `@param` line of its element, component or function;
 * for a parameter of an enumeration type also the values and what they mean.
 */
export function parameterDoc(services: DocServices, param: Parameter): string | undefined {
    const own = services.documentation.DocumentationProvider.getDocumentation(param);
    const owner = param.$container;
    const tag = owner ? jsdocOf(services, owner)?.getTags('param').map(paramTag).find(t => t?.[0] === param.name)?.[1] : undefined;
    const type = services.types.TypeSystem.declaredType(param.type);
    const inner = type.kind === 'optional' ? type.inner : type;
    const decl = inner.kind === 'enum' && isEnumDecl(inner.decl) ? inner.decl : undefined;
    return [own ?? tag, decl ? enumValuesDoc(services, decl) : undefined].filter(Boolean).join('\n\n') || undefined;
}

/** The values of an enumeration as a Markdown list, each with the first sentence of its doc comment. */
export function enumValuesDoc(services: DocServices, decl: EnumDecl): string {
    return decl.members.map(m => {
        const about = jsdocOf(services, m)?.elements.filter(e => !isTag(e)).map(e => e.toString()).join(' ').trim();
        return `- \`${m.name}\`${about ? ': ' + firstSentence(about) : ''}`;
    }).join('\n');
}

/** What the editor reads from the tags of a doc comment (see docs/entwurf-editor-bibliotheken.md). */
export interface DeclarationTags {
    /** Palette group (`@group`); only the prelude and implicit libraries (std) may set it, other libraries keep their own group. */
    group?: string;
    /** Symbol from the designer's set (`@icon`). */
    icon?: string;
    /** Source inserted from the palette (`@template`), without a binding. */
    template?: string;
    /** Example of use (`@example`), AF source. */
    example?: string;
    /**
     * Parameter whose list the response numbers from 1 (`@options options`), e.g. the options of a choice: the coding
     * offers one rule per entry, labelled with its text.
     */
    options?: string;
    /** Left out of palette, completion and overview (`@intern`). */
    intern: boolean;
    /** Where the reference explains it (`@see`), as an absolute URL; see {@link referenceUrl}. */
    see?: string;
}

/** Address of the published documentation; relative `@see` paths of prelude, std and the official libraries start here. */
export const DOCS_BASE = 'https://answerfield.github.io/';

/** `@see item-types#auswahl` → the page on the documentation site; full URLs (other libraries) stay as they are. */
export function referenceUrl(see: string): string {
    return /^https?:\/\//.test(see) ? see : DOCS_BASE + see.replace(/^\//, '');
}

/** The editor tags of a declaration's doc comment; code blocks lose their common indentation. */
export function declarationTags(services: DocServices, node: AstNode): DeclarationTags {
    const doc = jsdocOf(services, node);
    const text = (name: string) => doc?.getTag(name)?.content.toString().trim();
    const code = (name: string) => {
        const raw = doc?.getTag(name)?.content.toString();
        return raw === undefined ? undefined : dedent(raw) || undefined;
    };
    const group = text('group'), icon = text('icon'), template = code('template'), example = code('example'), see = text('see');
    const options = text('options');
    return {
        ...(group ? { group } : {}), ...(icon ? { icon } : {}), ...(template ? { template } : {}), ...(example ? { example } : {}),
        ...(options ? { options } : {}),
        ...(see ? { see: referenceUrl(see) } : {}),
        intern: doc?.getTag('intern') !== undefined || /@intern\b/.test(services.documentation.CommentProvider.getComment(node) ?? '')
    };
}

/** Abbreviations whose full stop ends no sentence (besides single letters as in „z. B.“ or „d. h.“). */
const ABBREVIATIONS = new Set(['bzw', 'ca', 'vgl', 'etc', 'evtl', 'ggf', 'inkl', 'max', 'min', 'nr']);

/**
 * What a building block is, for short listings (palette, overview): the first sentence up to its first semicolon;
 * what follows is usually about parameters, which the form shows at their fields.
 */
export function summaryOf(text: string): string {
    const flat = text.split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
    let sentence = flat;
    for (const m of flat.matchAll(/\.(?=\s)/g)) {
        const word = /[\p{L}\d]*$/u.exec(flat.slice(0, m.index))![0];
        if (word.length === 1 || ABBREVIATIONS.has(word.toLowerCase())) continue;
        sentence = flat.slice(0, m.index + 1);
        break;
    }
    const semicolon = sentence.indexOf(';');
    return semicolon > 0 ? `${sentence.slice(0, semicolon)}.` : sentence;
}

/** Removes leading and trailing blank lines and the indentation all lines share. */
function dedent(text: string): string {
    const lines = text.replace(/^\s*\n|\n\s*$/g, '').split('\n');
    const indent = Math.min(...lines.filter(l => l.trim()).map(l => /^ */.exec(l)![0].length));
    return lines.map(l => l.slice(Number.isFinite(indent) ? indent : 0)).join('\n').trim();
}

function isTag(e: unknown): e is JSDocTag {
    return typeof e === 'object' && e !== null && 'name' in e && 'content' in e;
}

/** `@param name text` → [name, text]. */
function paramTag(tag: JSDocTag): [string, string] | undefined {
    const m = /^\s*([A-Za-z_]\w*)\s+([\s\S]*)$/.exec(tag.content.toString());
    return m ? [m[1], m[2].replace(/\s+/g, ' ').trim()] : undefined;
}

function firstSentence(text: string): string {
    const m = /^(.+?[.:])(\s|$)/.exec(text.replace(/\s+/g, ' '));
    return (m ? m[1] : text).replace(/[.:]$/, '');
}
