import { parse, type AnyNode as Node, type Program } from 'acorn';
import { ancestor } from 'acorn-walk';
import { checkAuthorImport, dependencyName } from './author-boundary.js';

function propertyName(key: Node, computed: boolean) {
  if (key.type === 'Literal') return String(key.value);
  if (!computed && key.type === 'Identifier') return key.name;
  return undefined;
}

export function parseModule(
  text: string,
  filename: string,
  dependencies?: ReadonlyMap<string, string>,
) {
  const program = parse(text, {
    ecmaVersion: 'latest',
    sourceType: filename.endsWith('.cjs') ? 'commonjs' : 'module',
  });
  const imports = new Map<string, 'require' | 'import'>();
  let computed = false;
  function add(source: Node, names: string[] = [], kind: 'require' | 'import' = 'import') {
    const specifier = source.type === 'Literal' ? source.value : undefined;
    if (typeof specifier !== 'string') {
      computed = true;
      return;
    }
    // Only require() can omit the file extension. An ESM use of the same path must still resolve exactly.
    if (kind === 'import' || !imports.has(specifier)) imports.set(specifier, kind);
    const name = dependencyName(specifier);
    const target = dependencies?.get(name);
    return checkAuthorImport(target ? target + specifier.slice(name.length) : specifier, names);
  }

  const namespaces = new Map<string, Map<Node, string | undefined>>();
  const calls = new Map<Node, string>();
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration') continue;
    const sdk = add(
      statement.source,
      statement.specifiers.flatMap((item) => {
        if (item.type === 'ImportNamespaceSpecifier') return [];
        if (item.type === 'ImportDefaultSpecifier') return ['default'];
        return [
          item.imported.type === 'Identifier' ? item.imported.name : String(item.imported.value),
        ];
      }),
    );
    if (sdk)
      for (const item of statement.specifiers)
        if (item.type === 'ImportNamespaceSpecifier')
          namespaces.set(item.local.name, new Map([[program, sdk]]));
  }

  function namespace(node: Node, parents: Node[]) {
    if (node.type === 'AwaitExpression') return calls.get(node.argument);
    if (node.type === 'CallExpression') return calls.get(node);
    if (node.type !== 'Identifier') return;
    const bindings = namespaces.get(node.name);
    if (!bindings) return;
    // Resolve the nearest binding so a local parameter or variable can shadow an SDK import.
    for (let i = parents.length - 1; i >= 0; i--) {
      const parent = parents[i]!;
      if (bindings.has(parent)) return bindings.get(parent);
      if (
        'params' in parent &&
        parent.params.some((p) => p.type === 'Identifier' && p.name === node.name)
      )
        return;
    }
  }
  function checkProperty(sdk: string, key: Node, dynamic: boolean) {
    const name = propertyName(key, dynamic);
    if (name === undefined) computed = true;
    else checkAuthorImport(sdk, [name]);
  }
  ancestor(program, {
    ExportNamedDeclaration(node) {
      if (node.source)
        add(
          node.source,
          node.specifiers.map(({ local }) =>
            local.type === 'Identifier' ? local.name : String(local.value),
          ),
        );
    },
    ExportAllDeclaration(node) {
      add(node.source);
    },
    ImportExpression(node) {
      const sdk = add(node.source);
      if (sdk) calls.set(node, sdk);
    },
    CallExpression(node) {
      if (
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments[0]
      ) {
        const sdk = add(node.arguments[0], [], 'require');
        if (sdk) calls.set(node, sdk);
      }
    },
    MemberExpression(node, _, parents) {
      const sdk = namespace(node.object, parents);
      if (sdk) checkProperty(sdk, node.property, node.computed);
    },
    VariableDeclarator(node, _, parents) {
      const sdk = node.init ? namespace(node.init, parents) : undefined;
      if (node.id.type === 'Identifier' && (sdk || namespaces.has(node.id.name))) {
        const block = parents.filter((p) => p.type === 'BlockStatement').at(-1) ?? program;
        const bindings = namespaces.get(node.id.name) ?? new Map<Node, string | undefined>();
        bindings.set(block, sdk);
        namespaces.set(node.id.name, bindings);
      }
      if (!sdk) return;
      if (node.id.type === 'ObjectPattern')
        for (const field of node.id.properties)
          if (field.type === 'Property') checkProperty(sdk, field.key, field.computed);
    },
  });
  return { program, imports, computed };
}

// Inspect literal definitions only. Never evaluate the module, getters or arbitrary calls.
export function staticManifest(program: Program, name: string, kind?: string) {
  const bindings = new Map<string, Node>();
  let definition: Node | undefined;
  let forwarded = false;
  for (const statement of program.body) {
    const decl = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (decl?.type === 'VariableDeclaration') {
      for (const { id, init } of decl.declarations) {
        if (id.type !== 'Identifier' || !init) continue;
        bindings.set(id.name, init);
        if (statement.type === 'ExportNamedDeclaration' && id.name === name) definition = init;
      }
    }
    if (statement.type === 'ExportDefaultDeclaration' && name === 'default')
      definition = statement.declaration;
    if (statement.type === 'ExportNamedDeclaration') {
      for (const { exported, local } of statement.specifiers)
        if (exported.type === 'Identifier' && exported.name === name) definition = local;
    }
    if (statement.type === 'ExportAllDeclaration') forwarded = true;
    if (
      statement.type === 'ExpressionStatement' &&
      statement.expression.type === 'AssignmentExpression'
    ) {
      const { left, right } = statement.expression;
      if (left.type !== 'MemberExpression' || left.property.type !== 'Identifier') continue;
      if (
        left.object.type === 'Identifier' &&
        left.object.name === 'module' &&
        left.property.name === 'exports'
      ) {
        if (name === 'default') definition = right;
        else if (right.type === 'ObjectExpression') definition = fields(right)?.get(name);
      }
      if (
        left.property.name === name &&
        ((left.object.type === 'Identifier' && left.object.name === 'exports') ||
          (left.object.type === 'MemberExpression' &&
            left.object.object.type === 'Identifier' &&
            left.object.object.name === 'module' &&
            left.object.property.type === 'Identifier' &&
            left.object.property.name === 'exports'))
      )
        definition = right;
    }
  }
  if (!definition) {
    if (forwarded && name !== 'default') return;
    throw new Error('Missing plugin export: ' + name);
  }
  function resolve(node: Node | undefined): Node | undefined {
    const seen = new Set<Node>();
    while (node?.type === 'Identifier') {
      if (seen.has(node)) return;
      seen.add(node);
      node = bindings.get(node.name);
    }
    return node;
  }
  function fields(node: Node | undefined) {
    if (node?.type !== 'ObjectExpression') return;
    const properties = new Map<string, Node>();
    for (const field of node.properties) {
      if (field.type !== 'Property' || field.computed || field.kind !== 'init') return;
      const key = field.key;
      if (key.type === 'Identifier' || key.type === 'Literal')
        properties.set(key.type === 'Identifier' ? key.name : String(key.value), field.value);
    }
    return properties;
  }
  // Limit recursive expansion of references in generated JavaScript.
  let budget = 4096;
  function literal(input: Node, depth: number): unknown {
    if (depth > 32 || --budget < 0) return;
    const node = resolve(input);
    if (node?.type === 'Literal') return node.value;
    if (node?.type === 'ArrayExpression') {
      const items = [];
      for (const child of node.elements) {
        const item = child && literal(child, depth + 1);
        if (item === undefined) return;
        items.push(item);
      }
      return items;
    }
    const entries = fields(node);
    if (!entries) return;
    const value: Record<string, unknown> = Object.create(null);
    for (const [key, child] of entries) {
      const item = literal(child, depth + 1);
      if (item === undefined) return;
      value[key] = item;
    }
    return value;
  }

  let plugin = resolve(definition);
  if (plugin?.type === 'CallExpression') {
    const call = plugin;
    if (
      call.callee.type === 'Identifier' &&
      ['defineChannel', 'defineExtension'].includes(call.callee.name)
    )
      plugin = resolve(call.arguments[0]);
  }
  if (plugin?.type === 'Literal') throw new Error('Expected a plugin definition');
  const properties = fields(plugin);
  if (!properties) return;
  const manifest = properties.get('manifest');
  const key = kind === 'channel' && !properties.has('create') ? 'setup' : 'create';
  if (!properties.has(key) || resolve(properties.get(key))?.type === 'Literal')
    throw new Error('Missing plugin factory: ' + key);
  if (!manifest) throw new Error('Missing plugin manifest');
  return literal(manifest, 0);
}
