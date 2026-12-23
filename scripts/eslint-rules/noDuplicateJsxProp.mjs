/**
 * `wisp/no-duplicate-jsx-prop`: an element is given each prop once. JSX keeps the last
 * value and drops the others silently. A prop written on both sides of a spread is
 * given twice too: the later one always wins, whatever the spread holds. What a spread
 * itself holds is not seen.
 */
const nameOf = ({ name }) => (name.type === 'JSXNamespacedName' ? `${name.namespace.name}:${name.name.name}` : name.name);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'A JSX element is given each prop once' },
    messages: {
      duplicate: '`{{prop}}` is given twice, first on line {{line}}: only the last value is used. Keep the one that is meant.',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const first = new Map();
        for (const attribute of node.attributes) {
          if (attribute.type !== 'JSXAttribute') continue;
          const prop = nameOf(attribute);
          if (!first.has(prop)) {
            first.set(prop, attribute);
            continue;
          }
          context.report({
            node: attribute,
            messageId: 'duplicate',
            data: { prop, line: first.get(prop).loc.start.line },
          });
        }
      },
    };
  },
};
