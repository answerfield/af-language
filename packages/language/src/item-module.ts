import { inject, type Module, type LangiumSharedCoreServices } from 'langium';
import {
    createDefaultModule, createDefaultSharedModule, type DefaultSharedModuleContext, type LangiumServices,
    type LangiumSharedServices, type PartialLangiumServices, type PartialLangiumSharedServices
} from 'langium/lsp';
import { AfLanguageGeneratedModule, AfLanguageGeneratedSharedModule } from './generated/module.js';
import { ItemValidator, registerValidationChecks } from './item-validator.js';
import { ItemScopeComputation, ItemScopeProvider } from './item-scope.js';
import { ItemLinker } from './item-linker.js';
import { TypeSystem } from './type-system.js';
import { ItemHoverProvider } from './lsp/item-hover.js';
import { ItemFormatter } from './lsp/item-formatter.js';
import { ItemSemanticTokenProvider } from './lsp/item-semantic-tokens.js';
import { ItemCodeActionProvider } from './lsp/item-code-actions.js';
import { ItemCompletionProvider } from './lsp/item-completion.js';
import { ItemDefinitionProvider } from './lsp/item-definition.js';
import { ItemDocumentSymbolProvider } from './lsp/item-symbols.js';
import { ItemWorkspaceManager } from './builtin/builtins.js';
import { ItemDocumentFactory } from './library-reload.js';
import { setLibraries, type LibrarySource } from './builtin/libraries.js';
import { ItemValueConverter } from './item-value-converter.js';
import { ItemDocumentValidator, ItemLexerErrorMessageProvider, ItemParserErrorMessageProvider } from './item-messages.js';

/** Services the AF language adds on top of Langium's defaults. */
export type ItemAddedServices = {
    validation: {
        ItemValidator: ItemValidator
    },
    types: {
        TypeSystem: TypeSystem
    }
};

/** All services of the AF language. */
export type ItemServices = LangiumServices & ItemAddedServices;

/** Dependency-injection module binding the AF-specific service implementations. */
export const ItemModule: Module<ItemServices, PartialLangiumServices & ItemAddedServices> = {
    parser: {
        // LL(2) instead of Langium's default ALL(*): the grammar is LL(2), and ALL(*) spent ~400 ms per process
        // building its prediction tables (each CLI run, language server and playground start). Where a statement may
        // continue (`p "…"`, `p { … }`, `f (…)`), both take the greedy reading, so the ASTs are the same.
        ParserConfig: () => ({ maxLookahead: 2 }),
        ValueConverter: () => new ItemValueConverter(),
        ParserErrorMessageProvider: () => new ItemParserErrorMessageProvider(),
        LexerErrorMessageProvider: () => new ItemLexerErrorMessageProvider()
    },
    references: {
        ScopeComputation: services => new ItemScopeComputation(services),
        ScopeProvider: services => new ItemScopeProvider(services),
        Linker: services => new ItemLinker(services)
    },
    validation: {
        ItemValidator: services => new ItemValidator(services),
        DocumentValidator: services => new ItemDocumentValidator(services)
    },
    types: {
        TypeSystem: services => new TypeSystem(services)
    },
    lsp: {
        HoverProvider: services => new ItemHoverProvider(services),
        Formatter: () => new ItemFormatter(),
        SemanticTokenProvider: services => new ItemSemanticTokenProvider(services),
        CodeActionProvider: services => new ItemCodeActionProvider(services),
        CompletionProvider: services => new ItemCompletionProvider(services),
        DefinitionProvider: services => new ItemDefinitionProvider(services),
        DocumentSymbolProvider: () => new ItemDocumentSymbolProvider()
    }
};

/** Shared module that loads the built-in libraries into the workspace and knows their texts. */
export const ItemSharedModule: Module<LangiumSharedServices, PartialLangiumSharedServices> = {
    workspace: {
        WorkspaceManager: services => new ItemWorkspaceManager(services as LangiumSharedCoreServices),
        LangiumDocumentFactory: services => new ItemDocumentFactory(services as LangiumSharedCoreServices)
    }
};

/** Options of createItemServices. */
export interface ItemServiceOptions {
    /** Libraries a document can include with `use`, as chosen by the host (see chooseLibraries). */
    libraries?: readonly LibrarySource[];
}

/** Creates the shared and language services and registers the validation checks. */
export function createItemServices(context: DefaultSharedModuleContext, options: ItemServiceOptions = {}): { shared: LangiumSharedServices; Item: ItemServices } {
    const shared = inject(createDefaultSharedModule(context), AfLanguageGeneratedSharedModule, ItemSharedModule);
    setLibraries(shared, options.libraries ?? []);
    const Item = inject(createDefaultModule({ shared }), AfLanguageGeneratedModule, ItemModule);
    shared.ServiceRegistry.register(Item);
    registerValidationChecks(Item);
    if (!context.connection) {
        // Without a language server no client sends a configuration request, so mark the provider as initialized.
        shared.workspace.ConfigurationProvider.initialized({});
    }
    return { shared, Item };
}
