import { describe, expect, test } from 'vitest';
import type { Diagnostic } from 'vscode-languageserver-types';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { computeEdit, describeNode, LANGUAGE_VERSION, type LibrarySource } from '../src/index.js';
import { format, setup } from './helpers.js';

// A metadata schema as an organization would publish it, in a library
const schema: LibrarySource = {
    name: 'firma_vera', version: '1.0.0', language: `^${LANGUAGE_VERSION}`, package: '@firma/lib-vera', source: `/** Leitidee. */
enum Guideline {
  /** Zahlen und Operationen */
  numbers,
  /** Größen und Messen */
  measure
}

/** Metadaten für VERA-Aufgaben. */
metadata Vera(id: Text, grade: Int, guideline: Guideline, level: Int? = none, keywords: List<Text> = [])

/** Zuordnung zu einer Studie. */
metadata Study(study: Text, guideline: Guideline)
`
};

const messages = (diagnostics: Diagnostic[], severity: 1 | 2 | 4) => diagnostics.filter(d => d.severity === severity).map(d => d.message);

describe('meta', () => {
    test('füllt ein Schema aus einer Bibliothek aus, in Aufgaben und Testheften', async () => {
        const { validate } = await setup([schema]);
        const [result] = await validate(`use firma_vera

item pencils "Stifte zählen" {
  meta Vera(id: "M-2026-014", grade: 3, guideline: numbers, keywords: ["Zählen"])
  p "Text"
}

booklet heft "Heft" {
  meta Vera(id: "H-2026-001", grade: 3, guideline: numbers)
  part("Teil") {
    pencils
  }
}
`);
        expect(format(result.diagnostics)).toBe('');
    });

    test('Argumente werden wie bei jedem Aufruf geprüft', async () => {
        const { validate } = await setup([schema]);
        const [result] = await validate('use firma_vera\n\nitem m1 {\n  meta Vera(id: "a", grade: "drei", guideline: shapes)\n}\n');
        expect(messages(result.diagnostics, 1)).toEqual([
            "'shapes' gibt es bei Guideline nicht. Erlaubt: numbers, measure.",
            "Argument 'grade' braucht eine ganze Zahl (Int), hier steht ein Text (Text)."
        ]);
    });

    test('nur feste Werte, nur direkt in Aufgabe oder Testheft, jedes Schema einmal', async () => {
        const { validate } = await setup([schema]);
        const [result] = await validate(`use firma_vera

item m2(n: Int = 1) {
  meta Vera(id: "b", grade: n, guideline: numbers)
  meta Vera(id: "c", grade: 3, guideline: numbers)
  versions(when: n in 1 .. 3)
  show(when: true) {
    meta Vera(id: "d", grade: 3, guideline: numbers)
  }
}
`);
        expect(messages(result.diagnostics, 1)).toEqual([
            'Metadaten sind feste Werte: Text, Zahlen, Wahrheitswerte, Werte einer Aufzählung und Listen davon.',
            "Metadaten 'Vera' stehen hier schon.",
            'meta steht direkt in einer Aufgabe oder einem Testheft.'
        ]);
    });

    test('id ist je Schema im Arbeitsbereich eindeutig', async () => {
        const { validate } = await setup([schema]);
        const [a, b] = await validate(
            { path: 'eins/a.af', text: 'use firma_vera\n\nitem ia {\n  meta Vera(id: "X-1", grade: 3, guideline: numbers)\n}\n' },
            { path: 'zwei/b.af', text: 'use firma_vera\n\nitem ib {\n  meta Vera(id: "X-1", grade: 4, guideline: measure)\n}\n' });
        expect(messages(a.diagnostics, 1)).toEqual(["id 'X-1' gibt es für Vera schon (ib)."]);
        expect(messages(b.diagnostics, 1)).toEqual(["id 'X-1' gibt es für Vera schon (ia)."]);
    });

    test('ein Schema ist in Ausdrücken unsichtbar, nach meta nur Schemata', async () => {
        const { validate } = await setup([schema]);
        const [result] = await validate(`use firma_vera

component Box() {
  p "x"
}

item m3 {
  meta Box()
  Vera(id: "e", grade: 3, guideline: numbers)
}
`);
        expect(messages(result.diagnostics, 1)).toEqual(expect.arrayContaining([
            expect.stringMatching(/Name 'Box' ist hier nicht bekannt/),
            expect.stringMatching(/Name 'Vera' ist hier nicht bekannt/)
        ]));
    });

    test('meta und metadata bleiben sonst freie Namen', async () => {
        const { validate } = await setup();
        const [result] = await validate('component C(meta: Text, metadata: Int) {\n  p "{meta} {metadata}"\n}\n');
        expect(format(result.diagnostics.filter(d => d.severity === 1))).toBe('');
    });
});

describe('metadata', () => {
    test('nur Typen fester Werte, keine Zustände, Standardwerte fest; Schreibweise als Hinweis', async () => {
        const { validate } = await setup();
        const [result] = await validate(`metadata study(title: Content, at: Point?, state done: Bool = false, year: Int = 2026 + 1, tags: Set<Text> = {})
`);
        expect(messages(result.diagnostics, 1)).toEqual([
            "Typ von 'title': Metadaten sind Text, Int, Rational, Bool, Aufzählungen oder List, Set und ? davon.",
            "Typ von 'at': Metadaten sind Text, Int, Rational, Bool, Aufzählungen oder List, Set und ? davon.",
            'Metadaten haben weder Zustandsparameter noch Parameter mit „...“.',
            'Standardwerte von Metadaten sind feste Werte.'
        ]);
        expect(messages(result.diagnostics, 4)).toEqual(["Metadatenschemata schreibt man in PascalCase, z. B. 'Study'."]);
    });

    test('in einer Bibliothek erlaubt, ein Name nicht zugleich als Komponente', async () => {
        const { validate } = await setup();
        const [result] = await validate('metadata Box(id: Text)\n\ncomponent Box() {\n  p "x"\n}\n');
        expect(messages(result.diagnostics, 1)).toEqual(["'Box' ist mehrfach definiert.", "'Box' ist mehrfach definiert."]);
    });
});

describe('Formular', () => {
    const source = `use firma_vera

item f1 "Kuchen" {
  meta Vera(id: "F-1", grade: 3, guideline: numbers)
  p "Text"
}
`;

    async function load(text: string) {
        const { validate, services } = await setup([schema]);
        const [result] = await validate(text);
        const item = result.document.parseResult.value.elements[0];
        const id = services.Item.workspace.AstNodeLocator.getAstNodePath(item);
        const apply = (intent: Parameters<typeof computeEdit>[2]) =>
            TextDocument.applyEdits(TextDocument.create('x', 'af', 0, text), computeEdit(services.Item, result.document, intent).edits);
        return { services, document: result.document, id, apply };
    }

    test('die Aufgabe beschreibt ihre Metadaten und die Schemata, die noch fehlen', async () => {
        const { services, document, id } = await load(source);
        const description = describeNode(services.Item, document, id)!;
        expect(description.metaSchemas).toEqual(['Study']);
        expect(description.meta).toHaveLength(1);
        expect(description.meta![0]).toMatchObject({ kind: 'meta', label: 'Vera' });
        expect(description.meta![0].params.map(p => [p.name, p.required, p.value])).toEqual([
            ['id', true, { kind: 'text', value: 'F-1' }],
            ['grade', true, { kind: 'number', text: '3' }],
            ['guideline', true, { kind: 'enum', value: 'numbers' }],
            ['level', false, undefined],
            ['keywords', false, undefined]
        ]);
        expect(description.meta![0].params.find(p => p.name === 'guideline')?.enumValues).toEqual(['numbers', 'measure']);
    });

    test('ändern, hinzufügen (mit use, am Anfang) und entfernen', async () => {
        const { services, document, id, apply } = await load(source);
        const meta = describeNode(services.Item, document, id)!.meta![0].id;
        expect(apply({ kind: 'setArgument', node: meta, param: 'grade', value: '4' })).toContain('meta Vera(id: "F-1", grade: 4, guideline: numbers)');
        expect(apply({ kind: 'create', callable: 'Study', target: id, position: 'inside' }))
            .toContain('  meta Vera(id: "F-1", grade: 3, guideline: numbers)\n  meta Study(study: "Text", guideline: numbers)\n  p "Text"');
        expect(apply({ kind: 'delete', node: meta })).not.toContain('meta Vera');

        const plain = await load('item f2 {\n  p "Text"\n}\n');
        expect(plain.apply({ kind: 'create', callable: 'Vera', target: plain.id, position: 'inside' }))
            .toBe('use firma_vera\n\nitem f2 {\n  meta Vera(id: "Text", grade: 1, guideline: numbers)\n  p "Text"\n}\n');
    });
});
