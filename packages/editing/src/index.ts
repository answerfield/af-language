/**
 * Contract between the visual editor and the language services.
 * Nodes are addressed by their ID (AST path); the editor never depends on the language.
 */

/** Edit requested by the visual editor; the language service turns it into a source change. */
export type EditIntent =
    /** Set an argument; `value` is expression source, e.g. `12`, `"Text"`, `radio`. */
    | { kind: 'setArgument'; node: string; param: string; value: string }
    | { kind: 'removeArgument'; node: string; param: string }
    | { kind: 'delete'; node: string }
    /** Insert a statement (source text) at position `index` in the body of `parent`. */
    | { kind: 'insert'; parent: string; index: number; text: string }
    | { kind: 'move'; node: string; parent: string; index: number }
    /** Insert a new palette entry before, after or inside `target`; the language picks template and response name. */
    | { kind: 'create'; callable: string; target: string; position: DropPosition }
    /** Move a statement before, after or inside `target`. */
    | { kind: 'moveTo'; node: string; target: string; position: DropPosition }
    /** Insert a copy right after; responses in the copy get new names. */
    | { kind: 'duplicate'; node: string }
    /** Set a `point(x, y)` argument (for lists, element `index`, 0-based); `x`, `y` are source text. */
    | { kind: 'setPoint'; node: string; param: string; index?: number; x: string; y: string }
    /** Set list element `index` (0-based); `value` is source text. */
    | { kind: 'setListItem'; node: string; param: string; index: number; value: string }
    /** Table: append a cell to every row. */
    | { kind: 'addColumn'; node: string }
    /** Append a new item (with coding) or component to the document, named after the file. */
    | { kind: 'scaffold'; what: 'item' | 'component' }
    /** Turn a statement of an item into a new component; what it uses from the item becomes parameters. */
    | { kind: 'extract'; node: string }
    /** Include a library in the document (`use`) or remove its `use` line. */
    | { kind: 'use'; library: string; include: boolean }
    /**
     * Turn the coding rule of response `node` into another form, keeping its condition: `correct(…)` ↔ `codes(…)`,
     * or create one (`correct`/`codes`) where there is none.
     */
    | { kind: 'codingForm'; node: string; form: 'correct' | 'codes' }
    /** A code in `codes(…)` (node: the call): add one after code `index` (else at the end), remove, duplicate or move it up. */
    | { kind: 'codeCase'; node: string; action: 'add' | 'remove' | 'duplicate' | 'up'; index: number };

/** Position relative to a node when inserting or moving. */
export type DropPosition = 'before' | 'after' | 'inside';

/** Palette entry: an element or component that can be inserted into an item. */
export interface PaletteEntry {
    name: string;
    group: string;
    /** Short description: the first sentence of the doc comment. */
    doc?: string;
    /** Whole description without tags, Markdown (tooltip and search). */
    details?: string;
    /** Symbol from the designer's set (`@icon`); without it a general one by kind. */
    icon?: string;
    /** Component with a response: inserted as `name = …`. */
    response: boolean;
    /** Accepts content. */
    container: boolean;
    /** From the author's own workspace (not prelude/std or a library). */
    own: boolean;
    /** Library the entry comes from; inserting it adds `use <library>` if the document lacks it. */
    library?: string;
    /** With `library`: the edited document includes it already. */
    included?: boolean;
}

/** A library as the overview shows it, seen from the edited document. */
export interface LibraryInfo {
    name: string;
    version: string;
    package?: string;
    /** Where the host found it, in words: „im Arbeitsbereich“, „installiert“, „mitgeliefert“. */
    origin: string;
    /** The document includes it, with `use` or because it is `implicit`. */
    included: boolean;
    /** Every document includes it without `use` (std); it cannot be included or removed. */
    implicit?: boolean;
    /** The document uses something from it (then its `use` cannot simply go). */
    used: boolean;
    /** Its declarations in the order of its file, without those marked `@intern`. */
    entries: Array<{ name: string; kind: 'component' | 'function' | 'enum' | 'metadata'; response?: boolean; doc?: string; icon?: string }>;
    /** Notes of the host, e.g. that it replaces a bundled library of the same name. */
    notes: string[];
    /** Errors in its text (what follows one is missing from it), e.g. „Zeile 12: …“. */
    problems?: string[];
}

/** Draggable point of a node (`point(x, y)` as an argument or in a list of points). */
export interface PointHandle {
    param: string;
    index?: number;
    x: number;
    y: number;
    label?: string;
}

/** Current value of a parameter, in the form an editor form can show it. */
export type ValueDescription =
    | { kind: 'text'; value: string }
    | { kind: 'number'; text: string }
    | { kind: 'bool'; value: boolean }
    | { kind: 'enum'; value: string }
    | { kind: 'size'; text: string }
    | { kind: 'list'; items: Array<{ kind: 'text' | 'number' | 'expression'; value: string }> }
    | { kind: 'interval'; from: string; to: string }
    /** Expression that can only be edited as text. */
    | { kind: 'expression'; text: string };

/** Parameter of a node as shown in the property form. */
export interface ParamDescription {
    name: string;
    /** Display name, e.g. for pseudo-parameters. */
    label: string;
    type: string;
    required: boolean;
    /** Default value as source text. */
    default?: string;
    enumValues?: string[];
    doc?: string;
    /** Absent if the argument is not given. */
    value?: ValueDescription;
    /** Positional argument (name not written in the source). */
    positional?: boolean;
    /** Typical values offered while editing (e.g. coding rules); `label` explains one. */
    suggestions?: Array<{ value: string; label?: string }>;
    /** Source text of a new list entry (default: a text). */
    newItem?: string;
    /** Condition of a coding (`when`) in a form the editor can offer as choices; absent: edit it as an expression. */
    condition?: ConditionValue;
}

/** What a coding condition checks, recognized from its source; the editor writes it back in the same form. */
export type ConditionValue =
    /** `choice == {1, 3}` or `choice == {"Rot"}` (Choice, `multiple`), `select == 2` (Select); options numbered from 1. */
    | {
        kind: 'options'; response: string; options: string[]; multiple: boolean; selected: number[];
        /** The response is a set: `{…}`. */
        set: boolean;
        /** The condition names options by text (`{"6 · 4"}`), written back the same way. */
        byText?: boolean;
    }
    /** `normalize(gap) in {"Berlin", "berlin"}`: accepted spellings. */
    | { kind: 'spellings'; response: string; values: string[] }
    /** `number_gap == 3/4`. */
    | { kind: 'number'; response: string; value: string };

/** The coding rule of a response, for the coding section of its form. */
export interface CodingDescription {
    /** `none` without a rule; `other` for any rule but `correct(…)`/`codes(…)` (e.g. a derived score). */
    form: 'none' | 'correct' | 'codes' | 'other';
    /** Source of the rule's value. */
    text?: string;
    /** `correct(…)` or `codes(…)`, its parameters edited like a node (with `condition` at `when`). */
    rule?: NodeDescription;
    /** `codes(…)`: one description per `code(…)`. */
    cases?: NodeDescription[];
    /** Typical rules to start from. */
    suggestions: Array<{ value: string; label?: string }>;
    /** The rule stands in another file (its name); shown, edited there. */
    elsewhere?: string;
}

/** Node as shown in the visual editor (tree and property form). */
export interface NodeDescription {
    id: string;
    /** E.g. "Choice", "p", "show when", "Text". */
    label: string;
    kind: 'item' | 'booklet' | 'component' | 'element' | 'atom' | 'function' | 'meta' | 'content' | 'show' | 'for' | 'other';
    binding?: string;
    doc?: string;
    /** Where the reference explains the building block (`@see`), absolute URL. */
    reference?: string;
    params: ParamDescription[];
    /** Can hold children. */
    container: boolean;
    /** Can be deleted or moved. */
    removable: boolean;
    /** Points that can be dragged on the canvas. */
    points?: PointHandle[];
    /** Further actions offered for this node. */
    actions?: Array<'duplicate' | 'addColumn' | 'extract'>;
    /** Response of an item: its coding rule. */
    coding?: CodingDescription;
    /** Item or booklet: its metadata, one description (kind `meta`) per `meta` line, edited like a call. */
    meta?: NodeDescription[];
    /** Item or booklet: metadata schemas it does not use yet; adding one is a `create` intent with the schema as callable. */
    metaSchemas?: string[];
}

/** Diagnostic with offsets in the main document. */
export interface DiagnosticInfo {
    severity: 'error' | 'warning';
    message: string;
    start: number;
    end: number;
}

/** Result of applying an {@link EditIntent}; `error` explains a refusal. */
export interface EditOutcome {
    ok: boolean;
    error?: string;
}
