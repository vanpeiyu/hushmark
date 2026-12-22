import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdownSupport } from '../webview/markdownSetup.js';
import { livePreview, setFocus } from '../webview/livePreview.js';
import { cellSpans, tableAt, tableCells, visibleText } from '../webview/tableCells.js';
import { parsedState } from './parsedState.mjs';

function decorate(doc, cursor) {
  let state = parsedState({ doc, extensions: [markdownSupport(), livePreview()] });
  if (cursor !== undefined) {
    state = state.update({ selection: EditorSelection.cursor(cursor), effects: setFocus.of(true) }).state;
  }
  const out = [];
  // ビューが要る装飾（表のセルの箱、tableCells.js）は関数で入っているので、ここでは見ない
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === 'function') continue;
    set.between(0, doc.length, (from, to, deco) => {
      const spec = deco.spec;
      out.push({
        from, to,
        kind: spec.widget ? spec.widget.constructor.name : (spec.class ? 'class' : 'hidden'),
        cls: spec.class,
        attributes: spec.attributes,
        block: !!spec.block,
      });
    });
  }
  // 装飾の集合をまたぐと位置の順にならないので並べ直す
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}

const isConcealed = (d) => d.kind === 'class' && d.cls.split(' ').includes('cm-md-conceal');
/** 隠している記号（幅を残すものと消すものの両方） */
const hiddenTexts = (doc, decos) => decos.filter((d) => d.kind === 'hidden' || isConcealed(d)).map((d) => doc.slice(d.from, d.to));
/** 幅ごと消している記号 */
const collapsedTexts = (doc, decos) => decos.filter((d) => d.kind === 'hidden').map((d) => doc.slice(d.from, d.to));
const classTexts = (doc, decos, cls) => decos.filter((d) => d.kind === 'class' && d.cls.split(' ').includes(cls)).map((d) => doc.slice(d.from, d.to));

test('フォーカスがないときは見出しと強調の記号を隠す', () => {
  const doc = '# Title\n\n**bold** and `code`';
  assert.deepEqual(hiddenTexts(doc, decorate(doc)), ['#', '**', '**', '`', '`']);
});

test('カーソルのある行の記号は隠さず、ほかの行は隠す', () => {
  const doc = '# Title\n\n**bold**';
  const decos = decorate(doc, 3);
  assert.deepEqual(hiddenTexts(doc, decos), ['**', '**']);
  assert.deepEqual(classTexts(doc, decos, 'cm-md-mark'), ['#']);
});

test('インライン要素の記号は、その要素にカーソルがあるときだけ表示する', () => {
  const doc = 'a `code` と *em* と [link](https://x) の文。';
  // 同じ行でも、要素の外（文末）にカーソルがあれば隠したまま
  assert.deepEqual(hiddenTexts(doc, decorate(doc, doc.length)), ['`', '`', '*', '*', '[', '](https://x)']);
  // `code` の中にカーソルがあれば、その要素の記号だけ表示する
  assert.deepEqual(hiddenTexts(doc, decorate(doc, doc.indexOf('ode'))), ['*', '*', '[', '](https://x)']);
});

test('表のセルの中の強調やリンクも、本文と同じく装飾する', () => {
  const doc = '| a | b |\n|---|---|\n| **太字** | [リンク](https://example.com) |';
  const out = decorate(doc);
  assert.ok(out.some((d) => d.cls === 'cm-md-strong' && doc.slice(d.from, d.to) === '太字'));
  assert.ok(out.some((d) => d.cls === 'cm-md-link' && doc.slice(d.from, d.to) === 'リンク'));
});

test('cellSpans: | で行をセルに分け、\\| では分けない。外側の空白だけの部分はセルにしない', () => {
  const text = '| a | b \\| c |  ';
  const { pipes, spans } = cellSpans(text);
  assert.deepEqual(pipes, [0, 4, 13]);
  assert.deepEqual(spans.map((s) => text.slice(s.from, s.to)), [' a ', ' b \\| c ']);
  assert.ok(spans.every((s) => s.closed));
  // 行頭と行末の | がない行
  const bare = 'a | b';
  assert.deepEqual(cellSpans(bare).spans.map((s) => [bare.slice(s.from, s.to), s.closed]), [['a ', false], [' b', false]]);
});

test('visibleText: 幅ごと隠す記号を除き、インラインコードの ` は残す', () => {
  assert.equal(visibleText('**太字**と`code`'), '太字と`code`');
  assert.equal(visibleText('[リンク](https://example.com) の \\| と ~~線~~'), 'リンク の | と 線');
  assert.equal(visibleText('<https://example.com>'), 'https://example.com');
  assert.equal(visibleText('![alt](a.png)'), '![alt](a.png)');
  assert.equal(visibleText('1<br>2<br/>3<BR />4 `<br>`'), '1\n2\n3\n4 `<br>`');
});

test('末尾のコードブロックはカーソルがなければフェンスを隠し、あれば表示する', () => {
  const doc = 'text\n\n```js\nconst a = 1;\n```';
  assert.deepEqual(hiddenTexts(doc, decorate(doc, 0)), ['```', '```']);
  assert.deepEqual(hiddenTexts(doc, decorate(doc, doc.length)), []);
});

test('言語名のある ``` は詰め、言語名のない ``` は幅を残す', () => {
  const doc = '```js\na\n```\n\n```\nb\n```';
  const decos = decorate(doc);
  assert.deepEqual(collapsedTexts(doc, decos), ['```']);
  assert.equal(decos.find((d) => d.kind === 'hidden').from, 0);
  assert.deepEqual(decos.filter(isConcealed).map((d) => doc.slice(d.from, d.to)), ['```', '```', '```']);
});

test('タスクはチェックボックスに、箇条書きは記号に置き換える', () => {
  const doc = '- [x] done\n- item\n\ntext';
  const decos = decorate(doc, doc.length);
  assert.equal(decos.filter((d) => d.kind === 'CheckboxWidget').length, 1);
  // 箇条書きの記号は文字を透明にして、その上に • を重ねる（幅を変えない）
  assert.deepEqual(classTexts(doc, decos, 'cm-md-bullet'), ['-']);
  // タスクの「- 」は幅を残して隠す
  assert.deepEqual(hiddenTexts(doc, decos), ['-']);
});

test('フロントマターの中は Markdown として装飾しない', () => {
  const doc = '---\ntitle: x\n---\n# H';
  const decos = decorate(doc);
  assert.deepEqual(hiddenTexts(doc, decos), ['#']);
  assert.equal(decos.filter((d) => d.cls === 'cm-md-frontmatter').length, 3);
});

test('箱を持たないインライン要素の記号は幅ごと隠し、ほかの記号は幅を残す', () => {
  const doc = '**bold** ~~del~~ \\* `c` [t](https://x) <https://y>\n\n> quote\n\n---\n\n```\ncode\n```';
  const decos = decorate(doc);
  assert.deepEqual(collapsedTexts(doc, decos), ['**', '**', '~~', '~~', '\\', '[', '](https://x)', '<', '>']);
  assert.deepEqual(decos.filter(isConcealed).map((d) => doc.slice(d.from, d.to)), ['`', '`', '>', '---', '```', '```']);
});

test('強調や取り消し線は記号の間にだけかけ、インラインコードの背景は ` の幅も含める', () => {
  const doc = '**bold** ~~del~~ `code`';
  const decos = decorate(doc);
  assert.deepEqual(classTexts(doc, decos, 'cm-md-strong'), ['bold']);
  assert.deepEqual(classTexts(doc, decos, 'cm-md-strike'), ['del']);
  assert.deepEqual(classTexts(doc, decos, 'cm-md-inline-code'), ['`code`']);
});

test('見出しの「# 」は、その幅と行の余白の分だけ左にずらしてぶら下げる', () => {
  const doc = '### Title\n\ntext';
  const decos = decorate(doc);
  const unfocused = decos.find((d) => d.kind === 'class' && d.cls.includes('cm-md-heading-mark'));
  assert.equal(doc.slice(unfocused.from, unfocused.to), '###');
  assert.equal(unfocused.attributes.style, 'margin-left: calc(-3ch - var(--md-line-pad) - var(--md-heading-space))');
  // 後ろの空白は「#」と分け、見出しの大きさのままにする（変換中の文字がここに入るため）
  assert.deepEqual(classTexts(doc, decos, 'cm-md-heading-space'), [' ']);
  assert.ok(unfocused.cls.includes('cm-md-conceal'));
  // カーソルがあれば記号を出し、行に印を付けて飾り（◆ など）を消す
  const focused = decorate(doc, 5);
  assert.ok(focused.find((d) => d.kind === 'class' && d.cls.includes('cm-md-heading-mark')).cls.includes('cm-md-mark'));
  assert.ok(focused.some((d) => d.kind === 'class' && d.cls.includes('cm-md-heading-active')));
});

test('タスクのチェックボックスは [ ] と同じ幅にする', () => {
  const doc = '- [ ] todo';
  const box = decorate(doc).find((d) => d.kind === 'CheckboxWidget');
  assert.equal(doc.slice(box.from, box.to), '[ ]');
});

test('日本語の文で、約物の内側にある ** や ~~ も強調にする', () => {
  const cases = [
    ['これは **注意（readme.md 参照）。**の件です', 'cm-md-strong', '注意（readme.md 参照）。'],
    ['これは**「重要」**です', 'cm-md-strong', '「重要」'],
    ['これは*「斜体」*です', 'cm-md-em', '「斜体」'],
    ['これは~~「取り消し」~~です', 'cm-md-strike', '「取り消し」'],
    // 外側が数字や英字でも、内側が日本語の約物なら強調にする
    ['**重要。**2つ目', 'cm-md-strong', '重要。'],
    ['上限は100**「件」**です', 'cm-md-strong', '「件」'],
    ['**「注意」**3点', 'cm-md-strong', '「注意」'],
    ['**完了。**OK', 'cm-md-strong', '完了。'],
  ];
  for (const [doc, cls, text] of cases) assert.deepEqual(classTexts(doc, decorate(doc), cls), [text], doc);
});

test('英語の文の強調の規則は変えない', () => {
  // 単語の中の _ は強調にしない。前後が英字の ** は強調にする
  assert.deepEqual(classTexts('snake_case_name', decorate('snake_case_name'), 'cm-md-em'), []);
  assert.deepEqual(classTexts('a**b**c', decorate('a**b**c'), 'cm-md-strong'), ['b']);
  // 外側が英字で内側が約物のときは、CommonMark どおり強調にしない
  assert.deepEqual(classTexts('a**"b"**c', decorate('a**"b"**c'), 'cm-md-strong'), []);
});

test('「##」だけの行は見出しの見た目にせず、「## 」から見出しにする', () => {
  for (const doc of ['##', 'text\n\n##']) {
    const decos = decorate(doc, doc.length);
    assert.ok(!decos.some((d) => d.kind === 'class' && d.cls.includes('cm-md-heading')), doc);
    assert.deepEqual(hiddenTexts(doc, decos), [], doc);
  }
  for (const doc of ['## ', '## 見出し']) {
    const decos = decorate(doc, doc.length);
    assert.ok(decos.some((d) => d.kind === 'class' && d.cls.includes('cm-md-h2')), doc);
  }
});

test('参照リンクは、文書の中に定義があるときだけリンクにする', () => {
  // 定義がなければ CommonMark でもただの文字。記号も隠さない
  let doc = '[foo] の文';
  let decos = decorate(doc, doc.length);
  assert.deepEqual(classTexts(doc, decos, 'cm-md-link'), []);
  assert.deepEqual(hiddenTexts(doc, decos), []);
  // 定義があればリンクにする。ラベルは大文字と小文字、空白の違いを無視して比べる
  doc = '[foo] と [Text][ B  ar ] の文\n\n[FOO]: https://x.example\n[b ar]: <https://y.example>';
  decos = decorate(doc, doc.length);
  assert.deepEqual(classTexts(doc, decos, 'cm-md-link'), ['foo', 'Text']);
  assert.deepEqual(hiddenTexts(doc, decos), ['[', ']', '[', '][ B  ar ]']);
  assert.equal(decos.find((d) => d.cls === 'cm-md-link' && doc.slice(d.from, d.to) === 'Text').attributes['data-href'], 'https://y.example');
  // 定義のない [ ] の中の強調はそのまま描く
  doc = '[**x**] の文';
  assert.deepEqual(classTexts(doc, decorate(doc, doc.length), 'cm-md-strong'), ['x']);
});

test('見出しの「#」の後ろの空白は、文字があってもなくても同じ並びにする', () => {
  // 空白を広く描いて行の余白を取るので、並びを分ける印は付けない
  for (const doc of ['## 見出し', '## ']) {
    const decos = decorate(doc, doc.length);
    assert.deepEqual(classTexts(doc, decos, 'cm-md-heading-space'), [' '], doc);
    assert.ok(!decos.some((d) => d.kind === 'class' && /-pad\b|space-shown/.test(d.cls)), doc);
  }
});

test('tableAt: 引用・リスト・字下げの中の表も、行頭の位置から見つける', () => {
  for (const doc of ['|a|b|\n|-|-|\n|1|2|', '  |a|b|\n  |-|-|\n  |1|2|', '> |a|b|\n> |-|-|\n> |1|2|', '- |a|b|\n  |-|-|\n  |1|2|']) {
    const state = parsedState({ doc, extensions: [markdownSupport()] });
    const table = tableAt(state, 0);
    assert.ok(table, doc);
    assert.deepEqual([table.from, table.to], [0, doc.length], doc);
  }
});

test('表のセルの末尾（| の直前）のカーソルは、前の文字の側に描く', () => {
  const doc = '| a | b |\n| --- | --- |\n| c | d |\n\nx | y\n';
  const state = parsedState({ doc, extensions: [markdownSupport(), tableCells()] });
  const at = (pos) => state.update({ selection: EditorSelection.cursor(pos) }).state.selection.main;
  // セル「a」の末尾
  assert.equal(at(doc.indexOf('| b')).assoc, -1);
  // 行末の | の直前（セル「b」の末尾）
  assert.equal(at(doc.indexOf('b |') + 2).assoc, -1);
  // セルの先頭（| の直後）と、表の外の | の直前は変えない
  assert.equal(at(1).assoc, 0);
  assert.equal(at(doc.indexOf('| y')).assoc, 0);
});

test('表のセルの中身の先頭の Backspace と末尾の Delete は、隣の | を消す', () => {
  const doc = '| a | b |\n|---|---|\n| x | y | z |\n';
  const row = doc.indexOf('| x');
  /** row からの位置 at にカーソルを置き、1 文字消す（backward なら Backspace） */
  const del = (at, backward) => {
    const state = parsedState({ doc, selection: EditorSelection.cursor(row + at), extensions: [markdownSupport(), tableCells()] });
    const pos = row + at;
    const change = backward ? { from: pos - 1, to: pos } : { from: pos, to: pos + 1 };
    return state.update({ changes: change, userEvent: backward ? 'delete.backward' : 'delete.forward' }).state.doc.toString().split('\n')[2];
  };
  assert.equal(del(10, true), '| x | y  z |');
  assert.equal(del(2, true), ' x | y | z |');
  assert.equal(del(11, false), '| x | y | z ');
  assert.equal(del(3, false), '| x  y | z |');
  // 中身の途中では、これまでどおりセルの中の文字を消す
  assert.equal(del(11, true), '| x | y |  |');
  // 外側の | がない行の先頭の Backspace では、改行を消さない
  const bare = 'a | b\n---|---\nx | y\n';
  const at = bare.indexOf('x | y');
  const state = parsedState({ doc: bare, selection: EditorSelection.cursor(at), extensions: [markdownSupport(), tableCells()] });
  assert.equal(state.update({ changes: { from: at - 1, to: at }, userEvent: 'delete.backward' }).state.doc.toString(), bare);
  // カーソルの前後にまたがる削除（行の削除など）では、| を消さない
  const spanState = parsedState({ doc, selection: EditorSelection.cursor(row + 3), extensions: [markdownSupport(), tableCells()] });
  const spanned = spanState.update({ changes: { from: row + 2, to: row + 4 }, userEvent: 'delete' }).state.doc.toString().split('\n')[2];
  assert.ok(spanned.split('|').length === 5, spanned);
});
