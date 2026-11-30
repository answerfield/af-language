import {
    DefaultDocumentValidator, DefaultLexerErrorMessageProvider, DocumentValidator, LangiumParserErrorMessageProvider,
    type LangiumDocument, type ValidationOptions
} from 'langium';
import type { Diagnostic } from 'vscode-languageserver-types';
import { isReference } from './generated/ast.js';

/** The parts of Chevrotain's token types and tokens the messages use. */
type TokenType = { name: string };
type IToken = { image: string; tokenType: TokenType };
type CancellationToken = Parameters<DefaultDocumentValidator['validateDocument']>[2];

/** What a token stands for, in the words of a message: terminals by meaning, keywords and symbols as written. */
const TERMINALS: Readonly<Record<string, string>> = {
    ID: 'ein Name',
    STRING: 'ein Text in Anführungszeichen',
    INT: 'eine Zahl',
    DEC: 'eine Zahl',
    DIMENSION: 'eine Größe oder Dauer wie 4em oder 30s',
    EOF: 'das Dateiende'
};

/** Closing symbols: a missing one is the most common syntax error, so it is named as such. */
const CLOSERS: Readonly<Record<string, string>> = {
    ')': 'eine schließende Klammer `)`',
    '}': 'eine schließende geschweifte Klammer `}`',
    ']': 'eine schließende eckige Klammer `]`'
};

const TOP_LEVEL = '`item`, `coding`, `component`, `booklet`, `fn`, `enum`, `metadata` oder `use`';

/** Keywords that may also be names (see the rule `Name` in the grammar): where a name is expected, they say nothing more. */
const NAME_KEYWORDS = new Set(['`builtin`', '`element`', '`events`', '`use`', '`metadata`', '`meta`']);

function keyword(type: TokenType): string | undefined {
    if (TERMINALS[type.name]) return undefined;
    return type.name.endsWith(':KW') ? type.name.slice(0, -3) : type.name;
}

function describe(type: TokenType): string {
    const word = keyword(type);
    return word === undefined ? TERMINALS[type.name] : `\`${word}\``;
}

function found(token: IToken): string {
    return token.tokenType.name === 'EOF' ? 'das Dateiende' : `\`${token.image}\``;
}

/** Joins alternatives: „a, b oder c“. */
function either(items: string[]): string {
    return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} oder ${items.at(-1)}`;
}

const PARAMETER_WITHOUT_VALUE = 'Nach dem Parameternamen und `:` fehlt ein Wert, z. B. `label: "Frage"`.';

/**
 * Syntax errors in German and in terms of the language: what is missing at this place, with the token found, instead
 * of Chevrotain's lists of token sequences.
 */
export class ItemParserErrorMessageProvider extends LangiumParserErrorMessageProvider {
    override buildMismatchTokenMessage({ expected, actual }: { expected: TokenType; actual: IToken; previous: IToken; ruleName: string }): string {
        const word = keyword(expected);
        if (expected.name === 'EOF') return this.unexpected(actual);
        // `name: ` without a value: the parser took the name as a value and now expects the end of the call
        if (word === ')' && actual.image === ':') return PARAMETER_WITHOUT_VALUE;
        if (word && CLOSERS[word]) return `Hier fehlt ${CLOSERS[word]}; gefunden: ${found(actual)}.`;
        return `Hier wird ${describe(expected)} erwartet; gefunden: ${found(actual)}.`;
    }

    override buildNotAllInputParsedMessage({ firstRedundant }: { firstRedundant: IToken; ruleName: string }): string {
        return this.unexpected(firstRedundant);
    }

    override buildNoViableAltMessage({ expectedPathsPerAlt, actual, previous, ruleName }: {
        expectedPathsPerAlt: TokenType[][][]; actual: IToken[]; previous: IToken; customUserDescription?: string; ruleName: string;
    }): string {
        const first = [...new Set(expectedPathsPerAlt.flatMap(alt => alt.map(path => path[0])).filter(t => t !== undefined).map(describe))];
        // `name: ` without a value before `)` or `,` (where a value may come, not a type as in `x: Int`)
        if (previous?.image === ':' && [')', ','].includes(actual[0]?.image ?? '') && first.includes(TERMINALS.INT)) return PARAMETER_WITHOUT_VALUE;
        return this.missing(ruleName, first, actual[0]);
    }

    override buildEarlyExitMessage({ expectedIterationPaths, actual, ruleName }: {
        expectedIterationPaths: TokenType[][]; actual: IToken[]; previous: IToken; customUserDescription?: string; ruleName: string;
    }): string {
        const first = [...new Set(expectedIterationPaths.map(path => path[0]).filter(t => t !== undefined).map(describe))];
        return this.missing(ruleName, first, actual[0]);
    }

    /** Something where nothing more may come: a surplus closing symbol, or a word that starts no declaration. */
    protected unexpected(token: IToken): string {
        if (token.image in CLOSERS) return `${found(token)} ist hier zu viel: Hier ist nichts mehr offen, das sie schließt.`;
        return `${found(token)} ist hier unbekannt. Auf oberster Ebene einer Datei stehen ${TOP_LEVEL}.`;
    }

    protected missing(ruleName: string, expected: string[], actual: IToken | undefined): string {
        const at = actual ? `; gefunden: ${found(actual)}` : '';
        // where a number, a text and a name would all do, a value is missing
        if ([TERMINALS.INT, TERMINALS.STRING, TERMINALS.ID].every(t => expected.includes(t))) {
            return `Hier fehlt ein Wert, etwa eine Zahl, ein Text in Anführungszeichen oder ein Name${at}.`;
        }
        if (ruleName === 'TopLevelElement' || ruleName === 'Document') return `Hier wird ${TOP_LEVEL} erwartet${at}.`;
        const named = expected.includes(TERMINALS.ID) ? expected.filter(e => !NAME_KEYWORDS.has(e)) : expected;
        const shown = named.length > 6 ? [...named.slice(0, 6), '…'] : named;
        return `Hier wird ${either(shown)} erwartet${at}.`;
    }
}

/** Characters the lexer cannot read, in German; an unclosed text and a semicolon get their own explanation. */
export class ItemLexerErrorMessageProvider extends DefaultLexerErrorMessageProvider {
    override buildUnexpectedCharactersMessage(fullText: string, startOffset: number, length: number): string {
        const text = fullText.substring(startOffset, startOffset + length);
        if (text.startsWith('"')) return 'Ein Text ist nicht abgeschlossen: Es fehlt das schließende `"`.';
        if (text === ';') return '`;` gibt es hier nicht: Anweisungen stehen einfach untereinander.';
        return `Das Zeichen \`${text}\` ist hier nicht erlaubt.`;
    }
}

/**
 * Syntax first: while a document has syntax errors, only those are reported. The parser's recovery would otherwise add
 * follow-up errors (a call without its closing bracket is "not called"). Also drops the parameter names of a call whose
 * target is unknown: the unknown name is the one error there.
 */
export class ItemDocumentValidator extends DefaultDocumentValidator {
    override async validateDocument(document: LangiumDocument, options: ValidationOptions = {}, cancelToken?: CancellationToken): Promise<Diagnostic[]> {
        const diagnostics = await super.validateDocument(document, options, cancelToken);
        const syntax = diagnostics.filter(d => isSyntax(d));
        if (syntax.length > 0) return syntax;
        const followUps = new Set(document.references
            .filter(r => r.error && isReference(r.error.info.container.$container) && r.error.info.container.$container.target.error)
            .map(r => r.$refNode && JSON.stringify(r.$refNode.range)));
        return diagnostics.filter(d => !(code(d) === DocumentValidator.LinkingError && followUps.has(JSON.stringify(d.range))));
    }
}

function code(d: Diagnostic): string | undefined {
    return (d.data as { code?: string } | undefined)?.code;
}

function isSyntax(d: Diagnostic): boolean {
    return code(d) === DocumentValidator.LexingError || code(d) === DocumentValidator.ParsingError;
}
