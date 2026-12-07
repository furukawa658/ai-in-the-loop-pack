import { parse } from "java-parser";
import type {
  JavaClassSummary,
  JavaFieldSummary,
  JavaMethodSummary,
  JavaStructureSnapshot
} from "./types.js";

interface CstToken {
  image: string;
  startLine?: number;
  startOffset?: number;
  endOffset?: number;
}

interface CstNode {
  name?: string;
  children?: Record<string, CstNode[]>;
  image?: string;
  startLine?: number;
  startOffset?: number;
  endOffset?: number;
}

const SPRING_STEREOTYPES = new Set([
  "RestController",
  "Controller",
  "Service",
  "Repository",
  "Component",
  "Entity",
  "Configuration"
]);

function tokens(node: CstNode | CstNode[] | undefined, output: CstToken[] = []): CstToken[] {
  if (!node) return output;
  if (Array.isArray(node)) {
    for (const item of node) tokens(item, output);
    return output;
  }
  if (typeof node.image === "string") {
    output.push({
      image: node.image,
      startLine: node.startLine,
      startOffset: node.startOffset,
      endOffset: node.endOffset
    });
    return output;
  }
  for (const children of Object.values(node.children ?? {})) tokens(children, output);
  return output;
}

function all(node: CstNode | CstNode[] | undefined, name: string, output: CstNode[] = []): CstNode[] {
  if (!node) return output;
  if (Array.isArray(node)) {
    for (const item of node) all(item, name, output);
    return output;
  }
  if (node.name === name) output.push(node);
  for (const children of Object.values(node.children ?? {})) all(children, name, output);
  return output;
}

function first(node: CstNode | undefined, name: string): CstNode | undefined {
  return all(node, name)[0];
}

function orderedTokens(node: CstNode | CstNode[] | undefined): CstToken[] {
  return tokens(node).sort((left, right) => (left.startOffset ?? 0) - (right.startOffset ?? 0));
}

function text(node: CstNode | CstNode[] | undefined): string {
  return orderedTokens(node).map((token) => token.image).join("");
}

function annotations(modifiers: CstNode[] | undefined): string[] {
  const output: string[] = [];
  for (const modifier of modifiers ?? []) {
    for (const annotation of all(modifier, "annotation")) {
      const value = orderedTokens(annotation.children?.typeName).map((token) => token.image).join("");
      if (value) output.push(value);
    }
  }
  return output;
}

function modifiers(modifierNodes: CstNode[] | undefined): string[] {
  const supported = new Set([
    "public",
    "private",
    "protected",
    "static",
    "final",
    "volatile",
    "transient",
    "abstract",
    "synchronized"
  ]);
  return orderedTokens(modifierNodes).map((token) => token.image).filter((value) => supported.has(value));
}

function lineAtOffset(source: string, offset: number): number {
  return source.slice(0, Math.max(0, offset)).split("\n").length;
}

function stereotype(classAnnotations: string[]): string {
  for (const annotation of classAnnotations) {
    const simpleName = annotation.split(".").at(-1) ?? annotation;
    if (SPRING_STEREOTYPES.has(simpleName)) return simpleName;
  }
  return "Plain";
}

function fieldSummary(field: CstNode, memberModifiers: CstNode[] | undefined): JavaFieldSummary[] {
  const type = text(field.children?.unannType);
  const fieldAnnotations = annotations(memberModifiers);
  const fieldModifiers = modifiers(memberModifiers);
  return all(field.children?.variableDeclaratorList, "variableDeclarator").flatMap((declarator) => {
    const identifier = tokens(first(declarator, "variableDeclaratorId"))[0];
    if (!identifier) return [];
    return [{
      name: identifier.image,
      type,
      modifiers: fieldModifiers,
      annotations: fieldAnnotations,
      line: identifier.startLine ?? 1,
      startOffset: identifier.startOffset ?? 0
    }];
  });
}

function methodSummary(method: CstNode, memberModifiers: CstNode[] | undefined): JavaMethodSummary | undefined {
  const header = first(method, "methodHeader");
  const declarator = first(header, "methodDeclarator");
  const identifier = tokens(declarator).find((token) => token.image === text(declarator?.children?.Identifier))
    ?? tokens(declarator?.children?.Identifier)[0];
  const parameters = all(declarator, "formalParameter").flatMap((parameter) => {
    const regular = first(parameter, "variableParaRegularParameter");
    if (!regular) return [];
    const name = tokens(regular.children?.variableDeclaratorId)[0]?.image ?? "";
    return [{
      name,
      type: text(regular.children?.unannType),
      annotations: annotations(regular.children?.variableModifier)
    }];
  });
  const bodyTokens = tokens(method.children?.methodBody);
  const methodTokens = tokens(method);
  return {
    name: identifier?.image ?? "unknownMethod",
    returnType: text(header?.children?.result),
    modifiers: modifiers(memberModifiers),
    annotations: annotations(memberModifiers),
    parameters,
    line: identifier?.startLine ?? methodTokens[0]?.startLine ?? 1,
    startOffset: bodyTokens[0]?.startOffset ?? methodTokens[0]?.startOffset ?? 0,
    endOffset: bodyTokens.at(-1)?.endOffset ?? methodTokens.at(-1)?.endOffset ?? 0
  };
}

function extractClasses(cst: CstNode, packageName: string, imports: string[], source: string): JavaClassSummary[] {
  return all(cst, "classDeclaration").flatMap((declaration) => {
    const normal = declaration.children?.normalClassDeclaration?.[0];
    const record = declaration.children?.recordDeclaration?.[0];
    const typeDeclaration = normal ?? record;
    if (!typeDeclaration) return [];
    const identifier = orderedTokens(typeDeclaration.children?.typeIdentifier)[0];
    const classAnnotations = annotations(declaration.children?.classModifier);
    const fields: JavaFieldSummary[] = [];
    const methods: JavaMethodSummary[] = [];
    if (record) {
      for (const component of all(record.children?.recordHeader, "recordComponent")) {
        const componentIdentifier = orderedTokens(component.children?.Identifier)[0];
        if (!componentIdentifier) continue;
        fields.push({
          name: componentIdentifier.image,
          type: text(component.children?.unannType),
          modifiers: ["private", "final"],
          annotations: [],
          line: componentIdentifier.startLine ?? 1,
          startOffset: componentIdentifier.startOffset ?? 0
        });
      }
    }
    for (const member of all(typeDeclaration, "classBodyDeclaration")) {
      const memberDeclaration = member.children?.classMemberDeclaration?.[0];
      if (!memberDeclaration) continue;
      const field = memberDeclaration.children?.fieldDeclaration?.[0];
      if (field) {
        fields.push(...fieldSummary(field, field.children?.fieldModifier));
        continue;
      }
      const method = memberDeclaration.children?.methodDeclaration?.[0];
      if (method) {
        const summary = methodSummary(method, method.children?.methodModifier);
        if (summary) methods.push(summary);
      }
    }
    return [{
      name: identifier?.image ?? "UnknownClass",
      packageName,
      stereotype: stereotype(classAnnotations),
      annotations: classAnnotations,
      fields,
      methods,
      imports,
      line: identifier?.startLine ?? lineAtOffset(source, orderedTokens(typeDeclaration)[0]?.startOffset ?? 0)
    }];
  });
}

export function parseJavaSource(filePath: string, source: string): { cst: CstNode; snapshot: JavaStructureSnapshot } {
  const cst = parse(source) as CstNode;
  const packageName = (source.match(/^\s*package\s+([\w.]+)\s*;/m)?.[1] ?? "");
  const imports = [...source.matchAll(/^\s*import\s+(?:static\s+)?([\w.*]+)\s*;/gm)].map((match) => match[1] ?? "");
  return {
    cst,
    snapshot: {
      filePath,
      packageName,
      imports,
      classes: extractClasses(cst, packageName, imports, source),
      lineCount: source.split(/\r?\n/).length
    }
  };
}
