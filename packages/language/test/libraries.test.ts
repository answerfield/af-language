import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Diagnostic } from 'vscode-languageserver-types';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { chooseLibraries, computeEdit, LANGUAGE_VERSION, librariesOf, libraryInfos, paletteOf, replaceLibraries, satisfies, type LibrarySource } from '../src/index.js';
import { findLibraries } from '../src/node.js';
import { errors, format, setup } from './helpers.js';

// Small libraries for the mechanics; the official ones live in their own packages and are tested there.
const library = (name: string, source: string, extra: Partial<LibrarySource> = {}): LibrarySource =>
    ({ name, version: '1.0.0', language: `^${LANGUAGE_VERSION}`, package: `@answerfield/lib-${name}`, source, ...extra });

const shapes = library('shapes', `/** Ein Quadrat. */
component Square(size: Rational) {
  polygon(points: [(0 | 0), (size | 0), (size | size), (0 | size)])
}

/** Das Doppelte. */
fn double(x: Rational?): Rational? = x * 2

/** Eine Ecke. */
enum Corner {
  /** links */
  left,
  /** rechts */
  right
}
`);
const other = library('other', `component Square() {
  p "anders"
}
`);

const messages = (diagnostics: Diagnostic[], severity: 1 | 2) => diagnostics.filter(d => d.severity === severity).map(d => d.message);

describe('use', () => {
    test('macht eine Bibliothek in diesem Dokument sichtbar, nicht im ganzen Arbeitsbereich', async () => {
        const { validate } = await setup([shapes]);
        const [withUse, without] = await validate(
            'use shapes\n\nitem u1 {\n  plane(x: 0 .. 4) { Square(size: 2) }\n}\n',
            'item u2 {\n  plane(x: 0 .. 4) { Square(size: 2) }\n}\n');
        expect(format(withUse.diagnostics)).toBe('');
        expect(messages(without.diagnostics, 1)).toContainEqual(expect.stringMatching(/'Square' steht in der Bibliothek shapes/));
    });

    test('Funktionen und Aufzählungen der Bibliothek', async () => {
        const { validate } = await setup([shapes]);
        const [result] = await validate(`use shapes

component C(corner: Corner = left): response Rational? {
  response double(2)
}
`);
        expect(format(errors(result.diagnostics))).toBe('');
    });

    test('unbekannte Bibliothek nennt die verfügbaren; doppeltes use warnt', async () => {
        const { validate } = await setup([shapes, other]);
        const [unknown, twice] = await validate('use forms\n', 'use shapes\nuse shapes\n');
        expect(messages(unknown.diagnostics, 1)).toEqual(["Bibliothek 'forms' gibt es nicht. Verfügbar: other, shapes, std."]);
        expect(messages(twice.diagnostics, 2)).toEqual(["Bibliothek 'shapes' ist schon eingebunden."]);
    });

    test('eine implizite Bibliothek (std) ist ohne use sichtbar; use warnt', async () => {
        const { validate } = await setup();
        const [plain, explicit] = await validate(
            'item i1 {\n  p { strong("Kürze:") x = Gap("Lücke") }\n}\n',
            'use std\n\nitem i2 {\n  y = Gap("Lücke")\n}\n');
        expect(format(plain.diagnostics)).toBe('');
        expect(messages(explicit.diagnostics, 2)).toEqual(["Bibliothek 'std' ist immer eingebunden; use ist hier überflüssig."]);
    });

    test('eine implizite Bibliothek ist eine Bibliothek: ihre Regeln gelten, die Rechte des Prelude nicht', async () => {
        const base = library('basis', 'builtin fn twice(x: Int): Int\n\nitem drin {\n  p "x"\n}\n', { implicit: true });
        const { services } = await setup([base]);
        const document = services.shared.workspace.LangiumDocuments.getDocument(librariesOf(services.shared).uri('basis'))!;
        expect(messages(document.diagnostics ?? [], 1).sort()).toEqual([
            "'builtin' ist der eingebauten Bibliothek vorbehalten.",
            'Eine Bibliothek enthält nur Komponenten, Funktionen, Aufzählungen und Metadaten-Schemas.'
        ]);
    });

    test('Namen aus std: nicht überdecken, ohne use vervollständigen, nicht ein- oder ausbinden', async () => {
        const { validate, services } = await setup();
        const [own] = await validate('component Gap() {\n  p "x"\n}\n');
        expect(messages(own.diagnostics, 1)).toEqual(["'Gap' ist mehrfach definiert."]);
        const [plain] = await validate('item s1 {\n  p "x"\n}\n');
        const [std] = libraryInfos(services.Item, plain.document.uri);
        expect(std).toMatchObject({ name: 'std', included: true, implicit: true });
        expect(() => computeEdit(services.Item, plain.document, { kind: 'use', library: 'std', include: true })).toThrow(/immer eingebunden/);
        const palette = paletteOf(services.Item, plain.document.uri);
        expect(palette.find(e => e.name === 'Choice')).toMatchObject({ group: 'Aufgabentypen' });
        expect(palette.find(e => e.name === 'Choice')!.library).toBeUndefined();
        const paragraph = services.Item.workspace.AstNodeLocator.getAstNodePath(
            (plain.document.parseResult.value.elements[0] as { body: Array<{ $type: string }> }).body[0] as never);
        const inserted = computeEdit(services.Item, plain.document, { kind: 'create', callable: 'Choice', target: paragraph, position: 'after' });
        expect(TextDocument.applyEdits(plain.document.textDocument, inserted.edits)).toMatch(/^item s1 \{\n  p "x"\n  choice = Choice\(/);
    });

    test('ohne die implizite Bibliothek kennt die Sprache nur das Prelude', async () => {
        const { createItemServices, loadBuiltinDocuments } = await import('../src/index.js');
        const { EmptyFileSystem, URI } = await import('langium');
        const { shared } = createItemServices(EmptyFileSystem);
        const builtins = await loadBuiltinDocuments(shared);
        expect(builtins.map(d => d.uri.toString())).toEqual(['af-builtin:/prelude.af']);
        const document = shared.workspace.LangiumDocumentFactory.fromString('item i3 {\n  x = Gap("Lücke")\n}\n', URI.parse('file:///ohne/std.af'));
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], { validation: true });
        expect(messages(document.diagnostics ?? [], 1).join('\n')).toMatch(/Gap/);
    });

    test('ein use ohne genutzte Deklaration ist ein Hinweis', async () => {
        const { validate } = await setup([shapes, other]);
        const [result] = await validate('use other\nuse shapes\n\ncomponent C(c: Corner = left) {\n  p "{double(1)}"\n}\n');
        expect(result.diagnostics.filter(d => d.severity === 4).map(d => d.message)).toEqual(["Bibliothek 'other' wird hier nicht genutzt."]);
    });

    test('use bleibt außerhalb des Dokumentanfangs ein freier Name', async () => {
        const { validate } = await setup();
        const [result] = await validate('component C(use: Int) {\n  p "{use}"\n}\n');
        expect(format(errors(result.diagnostics))).toBe('');
    });
});

describe('Auflösung', () => {
    test('zwei eingebundene Bibliotheken mit demselben Namen: Fehler bei der Verwendung', async () => {
        const { validate } = await setup([shapes, other]);
        const [result] = await validate('use other\nuse shapes\n\nitem r1 {\n  plane(x: 0 .. 4) { Square() }\n}\n');
        expect(messages(result.diagnostics, 1)).toContain("'Square' gibt es in den Bibliotheken other und shapes; nur eine davon einbinden.");
    });

    test('eigene Deklaration im Dokument geht vor und warnt', async () => {
        const { validate } = await setup([shapes]);
        const [result] = await validate('use shapes\n\ncomponent Square() {\n  p "eigen"\n}\n\nitem r2 { Square() }\n');
        expect(messages(result.diagnostics, 2)).toEqual(["'Square' überdeckt 'Square' aus der Bibliothek shapes."]);
        expect(messages(result.diagnostics, 1)).toEqual([]);
    });

    test('die Bibliothek geht eigenen Dateien vor; im selben Ordner mit Warnung, im fernen Ordner still', async () => {
        const { validate } = await setup([shapes]);
        const [, near, , far] = await validate(
            { path: 'nah/eigen.af', text: 'component Square() {\n  p "eigen"\n}\n' },
            { path: 'nah/aufgabe.af', text: 'use shapes\n\nitem r3 {\n  plane(x: 0 .. 4) { Square(size: 1) }\n}\n' },
            { path: 'fern/eigen.af', text: 'component Square() {\n  p "eigen"\n}\n' },
            { path: 'dort/aufgabe.af', text: 'use shapes\n\nitem r4 {\n  plane(x: 0 .. 4) { Square(size: 1) }\n}\n' });
        expect(messages(near.diagnostics, 1)).toEqual([]);
        expect(messages(near.diagnostics, 2)).toEqual(["'Square' kommt aus der Bibliothek shapes und überdeckt 'Square' aus eigen.af im selben Ordner."]);
        expect(format(far.diagnostics)).toBe('');
    });

    test('eine Bibliothek sieht den Arbeitsbereich nicht', async () => {
        const uses = library('uses', 'component Wrap() {\n  Mine()\n}\n');
        const { validate, services } = await setup([uses]);
        await validate({ path: 'w/mine.af', text: 'component Mine() {\n  p "x"\n}\n' });
        const document = services.shared.workspace.LangiumDocuments.getDocument(services.shared.workspace.LangiumDocuments.all.find(d => d.uri.toString() === 'af-library:/uses.af')!.uri)!;
        expect(messages(document.diagnostics ?? [], 1)).toEqual([expect.stringMatching(/'Mine'/)]);
    });
});

describe('Inhalt einer Bibliothek', () => {
    test('ein Metadaten-Schema aus einer Bibliothek: use, meta und Aufzählung als Vokabular', async () => {
        const org = library('org_meta', `/** Fach. */
enum Subject {
  math,
  german
}

/** Einordnung in der Itembank. */
metadata Itembank(id: Text, subject: Subject, grade: Int)
`);
        const { validate } = await setup([org]);
        const [withUse, without] = await validate(
            'use org_meta\n\nitem m1 {\n  meta Itembank(id: "M-1", subject: math, grade: 3)\n  p "x"\n}\n',
            'item m2 {\n  meta Itembank(id: "M-2", subject: math, grade: 3)\n  p "x"\n}\n');
        expect(format(errors(withUse.diagnostics))).toBe('');
        expect(messages(without.diagnostics, 1)).toContainEqual(expect.stringMatching(/'Itembank' steht in der Bibliothek org_meta/));
    });

    const diagnosticsOfLibrary = async (source: string, extra: LibrarySource[] = []) => {
        const { builtins } = await setup([library('probe', source), ...extra]);
        return builtins.find(d => d.uri.toString() === 'af-library:/probe.af')!.diagnostics ?? [];
    };

    test('nur Komponenten, Funktionen, Aufzählungen und Metadaten-Schemas; keine Namen aus std', async () => {
        expect(messages(await diagnosticsOfLibrary('item x {\n  p "x"\n}\n'), 1)).toEqual(['Eine Bibliothek enthält nur Komponenten, Funktionen, Aufzählungen und Metadaten-Schemas.']);
        expect(messages(await diagnosticsOfLibrary('builtin fn foo(): Int\n'), 1)).toContain("'builtin' ist der eingebauten Bibliothek vorbehalten.");
        expect(messages(await diagnosticsOfLibrary('component Gap() {\n  p "x"\n}\n'), 1)).toContain("'Gap' ist mehrfach definiert.");
    });

    test('Kreis zwischen Bibliotheken', async () => {
        const back = library('back', 'use probe\n');
        expect(messages(await diagnosticsOfLibrary('use back\n', [back]), 1)).toEqual(['Bibliotheken binden sich im Kreis ein: probe → back.']);
    });

    test('Sprachversion passt nicht; Hinweise des Hosts erscheinen bei use', async () => {
        const old = library('old', '', { language: '^0.1.0', version: '0.3.0' });
        const noted = library('noted', '', { notes: ['ersetzt die mitgelieferte Bibliothek.'] });
        const { validate } = await setup([old, noted]);
        const [result] = await validate('use old\nuse noted\n');
        expect(messages(result.diagnostics, 1)).toEqual([`Bibliothek 'old' 0.3.0 ist für die Sprachversion ^0.1.0 geprüft, hier ist ${LANGUAGE_VERSION}.`]);
        expect(messages(result.diagnostics, 2)).toEqual(["Bibliothek 'noted' (@answerfield/lib-noted 1.0.0): ersetzt die mitgelieferte Bibliothek."]);
    });
});

describe('Auswahl der Bibliotheken', () => {
    const candidate = (name: string, origin: LibrarySource['origin'], extra: Partial<LibrarySource> = {}) =>
        library(name, `// ${origin}\n`, { origin, ...extra });

    test('die erste Stufe mit einem Namen gilt: Arbeitsbereich, installiert, mitgeliefert', () => {
        const { libraries, problems } = chooseLibraries([
            candidate('geometry', 'bundled'), candidate('geometry', 'installed', { version: '2.0.0' }), candidate('media', 'bundled')
        ]);
        expect(problems).toEqual([]);
        expect(libraries.map(l => [l.name, l.origin, l.version])).toEqual([['geometry', 'installed', '2.0.0'], ['media', 'bundled', '1.0.0']]);
        expect(libraries[0].notes).toEqual(["ersetzt die mitgelieferte Bibliothek 'geometry' 1.0.0."]);
    });

    test('dasselbe Paket in derselben Version ersetzt nichts', () => {
        const { libraries } = chooseLibraries([candidate('geometry', 'workspace', { source: 'x' }), candidate('geometry', 'bundled', { source: 'x' })]);
        expect(libraries[0].notes).toEqual([]);
    });

    test('zwei Pakete eines Namens in einer Stufe und ungültige Namen sind Probleme', () => {
        const { libraries, problems } = chooseLibraries([
            candidate('geometry', 'installed', { package: 'a' }), candidate('geometry', 'installed', { package: 'b' }),
            candidate('prelude', 'workspace'), candidate('Bad', 'workspace')
        ]);
        expect(libraries).toEqual([]);
        expect(problems).toEqual([
            "Bibliothek 'prelude' (@answerfield/lib-prelude 1.0.0): ungültiger Name; erlaubt sind Kleinbuchstaben, Ziffern und _, nicht prelude.",
            "Bibliothek 'Bad' (@answerfield/lib-Bad 1.0.0): ungültiger Name; erlaubt sind Kleinbuchstaben, Ziffern und _, nicht prelude.",
            "Bibliothek 'geometry' gibt es mehrfach: a 1.0.0, b 1.0.0."
        ]);
    });

    test('implicit gilt für offizielle Pakete und für den Ersatz einer mitgelieferten impliziten Bibliothek', () => {
        const { libraries } = chooseLibraries([
            candidate('std', 'workspace', { package: '@firma/std', implicit: false }), candidate('std', 'bundled', { implicit: true }),
            candidate('firma_basis', 'installed', { package: '@firma/basis', implicit: true }),
            candidate('forms', 'installed', { implicit: true })
        ]);
        const byName = (name: string) => libraries.find(l => l.name === name)!;
        expect(byName('std').implicit).toBe(true);
        expect(byName('forms').implicit).toBe(true);
        expect(byName('firma_basis').implicit).toBeUndefined();
        expect(byName('firma_basis').notes).toEqual([expect.stringMatching(/nur offizielle Bibliotheken sind ohne use eingebunden/)]);
    });

    test('implizite Bibliotheken: Hinweise und Sprachversion meldet der Host, weil kein use sie zeigt', () => {
        const { notes, problems } = chooseLibraries([
            candidate('std', 'workspace', { package: '@firma/std', language: '^9.0.0' }), candidate('std', 'bundled', { implicit: true })
        ]);
        expect(problems).toEqual([expect.stringMatching(/^Bibliothek 'std' \(@firma\/std 1\.0\.0\) ist für die Sprachversion \^9\.0\.0 geprüft/)]);
        expect(notes).toEqual([
            expect.stringMatching(/^Bibliothek 'std' \(@firma\/std 1\.0\.0\): Namen ohne _/),
            expect.stringMatching(/^Bibliothek 'std' \(@firma\/std 1\.0\.0\): ersetzt die mitgelieferte Bibliothek 'std'/)
        ]);
    });

    test('Namen ohne _ aus fremden Paketen bekommen einen Hinweis', () => {
        const { libraries } = chooseLibraries([candidate('vera', 'installed', { package: '@firma/lib-vera' }), candidate('firma_vera', 'installed', { package: '@firma/lib-vera2' })]);
        expect(libraries.find(l => l.name === 'vera')!.notes).toEqual([expect.stringMatching(/Namen ohne _ sind den offiziellen Bibliotheken vorbehalten/)]);
        expect(libraries.find(l => l.name === 'firma_vera')!.notes).toEqual([]);
    });

    test('Versionsbereiche', () => {
        expect(satisfies('0.2.0', '^0.2.0')).toBe(true);
        expect(satisfies('0.2.5', '^0.2.0')).toBe(true);
        expect(satisfies('0.3.0', '^0.2.0')).toBe(false);
        expect(satisfies('1.4.0', '^1.2.0')).toBe(true);
        expect(satisfies('2.0.0', '^1.2.0')).toBe(false);
        expect(satisfies('0.2.1', '~0.2.0')).toBe(true);
        expect(satisfies('0.2.0', '>=0.1.0 <0.3.0')).toBe(true);
        expect(satisfies('0.3.0', '>=0.1.0 <0.3.0')).toBe(false);
        expect(satisfies('0.2.0', '*')).toBe(true);
        expect(satisfies('0.2.0', '0.2.0')).toBe(true);
    });

    test('LANGUAGE_VERSION ist die Version des Pakets', () => {
        expect(LANGUAGE_VERSION).toBe(JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')).version);
    });

    test('findLibraries: Pakete im Arbeitsbereich vor installierten vor mitgelieferten', () => {
        const root = mkdtempSync(join(tmpdir(), 'af-libraries-'));
        const pkg = (dir: string, name: string, library: string, version: string) => {
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, answerfield: { library, language: '^0.2.0' } }));
            writeFileSync(join(dir, `${library}.af`), `// ${name}\n`);
        };
        pkg(join(root, 'packages/lib-geometry'), '@answerfield/lib-geometry', 'geometry', '9.0.0');
        pkg(join(root, 'node_modules/@answerfield/lib-geometry'), '@answerfield/lib-geometry', 'geometry', '1.0.0');
        pkg(join(root, 'node_modules/@firma/lib-tools'), '@firma/lib-tools', 'firma_tools', '1.0.0');
        mkdirSync(join(root, 'node_modules/evil'), { recursive: true });
        writeFileSync(join(root, 'node_modules/evil/package.json'), JSON.stringify({ name: 'evil', version: '1.0.0', answerfield: { library: 'tools/secret' } }));
        mkdirSync(join(root, 'node_modules/plain'), { recursive: true });
        writeFileSync(join(root, 'node_modules/plain/package.json'), JSON.stringify({ name: 'plain', version: '1.0.0' }));
        const { libraries, problems } = findLibraries(root, [library('media', '// bundled\n')]);
        // An invalid name is reported, its file never read
        expect(problems).toEqual([expect.stringMatching(/^Bibliothek 'tools\/secret' \(evil 1\.0\.0\): ungültiger Name/)]);
        expect(libraries.map(l => [l.name, l.origin, l.version]).sort()).toEqual([
            ['firma_tools', 'installed', '1.0.0'], ['geometry', 'workspace', '9.0.0'], ['media', 'bundled', '1.0.0']
        ]);
        expect(libraries.find(l => l.name === 'geometry')!.path).toBe(join(root, 'packages/lib-geometry/geometry.af'));
    });
});

describe('Neu laden', () => {
    test('Bibliotheken kommen, ändern sich und gehen; die Dokumente folgen, ohne neu gelesen zu werden', async () => {
        const { services, validate } = await setup([]);
        const [result] = await validate('use shapes\n\nitem r1 {\n  plane(x: 0 .. 4) { Square(size: 2) }\n}\n');
        const document = result.document;
        const text = document.textDocument.getText();
        const errorsNow = () => messages(document.diagnostics ?? [], 1);
        expect(errorsNow()).toContainEqual(expect.stringMatching(/Bibliothek 'shapes'/));

        // installed: the use and the building block resolve
        await replaceLibraries(services.shared, [shapes]);
        expect(errorsNow()).toEqual([]);
        expect(paletteOf(services.Item).map(e => e.name)).toContain('Square');

        // a new version renames the building block
        await replaceLibraries(services.shared, [{ ...shapes, version: '2.0.0', source: shapes.source.replace('Square', 'Quadrat') }]);
        expect(errorsNow()).toContainEqual(expect.stringMatching(/Square/));
        expect(paletteOf(services.Item).map(e => e.name)).toContain('Quadrat');

        // removed again; the document itself (no file behind it) keeps its text
        await replaceLibraries(services.shared, []);
        expect(errorsNow()).toContainEqual(expect.stringMatching(/Bibliothek 'shapes'/));
        expect(services.shared.workspace.LangiumDocuments.hasDocument(librariesOf(services.shared).uri('shapes'))).toBe(false);
        expect(document.textDocument.getText()).toBe(text);
    });

    test('ein Syntaxfehler in einer Bibliothek steht in der Übersicht', async () => {
        const { services } = await setup([]);
        await replaceLibraries(services.shared, [library('broken', 'component Ok() {\n  p "ja"\n}\n\ncomponent Kaputt( {\n}\n')]);
        const info = libraryInfos(services.Item).find(l => l.name === 'broken')!;
        expect(info.problems).toEqual([expect.stringMatching(/^Zeile 5: /)]);
        expect(libraryInfos(services.Item).find(l => l.name !== 'broken')?.problems).toBeUndefined();
    });

    test('findLibraries: mehrere Ordner; Build-Ausgabe wird nicht durchsucht', () => {
        const make = (root: string, dir: string, name: string) => {
            mkdirSync(join(root, dir), { recursive: true });
            writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name: `@firma/${name}`, version: '1.0.0', answerfield: { library: name } }));
            writeFileSync(join(root, dir, `${name}.af`), 'component A() {\n  p "a"\n}\n');
        };
        const a = mkdtempSync(join(tmpdir(), 'af-libs-a-')), b = mkdtempSync(join(tmpdir(), 'af-libs-b-'));
        make(a, 'libs/firma_a', 'firma_a');
        make(b, 'firma_b', 'firma_b');
        make(b, 'dist/firma_c', 'firma_c');
        expect(findLibraries([a, b]).libraries.map(l => l.name).sort()).toEqual(['firma_a', 'firma_b']);
    });
});

describe('Editor', () => {
    test('Palette: Einträge aus Bibliotheken in einer Gruppe mit ihrem Namen', async () => {
        const { validate, services } = await setup([shapes]);
        const [result] = await validate('item e1 {\n  p "x"\n}\n');
        const entry = paletteOf(services.Item, result.document.uri).find(e => e.name === 'Square');
        expect(entry).toMatchObject({ group: 'shapes', library: 'shapes', own: false, included: false });
        const [using] = await validate('use shapes\n\nitem e1b {\n  p "x"\n}\n');
        expect(paletteOf(services.Item, using.document.uri).find(e => e.name === 'Square')).toMatchObject({ included: true });
    });

    test('Palette: Tags einer Bibliothek; @group ändert ihre Gruppe nicht, @intern blendet aus', async () => {
        const tagged = library('tagged', `/**
 * Ein Stern mit Spitzen. Weitere Sätze.
 *
 * @group Ebene
 * @icon polygon
 * @template
 * Star(points: 5)
 * @example
 * plane(x: 0 .. 4, y: 0 .. 4) {
 *   Star(points: 6)
 * }
 */
component Star(points: Int) {
  polygon(points: [(0 | 0), (1 | 1), (2 | 0)])
}

/** Hilfsbaustein. @intern */
component StarPart() {
  p "x"
}
`);
        const { validate, services } = await setup([tagged]);
        const [result] = await validate('item e1c {\n  p "x"\n}\n');
        const entries = paletteOf(services.Item, result.document.uri);
        expect(entries.find(e => e.name === 'StarPart')).toBeUndefined();
        expect(entries.find(e => e.name === 'Star')).toEqual({
            name: 'Star', group: 'tagged', response: false, own: false, container: false, library: 'tagged', included: false,
            doc: 'Ein Stern mit Spitzen.', details: 'Ein Stern mit Spitzen. Weitere Sätze.', icon: 'polygon'
        });
    });

    test('Einfügen aus der Palette ergänzt use, nach einem Kopfkommentar', async () => {
        const { validate, services } = await setup([shapes]);
        const source = '// Kopf\n\nitem e2 {\n  plane(x: 0 .. 4) {\n    dot(at: (1 | 1))\n  }\n}\n';
        const [result] = await validate(source);
        const plane = services.Item.workspace.AstNodeLocator.getAstNodePath(
            (result.document.parseResult.value.elements[0] as { body: Array<{ $type: string }> }).body[0] as never);
        const edit = computeEdit(services.Item, result.document, { kind: 'create', callable: 'Square', target: plane, position: 'inside' });
        const text = TextDocument.applyEdits(TextDocument.create('x', 'af', 0, source), edit.edits);
        expect(text).toBe('// Kopf\n\nuse shapes\n\nitem e2 {\n  plane(x: 0 .. 4) {\n    dot(at: (1 | 1))\n    Square(size: 1)\n  }\n}\n');
        expect(text.slice(edit.select!, edit.select! + 6)).toBe('Square');
    });

    test('Schnellkorrektur: unbekannter Name aus einer Bibliothek', async () => {
        const { validate, services } = await setup([shapes]);
        const [result] = await validate('item e3 {\n  plane(x: 0 .. 4) { Square(size: 1) }\n}\n');
        const linking = result.diagnostics.filter(d => (d.data as { code?: string } | undefined)?.code === 'linking-error');
        const actions = await services.Item.lsp.CodeActionProvider!.getCodeActions(result.document, {
            textDocument: { uri: result.document.uri.toString() }, range: linking[0].range, context: { diagnostics: linking }
        }) ?? [];
        expect(actions.map(a => a.title)).toEqual(['use shapes einfügen']);
        // the message already says where the name comes from
        expect(linking[0].message).toBe("'Square' steht in der Bibliothek shapes: mit `use shapes` am Anfang der Datei einbinden.");
    });

    test('use: Hover zeigt Version, Herkunft und Inhalt ohne @intern; Gehe zu Definition öffnet die Bibliothek', async () => {
        const { validate, services } = await setup([shapes]);
        const [result] = await validate('use shapes\n\nitem e4 {\n  p "x"\n}\n');
        const position = { line: 0, character: 6 };
        const hover = await services.Item.lsp.HoverProvider!.getHoverContent(result.document, { textDocument: { uri: result.document.uri.toString() }, position });
        const text = hover && typeof hover.contents === 'object' && 'value' in hover.contents ? hover.contents.value : '';
        expect(text).toContain('**Bibliothek `shapes`** 1.0.0');
        expect(text).toContain('Bausteine:\n\n- `Square`: Ein Quadrat.');
        expect(text).toContain('Funktionen:\n\n- `double`: Das Doppelte.');
        const links = await services.Item.lsp.DefinitionProvider!.getDefinition(result.document, { textDocument: { uri: result.document.uri.toString() }, position });
        // the same URI as every other jump into a library
        expect(links?.map(l => l.targetUri)).toEqual([librariesOf(services.shared).uri('shapes').toString()]);
    });

    test('use: Vervollständigung nennt die Bibliotheken, die das Dokument noch nicht einbindet', async () => {
        const { validate, services } = await setup([shapes]);
        const [result] = await validate('use sh');
        const list = await services.Item.lsp.CompletionProvider!.getCompletion(result.document, {
            textDocument: { uri: result.document.uri.toString() }, position: { line: 0, character: 6 }
        });
        expect(list?.items.map(i => [i.label, i.detail])).toEqual([['shapes', '1.0.0, mitgeliefert']]);
        const [used] = await validate('use shapes\nuse ');
        const none = await services.Item.lsp.CompletionProvider!.getCompletion(used.document, {
            textDocument: { uri: used.document.uri.toString() }, position: { line: 1, character: 4 }
        });
        expect(none?.items).toEqual([]);
    });

    test('Übersicht: eingebunden und genutzt je Bibliothek; use einfügen und entfernen', async () => {
        const { validate, services } = await setup([shapes]);
        const apply = (document: Parameters<typeof computeEdit>[1], include: boolean) =>
            TextDocument.applyEdits(document.textDocument, computeEdit(services.Item, document, { kind: 'use', library: 'shapes', include }).edits);
        const [plain] = await validate('// Kopf\n\nitem o1 {\n  p "x"\n}\n');
        expect(libraryInfos(services.Item, plain.document.uri)).toMatchObject([
            { name: 'shapes', origin: 'mitgeliefert', included: false, used: false },
            { name: 'std', included: true, used: false }
        ]);
        expect(apply(plain.document, true)).toBe('// Kopf\n\nuse shapes\n\nitem o1 {\n  p "x"\n}\n');
        expect(() => apply(plain.document, false)).toThrow(/nicht eingebunden/);

        const [using] = await validate('use shapes\n\nitem o2 {\n  plane(x: 0 .. 4) { Square(size: 1) }\n}\n');
        const [info, std] = libraryInfos(services.Item, using.document.uri);
        expect(std).toMatchObject({ name: 'std', included: true });
        expect(info).toMatchObject({ included: true, used: true });
        expect(info.entries.map(e => e.name)).toEqual(['Square', 'double', 'Corner']);
        // the last use goes with its blank line
        expect(apply(using.document, false)).toBe('item o2 {\n  plane(x: 0 .. 4) { Square(size: 1) }\n}\n');
        expect(() => apply(using.document, true)).toThrow(/schon eingebunden/);
    });

    test('Vervollständigung bietet Bausteine nicht eingebundener Bibliotheken mit use an', async () => {
        const { validate, services } = await setup([shapes]);
        const source = 'item e4 {\n  plane(x: 0 .. 4) {\n    Squ\n  }\n}\n';
        const [result] = await validate(source);
        const completion = await services.Item.lsp.CompletionProvider!.getCompletion(result.document, {
            textDocument: { uri: result.document.uri.toString() }, position: { line: 2, character: 7 }
        });
        const square = completion?.items.find(i => i.label === 'Square');
        expect(square?.additionalTextEdits?.map(e => e.newText)).toEqual(['use shapes\n\n']);
    });
});
