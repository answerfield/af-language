import { AstUtils } from 'langium';
import type { ConditionValue } from '@answerfield/editing';
import {
    isBinaryExpression, isCoding, isListLiteral, isNumberLiteral, isReference, isSetLiteral, isStringLiteral, isUnaryExpression,
    type Binding, type Coding, type CodingRule, type Document, type Expression, type Item, type Reference
} from '../generated/ast.js';
import { matchArguments, printType } from '../type-system.js';
import type { ItemServices } from '../item-module.js';
import { callOf } from './edits.js';
import { optionsParameter } from '../options.js';

/** Codings of an item anywhere in the workspace, those of the item's own document first. */
export function codingsOf(services: ItemServices, item: Item): Coding[] {
    const own = AstUtils.getDocument(item);
    return services.shared.workspace.LangiumDocuments.all
        .flatMap(d => (d.parseResult.value as Document).elements.filter(isCoding))
        .filter(c => c.item.ref === item)
        .toArray()
        .sort((a, b) => Number(AstUtils.getDocument(b) === own) - Number(AstUtils.getDocument(a) === own));
}

/** The coding rule for a response, if any. */
export function ruleOf(services: ItemServices, item: Item, name: string): CodingRule | undefined {
    for (const coding of codingsOf(services, item)) {
        const rule = coding.rules.find(r => r.name === name);
        if (rule) return rule;
    }
    return undefined;
}

/** Typical coding rules for a response, by its component and type (e.g. one per option of a Choice). */
export function codingSuggestions(services: ItemServices, binding: Binding): Array<{ value: string; label?: string }> {
    const type = printType(services.types.TypeSystem.typeOfDeclaration(binding)).replace(/\?$/, '');
    const call = callOf(binding);
    const options = optionsParameter(services, call);
    return suggestionsFor(binding.name, type, options !== undefined, optionTexts(call, options));
}

/**
 * Typical coding rules for a response `name` of `type` (without `?`); `numbered`: an Int names one entry of a list
 * (`@options`), whose `texts` label the rules.
 */
export function suggestionsFor(name: string, type: string, numbered = false, texts: readonly string[] = []): Array<{ value: string; label?: string }> {
    const manual = { value: `correct(manual("Kriterium"))`, label: 'Kodierende beurteilen' };
    if (type === 'Set<Int>' || type === 'Int' && numbered) {
        // one suggestion per option, labelled with its text
        const set = type === 'Set<Int>';
        return [
            ...texts.map((t, i) => ({ value: `correct(${name} == ${set ? `{${i + 1}}` : i + 1})`, label: `richtig: ${t}` })),
            ...(texts.length === 0 ? [{ value: `correct(${name} == ${set ? '{1}' : '1'})` }] : []),
            manual
        ];
    }
    switch (type) {
        case 'Text': return [
            { value: `correct(normalize(${name}) in {"Antwort"})`, label: 'eine von mehreren Schreibweisen' },
            { value: `correct(number(${name}) == 0)`, label: 'Zahl, auch als Bruch oder Dezimalzahl' },
            manual
        ];
        case 'Int': case 'Rational': return [
            { value: `correct(${name} == 0)` }, { value: `correct(${name} in 0 .. 1)`, label: 'Bereich' }, manual
        ];
        case 'Bool': return [{ value: `correct(${name} == true)` }, manual];
        case 'Point': return [{ value: `correct(distance(${name}, (0 | 0)) <= 0.5)`, label: 'Punkt mit Toleranz' }, manual];
        case 'Set<List<Point?>>': return [
            { value: `correct(shape(${name}) == shape({[(0 | 0), (1 | 0)]}))`, label: 'gezeichnete Figur, Lage egal' }, manual
        ];
        default: return [manual];
    }
}

/** Texts of the entries passed for `parameter` (source text for entries that are not plain text). */
function optionTexts(call: Reference | undefined, parameter: string | undefined): string[] {
    const list = call && parameter ? matchArguments(call)?.matches.find(m => m.parameter.name === parameter)?.argument.value : undefined;
    return list && isListLiteral(list) ? list.elements.map(e => isStringLiteral(e) ? e.value : e.$cstNode?.text ?? '') : [];
}

/**
 * A coding condition about `binding` in a form the editor can offer as choices: which options (`@options`, e.g. Choice),
 * which spellings (Text), which number. Undefined if the response has no such form or the condition is something else;
 * an absent condition gives the empty form.
 */
export function conditionOf(services: ItemServices, binding: Binding, expr: Expression | undefined): ConditionValue | undefined {
    const response = binding.name;
    const type = printType(services.types.TypeSystem.typeOfDeclaration(binding)).replace(/\?$/, '');
    const call = callOf(binding);
    const isResponse = (e: Expression | undefined) => !!e && isReference(e) && !e.isCall && e.target.$refText === response;
    const equals = expr && isBinaryExpression(expr) && expr.operator === '==' ? expr : undefined;
    const options = optionsParameter(services, call);
    if (type === 'Set<Int>' || (type === 'Int' && options !== undefined)) {
        const set = type === 'Set<Int>';
        const max = call ? matchArguments(call)?.matches.find(m => m.parameter.name === 'max')?.argument.value : undefined;
        const base = { kind: 'options' as const, response, options: optionTexts(call, options), set, multiple: set && !!max && !(isNumberLiteral(max) && max.value === 1) };
        if (!expr) return { ...base, selected: [] };
        if (!equals || !isResponse(equals.left)) return undefined;
        const values = set ? (isSetLiteral(equals.right) ? equals.right.elements : undefined) : [equals.right];
        if (values?.every(isNumberLiteral)) return { ...base, selected: values.map(v => v.value) };
        // options named by their text, as long as each names one
        const indexes = values?.map(v => isStringLiteral(v) ? base.options.indexOf(v.value) + 1 : 0);
        if (!indexes || indexes.length === 0 || indexes.some(i => i === 0)) return undefined;
        return { ...base, selected: indexes, byText: true };
    }
    if (type === 'Text') {
        if (!expr) return { kind: 'spellings', response, values: [] };
        if (!isBinaryExpression(expr) || (expr.operator !== '==' && expr.operator !== 'in')) return undefined;
        const left = expr.left;
        const normalized = isReference(left) && left.isCall && left.target.$refText === 'normalize' && left.arguments.length === 1
            && 'value' in left.arguments[0] && isResponse(left.arguments[0].value);
        if (!normalized) return undefined;
        const values = expr.operator === '==' ? [expr.right] : isSetLiteral(expr.right) ? expr.right.elements : undefined;
        if (!values?.every(isStringLiteral)) return undefined;
        return { kind: 'spellings', response, values: values.map(v => v.value) };
    }
    if (type === 'Int' || type === 'Rational') {
        if (!expr) return { kind: 'number', response, value: '' };
        if (!equals || !isResponse(equals.left) || !isNumber(equals.right)) return undefined;
        return { kind: 'number', response, value: equals.right.$cstNode?.text.replace(/\s+/g, '') ?? '' };
    }
    return undefined;
}

/** A number or fraction of number literals, e.g. `3`, `-0.5`, `3/4`. */
function isNumber(expr: Expression): boolean {
    if (isNumberLiteral(expr)) return true;
    if (isUnaryExpression(expr) && expr.operator === '-') return isNumber(expr.operand);
    return isBinaryExpression(expr) && expr.operator === '/' && isNumberLiteral(expr.left) && isNumberLiteral(expr.right);
}
