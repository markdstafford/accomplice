const arbitrary = /(?:^|[\s:!])(?:-?[\w@*/.-]+-)?\[[^\]\n]+\]/;
const rawColor =
  /#[\da-f]{3,8}(?![\da-f])|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color(?:-mix)?|light-dark)\s*\(/i;
const paletteUtility =
  /(?:^|[\s:!])(?:bg|text|border|ring|outline|decoration|fill|stroke|from|via|to|shadow|caret|accent|divide|placeholder)(?:-[xytrblse])?-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+|white|black)(?=$|[\s!/])/;
const colorAttribute =
  /^(?:color|bgcolor|backgroundColor|fill|stroke|stopColor|floodColor|lightingColor)$/i;
const rawName =
  /^(?!currentcolor$|none$|inherit$|transparent$|context-(?:fill|stroke)$)[a-z]+$/i;

export default {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { semanticOnly: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    messages: {
      inline: 'Inline styling belongs in @accomplice/ui.',
      color: 'Use a semantic design-system color, not a raw color.',
      arbitrary:
        'Use a named design-system utility, not a Tailwind arbitrary value, property, or variant.',
    },
  },
  create(context) {
    const semanticOnly = context.options[0]?.semanticOnly;
    const paletteRead =
      /--(?:palette-|catppuccin-|color-(?!(?:bg(?:-sunken|-deep)?|overlay-bg|text(?:-muted)?|accent(?:-text|-hover|-tint(?:-strong)?)?|on-accent|(?:ok|warn|danger)-(?:text|tint)|danger-hover|border(?:-strong|-control)?|ring|scrim)(?:[^\w-]|$)))/i;
    function checkComponentValue(node, value) {
      if (
        semanticOnly &&
        typeof value === 'string' &&
        (rawColor.test(value) || paletteRead.test(value))
      )
        context.report({ node, messageId: 'color' });
    }
    const unwrap = (node) =>
      [
        'TSAsExpression',
        'TSNonNullExpression',
        'TSSatisfiesExpression',
        'ChainExpression',
        'JSXExpressionContainer',
      ].includes(node?.type)
        ? unwrap(node.expression)
        : node;
    const key = (node, computed = false) =>
      node?.type === 'Literal'
        ? node.value
        : node?.type === 'Identifier' && !computed
          ? node.name
          : node?.type === 'TemplateLiteral' && !node.expressions.length
            ? node.quasis[0].value.cooked
            : undefined;
    const constant = (node) => {
      for (
        let scope = context.sourceCode.getScope(node);
        scope;
        scope = scope.upper
      ) {
        const variable = scope.set.get(node.name);
        if (!variable) continue;
        const [definition] = variable.defs;
        return definition?.type === 'Variable' &&
          definition.parent.kind === 'const'
          ? definition.node.init
          : undefined;
      }
    };

    function* values(input, seen = new Set()) {
      const node = unwrap(input);
      if (!node || seen.has(node)) return;
      const next = new Set([...seen, node]);
      switch (node.type) {
        case 'Literal':
          if (typeof node.value === 'string') yield node.value;
          break;
        case 'Identifier':
          yield* values(constant(node), next);
          break;
        case 'TemplateLiteral': {
          let result = [node.quasis[0].value.cooked ?? ''];
          for (const [i, expression] of node.expressions.entries()) {
            const inserts = [...values(expression, next)];
            result = result
              .flatMap((prefix) =>
                (inserts.length ? inserts : ['?']).map(
                  (insert) => prefix + insert + node.quasis[i + 1].value.cooked,
                ),
              )
              .slice(0, 64);
          }
          yield* result;
          break;
        }
        case 'BinaryExpression':
          if (node.operator === '+') {
            const left = [...values(node.left, next)];
            const right = [...values(node.right, next)];
            for (const a of left.length ? left : ['?'])
              for (const b of right.length ? right : ['?']) yield a + b;
          }
          break;
        case 'ConditionalExpression':
          yield* values(node.consequent, next);
          yield* values(node.alternate, next);
          break;
        case 'LogicalExpression':
          yield* values(node.left, next);
          yield* values(node.right, next);
          break;
        case 'ArrayExpression':
          for (const item of node.elements) yield* values(item, next);
          break;
        case 'ObjectExpression':
          for (const property of node.properties) {
            if (property.type === 'SpreadElement')
              yield* values(property.argument, next);
            else if (property.computed) yield* values(property.key, next);
            else {
              const name = key(property.key);
              if (typeof name === 'string') yield name;
            }
          }
          break;
        case 'SpreadElement':
          yield* values(node.argument, next);
          break;
        case 'CallExpression': {
          // Class compositions such as cx(), array.filter(Boolean).join(' '),
          // and class maps. Do not visit unrelated prose elsewhere in a file.
          if (node.callee.type === 'MemberExpression') {
            const method = key(node.callee.property, node.callee.computed);
            const object = unwrap(node.callee.object);
            const list =
              object?.type === 'Identifier' ? unwrap(constant(object)) : object;
            if (method === 'join' && list?.type === 'ArrayExpression') {
              const delimiter = key(node.arguments[0], true) ?? ',';
              let combinations = [''];
              list.elements.forEach((item, i) => {
                const parts = [...values(item, next)];
                combinations = combinations
                  .flatMap((str) =>
                    (parts.length ? parts : ['?']).map(
                      (part) => str + (i ? delimiter : '') + part,
                    ),
                  )
                  .slice(0, 64);
              });
              yield* combinations;
            }
            yield* values(object, next);
          }
          for (const arg of node.arguments) yield* values(arg, next);
          break;
        }
      }
    }

    function inspect(input, node, { classes = false, named = false } = {}) {
      const strings = [...values(input)];
      if (
        strings.some(
          (s) =>
            rawColor.test(s) ||
            (classes && paletteUtility.test(s)) ||
            (named && rawName.test(s)),
        )
      ) {
        context.report({ node, messageId: 'color' });
      }
      if (classes && strings.some((s) => arbitrary.test(s))) {
        context.report({ node, messageId: 'arbitrary' });
      }
    }
    function inline(node) {
      context.report({ node, messageId: 'inline' });
    }
    function attribute(name, value, node) {
      if (typeof name !== 'string') return;
      if (name.toLowerCase() === 'style') inline(node);
      else if (name === 'className' || name === 'class')
        inspect(value, node, { classes: true });
      else if (colorAttribute.test(name)) inspect(value, node, { named: true });
    }
    function fromStyle(input, seen = new Set()) {
      const node = unwrap(input);
      if (!node || seen.has(node)) return false;
      seen.add(node);
      if (node.type === 'Identifier') return fromStyle(constant(node), seen);
      return (
        node.type === 'MemberExpression' &&
        (key(node.property, node.computed) === 'style' ||
          fromStyle(node.object, seen))
      );
    }
    function props(input, outer, seen = new Set()) {
      const node = unwrap(input);
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (node.type === 'Identifier') props(constant(node), outer, seen);
      if (
        node.type === 'ConditionalExpression' ||
        node.type === 'LogicalExpression'
      ) {
        props(node.consequent ?? node.left, outer, seen);
        props(node.alternate ?? node.right, outer, seen);
      }
      if (node.type === 'ObjectExpression') {
        for (const property of node.properties) {
          if (property.type === 'SpreadElement')
            props(property.argument, outer, seen);
          else
            attribute(
              key(property.key, property.computed),
              property.value,
              outer,
            );
        }
      }
    }
    return {
      Literal(node) {
        checkComponentValue(node, node.value);
      },
      TemplateElement(node) {
        checkComponentValue(node, node.value.raw);
      },
      JSXAttribute(node) {
        attribute(node.name.name, node.value, node);
      },
      JSXSpreadAttribute(node) {
        props(node.argument, node);
      },
      AssignmentExpression(node) {
        if (fromStyle(node.left)) inline(node);
        else if (node.left.type === 'MemberExpression') {
          attribute(
            key(node.left.property, node.left.computed),
            node.right,
            node,
          );
        }
      },
      UpdateExpression(node) {
        if (fromStyle(node.argument)) inline(node);
      },
      UnaryExpression(node) {
        if (node.operator === 'delete' && fromStyle(node.argument))
          inline(node);
      },
      CallExpression(node) {
        const { callee, arguments: args } = node;
        if (callee.type !== 'MemberExpression') return;
        const method = key(callee.property, callee.computed);
        const object = callee.object;
        if (
          fromStyle(object) &&
          !['getPropertyValue', 'getPropertyPriority', 'item'].includes(method)
        )
          inline(node);
        else if (
          [
            'assign',
            'defineProperty',
            'defineProperties',
            'set',
            'deleteProperty',
          ].includes(method) &&
          fromStyle(args[0])
        )
          inline(node);
        else if (method === 'setAttribute' || method === 'setAttributeNS') {
          const index = method === 'setAttributeNS' ? 1 : 0;
          for (const name of values(args[index]))
            attribute(name, args[index + 1], node);
        } else if (
          object.type === 'MemberExpression' &&
          key(object.property, object.computed) === 'classList'
        ) {
          for (const arg of args) inspect(arg, node, { classes: true });
        }
      },
    };
  },
};
