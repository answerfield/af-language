import { TextDocument } from 'vscode-languageserver-textdocument';
import { beforeAll, describe, expect, test } from 'vitest';
import { setup } from './helpers.js';
import { similarName } from '../src/similar.js';

let env: Awaited<ReturnType<typeof setup>>;

beforeAll(async () => {
    env = await setup();
});

/** Messages of errors and warnings, in order. */
async function messages(source: string): Promise<string[]> {
    const [{ diagnostics }] = await env.validate(source);
    return diagnostics.filter(d => (d.severity ?? 1) <= 2).map(d => String(d.message));
}

describe('Syntaxfehler auf Deutsch, nur sie, ohne Folgefehler', () => {
    test.each([
        ['item s1 { a = Gap("x" }', 'Hier fehlt eine schließende Klammer `)`; gefunden: `}`.'],
        ['item s2 { p { "x" }', 'Hier fehlt eine schließende geschweifte Klammer `}`; gefunden: das Dateiende.'],
        ['item s3 { p "x" } }', '`}` ist hier zu viel: Hier ist nichts mehr offen, das sie schließt.'],
        ['itm s4 { }', '`itm` ist hier unbekannt. Auf oberster Ebene einer Datei stehen `item`, `coding`, `component`, `booklet`, `fn`, `enum`, `metadata` oder `use`.'],
        ['item s5 { p "x" ( }', 'Hier fehlt ein Wert, etwa eine Zahl, ein Text in Anführungszeichen oder ein Name; gefunden: `}`.'],
        ['item s6 { a = Gap(label: ) }', 'Nach dem Parameternamen und `:` fehlt ein Wert, z. B. `label: "Frage"`.'],
        ['item s7 { p "x }', 'Ein Text ist nicht abgeschlossen: Es fehlt das schließende `"`.'],
        ['item s8 { p "x" ; }', '`;` gibt es hier nicht: Anweisungen stehen einfach untereinander.'],
        ['item s9 { p "x" }\ncoding }', 'Hier wird ein Name erwartet; gefunden: `}`.'],
        ['item s10 { a = Gap(label: , width: 3em) }', 'Nach dem Parameternamen und `:` fehlt ein Wert, z. B. `label: "Frage"`.'],
        // a missing type is not a missing value
        ['component S11(x: ) { p "a" }', 'Hier wird ein Name erwartet; gefunden: `)`.']
    ])('%s', async (source, message) => {
        expect(await messages(source)).toEqual([message]);
    });
});

describe('Meintest du', () => {
    test('ähnlicher Name, Parameter und Aufzählungswert; die Parameter eines unbekannten Aufrufs sind keine weiteren Fehler', async () => {
        expect(await messages('item m1 { a = Choise(label: "x", options: ["a"]) }')).toEqual(["Name 'Choise' ist hier nicht bekannt. Meintest du 'Choice'?"]);
        expect((await messages('item m2 { a = Gap(lable: "x") }'))[0]).toBe("Parameter 'lable' ist hier nicht bekannt. Meintest du 'label'?");
        expect(await messages('item m3 { p(tone: hnt) "x" }')).toEqual(["'hnt' gibt es bei Tone nicht. Meintest du 'hint'? Erlaubt: neutral, hint, warning, accent."]);
        expect(await messages('item m4 { p "x" Zzzqq() }')).toEqual(["Name 'Zzzqq' ist hier nicht bekannt."]);
    });

    test('die Schnellkorrektur ersetzt den Namen', async () => {
        const [{ document, diagnostics }] = await env.validate('item m5 { a = Choise(label: "x", options: ["a"]) }');
        const actions = await env.services.Item.lsp.CodeActionProvider!.getCodeActions(document, {
            textDocument: { uri: document.uri.toString() }, range: diagnostics[0].range, context: { diagnostics }
        }) ?? [];
        const action = actions.find(a => a.title === "Durch 'Choice' ersetzen")!;
        const edits = 'edit' in action ? Object.values(action.edit!.changes!)[0] : [];
        expect(TextDocument.applyEdits(document.textDocument, edits)).toBe('item m5 { a = Choice(label: "x", options: ["a"]) }');
    });

    test('Abstand: kurze Namen nur ein Fehler, Groß- und Kleinschreibung zählt nicht, Dreher sind ein Fehler', () => {
        expect(similarName('pp', ['p', 'box'])).toBe('p');
        expect(similarName('bx', ['p', 'box'])).toBe('box');
        expect(similarName('xyz', ['p', 'box'])).toBeUndefined();
        expect(similarName('choice', ['Choice', 'Check'])).toBe('Choice');
        expect(similarName('Cheock', ['Check'])).toBe('Check');
        expect(similarName('Mathc', ['Match', 'Matrix'])).toBe('Match');
    });
});

describe('Kurzbeschreibung', () => {
    test('der erste Satz, Abkürzungen beenden ihn nicht', async () => {
        const { summaryOf } = await import('../src/docs.js');
        expect(summaryOf('Auswahlliste, z. B. für Lücken im Satz. Weiteres.')).toBe('Auswahlliste, z. B. für Lücken im Satz.');
        expect(summaryOf('Lücke, d. h. ein Feld bzw. eine Zeile. Mehr.')).toBe('Lücke, d. h. ein Feld bzw. eine Zeile.');
        expect(summaryOf('Kein Punkt am Ende')).toBe('Kein Punkt am Ende');
        expect(summaryOf('Erster Absatz\nzweite Zeile.\n\nZweiter Absatz.')).toBe('Erster Absatz zweite Zeile.');
        // after a semicolon come the parameters
        expect(summaryOf('Lücke im Text; `initial`: vorgegebener Text. Mehr.')).toBe('Lücke im Text.');
    });
});
