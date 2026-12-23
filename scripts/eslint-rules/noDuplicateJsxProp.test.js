import { describe, it } from 'node:test';

import { RuleTester } from 'eslint';

import noDuplicateJsxProp from './noDuplicateJsxProp.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
});

const duplicate = (prop, line, at = {}) => ({ messageId: 'duplicate', data: { prop, line }, ...at });

tester.run('no-duplicate-jsx-prop', noDuplicateJsxProp, {
  valid: [
    { name: 'each prop once', code: '<Card title="a" help="b" />' },
    { name: 'the same prop on a parent and its child', code: '<Card title="a"><Card title="b" /></Card>' },
    { name: 'the same prop on an element held in a prop', code: '<Card title="a" icon={<Icon title="b" />} />' },
    { name: 'a prop beside a spread, which may hold it', code: '<Card {...rest} title="a" />' },
    { name: 'two spreads', code: '<Card {...a} {...a} />' },
    { name: 'names that differ in case', code: '<Card onclick={a} onClick={b} />' },
    { name: 'a namespaced name and its plain one', code: '<use href="#a" xlink:href="#a" />' },
  ],
  invalid: [
    {
      name: 'a prop given twice, reported at the one that wins',
      code: '<Card\n  reason={a}\n  title="t"\n  reason={b}\n/>',
      errors: [duplicate('reason', 2, { line: 4, column: 3 })],
    },
    { name: 'the same value twice', code: '<Card open open />', errors: [duplicate('open', 1)] },
    { name: 'on both sides of a spread', code: '<Card title="a" {...rest} title="b" />', errors: [duplicate('title', 1)] },
    { name: 'a namespaced name twice', code: '<use xlink:href="#a" xlink:href="#b" />', errors: [duplicate('xlink:href', 1)] },
    { name: 'three times: each after the first', code: '<Card a="1" a="2" a="3" />', errors: [duplicate('a', 1), duplicate('a', 1)] },
    { name: 'on a nested element', code: '<Card><Icon size={1} size={2} /></Card>', errors: [duplicate('size', 1)] },
  ],
});
