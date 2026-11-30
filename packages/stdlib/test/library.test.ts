import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { checkLibrary, workspace } from '@answerfield/compiler/testing';
import { LIBRARY } from '../out/index.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('Bibliothek std', () => {
    test('das Modul enthält std.af mit Name, Versionen und implicit aus package.json', () => {
        expect(LIBRARY.source).toBe(readFileSync(new URL('../std.af', import.meta.url), 'utf8'));
        expect(LIBRARY).toMatchObject({
            name: pkg.answerfield.library, version: pkg.version, language: pkg.answerfield.language, package: pkg.name, implicit: true
        });
    });

    test('ist fehlerfrei und formatiert', async () => {
        expect(await checkLibrary(LIBRARY)).toEqual([]);
    });

    test('ist ohne use eingebunden; die genutzten Komponenten kommen ins Bundle', async () => {
        const { compile } = await workspace({
            kuerzen: `item kuerzen "Kürzen" {
  p { "Kürze " strong("6/8") ": " ergebnis = Gap("Ergebnis", width: 4em) }
}
`
        }, undefined, { libraries: [LIBRARY] });
        const result = compile('kuerzen');
        expect(result.errors).toEqual([]);
        expect(Object.keys(result.bundle.components)).toEqual(['Gap']);
    });

    test('ohne std gibt es die Komponenten nicht', async () => {
        const { compile } = await workspace({ leer: `item leer "Leer" {\n  x = Gap("Lücke")\n}\n` });
        expect(compile('leer').errors.join('\n')).toContain('Gap');
    });
});
