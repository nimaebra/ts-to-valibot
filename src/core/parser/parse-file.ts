import ts from 'typescript';
import { createDiagnostic, getNodeLocation } from '../diagnostics';
import {
  type ExternalImportInfo,
  type ParsedDeclaration,
  type ParsedFile,
  createAnnotated,
} from '../ir';
import type { Diagnostic, EnumStrategy, ObjectMode, UnsupportedFallback } from '../types';
import { parseJSDoc } from './parse-jsdoc';
import {
  type ParseContext,
  handleUnsupported,
  parseObjectMembers,
  parseTypeNode,
} from './parse-type';

export interface ParseFileOptions {
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
  objectMode: ObjectMode;
  enumStrategy: EnumStrategy;
  exactOptionalPropertyTypes: boolean;
  unsupportedFallback: UnsupportedFallback;
  includeNonExported: boolean;
  nameFilter?: (identifier: string) => boolean;
  resolveImportPath?: (importPath: string, fromFile: string) => string | undefined;
}

export interface ParseFileResult {
  parsedFile: ParsedFile;
  warnings: Diagnostic[];
  errors: Diagnostic[];
}

export function parseFile(options: ParseFileOptions): ParseFileResult {
  const { sourceFile, checker } = options;
  const warnings: Diagnostic[] = [];
  const errors: Diagnostic[] = [];

  // Pass 1: Index all top-level type/interface/enum declarations and imports
  const localDeclarations = new Map<
    string,
    { kind: 'type' | 'interface' | 'enum' | 'constEnum' }
  >();
  const enumValues = new Map<string, Map<string, string | number>>();
  const externalImports = new Map<string, ExternalImportInfo>();

  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const moduleSpec = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;

      const resolvedSchemaModule = options.resolveImportPath?.(moduleSpec, sourceFile.fileName);

      for (const el of clause.namedBindings.elements) {
        const localName = el.name.text;
        const importedName = el.propertyName?.text ?? localName;
        const isTypeOnly = Boolean(clause.isTypeOnly || el.isTypeOnly);

        let isEnum = false;
        const sym = checker.getSymbolAtLocation(el.name);
        if (sym) {
          const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
          isEnum = Boolean(target.flags & ts.SymbolFlags.Enum);
        }

        externalImports.set(localName, {
          importedName,
          localName,
          moduleSpecifier: moduleSpec,
          ...(resolvedSchemaModule ? { resolvedSchemaModule } : {}),
          isTypeOnly,
          isEnum,
        });
      }
    } else if (ts.isInterfaceDeclaration(stmt)) {
      localDeclarations.set(stmt.name.text, { kind: 'interface' });
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      localDeclarations.set(stmt.name.text, { kind: 'type' });
    } else if (ts.isEnumDeclaration(stmt)) {
      const isConst = Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ConstKeyword));
      localDeclarations.set(stmt.name.text, { kind: isConst ? 'constEnum' : 'enum' });
      enumValues.set(stmt.name.text, extractEnumMemberValues(stmt, checker));
    }
  }

  // Pass 2: Parse declarations into IR
  const allDeclarations: ParsedDeclaration[] = [];
  const declarationMap = new Map<string, ParsedDeclaration>();

  for (const stmt of sourceFile.statements) {
    if (
      !ts.isInterfaceDeclaration(stmt) &&
      !ts.isTypeAliasDeclaration(stmt) &&
      !ts.isEnumDeclaration(stmt)
    ) {
      continue;
    }

    const name = stmt.name.text;
    const isExported = Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
    const loc = getNodeLocation(stmt, sourceFile);
    const jsdoc = parseJSDoc(stmt, sourceFile);

    const ctx: ParseContext = {
      sourceFile,
      checker,
      objectMode: jsdoc.objectModeOverride ?? options.objectMode,
      exactOptionalPropertyTypes: options.exactOptionalPropertyTypes,
      unsupportedFallback: options.unsupportedFallback,
      localDeclarations,
      enumValues,
      externalImports,
      warnings,
      errors,
      currentDependencies: new Set<string>(),
      currentHasUnverifiableType: false,
      currentHasDefault: false,
      currentHasReadonly: false,
      currentHasOptionalTuple: false,
    };

    let decl: ParsedDeclaration | undefined;

    if (ts.isInterfaceDeclaration(stmt)) {
      const hasTypeParams = Boolean(stmt.typeParameters && stmt.typeParameters.length > 0);
      if (hasTypeParams) {
        const schema = handleUnsupported(
          stmt,
          ctx,
          'GENERIC_DECLARATION_SKIPPED',
          `Generic interface "${name}" is not emitted as a factory (concrete instantiations are expanded automatically).`,
          name,
        );
        decl = {
          name,
          kind: 'interface',
          exported: isExported,
          schema,
          ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
          isRecursive: false,
          hasUnverifiableType: true,
          hasDefault: false,
          hasReadonly: false,
          dependencies: ctx.currentDependencies,
          hasTypeParameters: true,
          ...loc,
        };
      } else {
        const extendsRefs: string[] = [];
        for (const clause of stmt.heritageClauses ?? []) {
          if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
          for (const expr of clause.types) {
            if (ts.isIdentifier(expr.expression)) {
              const parentName = expr.expression.text;
              if (localDeclarations.has(parentName)) {
                ctx.currentDependencies.add(parentName);
                extendsRefs.push(parentName);
              } else if (externalImports.get(parentName)?.resolvedSchemaModule) {
                extendsRefs.push(parentName);
              }
            }
          }
        }
        const objSchema = parseObjectMembers(
          stmt.members,
          ctx,
          jsdoc.objectModeOverride ?? options.objectMode,
          extendsRefs,
        );
        if (jsdoc.metadata) {
          objSchema.metadata = { ...objSchema.metadata, ...jsdoc.metadata };
        }
        if (jsdoc.actions.length > 0) {
          objSchema.actions.push(...jsdoc.actions);
        }
        decl = {
          name,
          kind: 'interface',
          exported: isExported,
          schema: objSchema,
          ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
          isRecursive: false,
          hasUnverifiableType: ctx.currentHasUnverifiableType,
          hasDefault: ctx.currentHasDefault,
          hasReadonly: ctx.currentHasReadonly,
          ...(ctx.currentHasOptionalTuple ? { hasOptionalTuple: true } : {}),
          dependencies: ctx.currentDependencies,
          ...loc,
        };
      }
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      const hasTypeParams = Boolean(stmt.typeParameters && stmt.typeParameters.length > 0);
      if (hasTypeParams) {
        // Don't warn harshly on helper generic aliases unless directly requested;
        // concrete instantiations like `type UserPage = Page<User>` expand via TypeChecker.
        const schema = createAnnotated({ kind: 'primitive', type: 'unknown' });
        decl = {
          name,
          kind: 'type',
          exported: isExported,
          schema,
          ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
          isRecursive: false,
          hasUnverifiableType: true,
          hasDefault: false,
          hasReadonly: false,
          dependencies: ctx.currentDependencies,
          hasTypeParameters: true,
          ...loc,
        };
      } else {
        const parsed = parseTypeNode(stmt.type, ctx);
        if (jsdoc.objectModeOverride && parsed.node.kind === 'object') {
          parsed.node.mode = jsdoc.objectModeOverride;
        }
        if (jsdoc.actions.length > 0) {
          parsed.actions.push(...jsdoc.actions);
        }
        if (jsdoc.metadata) {
          parsed.metadata = { ...parsed.metadata, ...jsdoc.metadata };
        }
        decl = {
          name,
          kind: 'type',
          exported: isExported,
          schema: parsed,
          ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
          isRecursive: false,
          hasUnverifiableType: ctx.currentHasUnverifiableType,
          hasDefault: ctx.currentHasDefault,
          hasReadonly: ctx.currentHasReadonly,
          ...(ctx.currentHasOptionalTuple ? { hasOptionalTuple: true } : {}),
          dependencies: ctx.currentDependencies,
          ...loc,
        };
      }
    } else if (ts.isEnumDeclaration(stmt)) {
      const isConst = Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ConstKeyword));
      const membersMap = enumValues.get(name) ?? new Map<string, string | number>();
      const enumMembers = Array.from(membersMap.entries()).map(([memberName, value]) => ({
        name: memberName,
        value,
      }));

      const usePicklist = isConst || options.enumStrategy === 'picklist';
      const schema = usePicklist
        ? createAnnotated(
            {
              kind: 'picklist',
              values: enumMembers.map((m) => m.value),
            },
            jsdoc.metadata ? { metadata: jsdoc.metadata } : undefined,
          )
        : createAnnotated(
            {
              kind: 'enum',
              enumName: name,
            },
            jsdoc.metadata ? { metadata: jsdoc.metadata } : undefined,
          );

      decl = {
        name,
        kind: isConst ? 'constEnum' : 'enum',
        exported: isExported,
        schema,
        ...(jsdoc.comment ? { comment: jsdoc.comment } : {}),
        isRecursive: false,
        hasUnverifiableType: false,
        hasDefault: false,
        hasReadonly: false,
        enumMembers,
        dependencies: ctx.currentDependencies,
        ...loc,
      };
    }

    if (decl) {
      allDeclarations.push(decl);
      declarationMap.set(decl.name, decl);
    }
  }

  // Filter declarations to emit: keep selected declarations + any local dependencies they need
  const rootSelected = allDeclarations.filter((d) => {
    if (d.hasTypeParameters) return false;
    if (!options.includeNonExported && !d.exported) return false;
    if (options.nameFilter && !options.nameFilter(d.name)) return false;
    return true;
  });

  const includedNames = new Set<string>();
  const stack = rootSelected.map((d) => d.name);
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (includedNames.has(curr)) continue;
    const decl = declarationMap.get(curr);
    if (!decl || decl.hasTypeParameters) continue;
    includedNames.add(curr);
    for (const dep of decl.dependencies) {
      if (!includedNames.has(dep) && declarationMap.has(dep)) {
        stack.push(dep);
      }
    }
  }

  const declarations = allDeclarations.filter((d) => includedNames.has(d.name));
  const filteredMap = new Map(declarations.map((d) => [d.name, d]));

  return {
    parsedFile: {
      declarations,
      externalImports,
      declarationMap: filteredMap,
    },
    warnings,
    errors,
  };
}

function extractEnumMemberValues(
  stmt: ts.EnumDeclaration,
  checker: ts.TypeChecker,
): Map<string, string | number> {
  const values = new Map<string, string | number>();
  let nextNumeric = 0;

  for (const member of stmt.members) {
    const memberName = ts.isIdentifier(member.name)
      ? member.name.text
      : ts.isStringLiteral(member.name)
        ? member.name.text
        : member.name.getText();

    const constVal = checker.getConstantValue(member);
    if (typeof constVal === 'string' || typeof constVal === 'number') {
      values.set(memberName, constVal);
      if (typeof constVal === 'number') {
        nextNumeric = constVal + 1;
      }
      continue;
    }

    if (member.initializer) {
      if (ts.isStringLiteral(member.initializer)) {
        values.set(memberName, member.initializer.text);
        continue;
      }
      if (ts.isNumericLiteral(member.initializer)) {
        const n = Number(member.initializer.text);
        values.set(memberName, n);
        nextNumeric = n + 1;
        continue;
      }
    }

    values.set(memberName, nextNumeric);
    nextNumeric++;
  }

  return values;
}
