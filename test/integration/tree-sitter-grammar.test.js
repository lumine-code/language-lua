const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Point } = require("lumine");

const highlightsPath = path.join(__dirname, "../..", "grammars", "lua-highlights.scm");

// Asserts the scopes the grammar actually produces, using the fixture beside
// this file. `runGrammarTests` reads `<- scope` and `^ scope` assertions out of
// the fixture's own comments, so the fixture is the readable spec.
//
// A fixture whose assertions never run still reports green, so break one
// expected scope and confirm this fails before trusting it.

describe("Lua Tree-sitter grammar", () => {
  let editor;
  let languageMode;

  beforeEach(async () => {
    await lumine.packages.activatePackage("language-lua");
  });

  afterEach(() => editor?.destroy());

  async function setUp(text) {
    editor = await lumine.workspace.open("structural-highlights.lua");
    editor.setText(text);
    languageMode = editor.getBuffer().languageMode;
    await languageMode.ready;
  }

  function scopesAt(row, text, occurrence = 0) {
    const line = editor.lineTextForBufferRow(row);
    let column = -1;
    for (let i = 0; i <= occurrence; i++) column = line.indexOf(text, column + 1);
    assert.notEqual(column, -1);
    return editor.scopeDescriptorForBufferPosition([row, column]).getScopesArray();
  }

  async function rawCaptures(startRow, endRow) {
    const options =
      startRow == null
        ? undefined
        : {
            startPosition: new Point(startRow, 0),
            endPosition: new Point(endRow, 0),
          };
    const query = await editor.getGrammar().getQuery("highlightsQuery");
    return query.captures(editor.languageMode.tree.rootNode, options);
  }

  it("tokenizes the fixture", async () => {
    await runGrammarTests(path.join(__dirname, "../../spec/fixtures", "sample.lua"), /--/);
  });

  it("keeps unbounded containers leaf-rooted and trims line endings", () => {
    const query = fs.readFileSync(highlightsPath, "utf8");

    assert.doesNotMatch(query, /\((?:arguments|parameters|table_constructor)\s*\n\s*"/);
    assert.doesNotMatch(query, /\(variable_list\s*\n\s*\(attribute/);
    assert.ok(query.includes("(#is? test.childOfType arguments)"));
    assert.ok(query.includes("(#is? test.childOfType parameters)"));
    assert.ok(query.includes("(#is? test.childOfType table_constructor)"));
    assert.ok(query.includes("((identifier) @variable.parameter.lua"));
    assert.equal(query.match(/adjust\.endBeforeFirstMatchOf "\\\\r\?\$"/g)?.length, 2);
  });

  it("preserves parameter, call, table, function-field, builtin, and EOL scopes", async () => {
    await setUp(`#!/usr/bin/env lua\r
-- generated\r
function run(first, second)
  local handlers = {execute = function() end}
  print(first)
  wrapper(print)
  return invoke({first, second})
end`);

    assert.ok(scopesAt(0, "#!").includes("keyword.control.directive.lua"));
    assert.ok(scopesAt(1, "--").includes("comment.line.double-dash.lua"));
    assert.ok(
      scopesAt(2, "(").includes("punctuation.definition.parameters.begin.bracket.round.lua"),
    );
    assert.ok(scopesAt(2, "first").includes("variable.parameter.lua"));
    assert.ok(scopesAt(2, ")").includes("punctuation.definition.parameters.end.bracket.round.lua"));
    assert.ok(scopesAt(3, "{").includes("punctuation.definition.table.begin.bracket.curly.lua"));
    assert.ok(scopesAt(3, "execute").includes("entity.name.function.lua"));
    assert.ok(scopesAt(3, "}").includes("punctuation.definition.table.end.bracket.curly.lua"));
    assert.ok(scopesAt(4, "print").includes("support.function.builtin.lua"));
    assert.ok(!scopesAt(5, "print").includes("support.function.builtin.lua"));
    assert.ok(
      scopesAt(6, "(").includes("punctuation.definition.arguments.begin.bracket.round.lua"),
    );
    assert.ok(scopesAt(6, ")").includes("punctuation.definition.arguments.end.bracket.round.lua"));
    assert.ok(!scopesAt(2, "function").includes("comment.line.double-dash.lua"));
  });

  it("keeps leaf-rooted captures viewport-local", async () => {
    await setUp(`function run(
  first,
  second
)
  local values = {
    first,
    second
  }
  return invoke(
    first,
    second
  )
end`);

    const parameterCaptures = (await rawCaptures(2, 4)).filter(
      (capture) =>
        capture.name === "variable.parameter.lua" ||
        capture.name.startsWith("punctuation.definition.parameters."),
    );
    assert.deepEqual(
      parameterCaptures.map((capture) => capture.node.startPosition.row),
      [2, 3],
    );
    assert.equal(
      parameterCaptures.every((capture) => capture.node.startPosition.row >= 2),
      true,
    );

    const tableCaptures = (await rawCaptures(6, 8)).filter((capture) =>
      capture.name.startsWith("punctuation.definition.table."),
    );
    assert.deepEqual(
      tableCaptures.map((capture) => capture.node.startPosition.row),
      [7],
    );
    assert.equal(
      tableCaptures.every((capture) => capture.node.startPosition.row >= 6),
      true,
    );

    const argumentCaptures = (await rawCaptures(10, 12)).filter((capture) =>
      capture.name.startsWith("punctuation.definition.arguments."),
    );
    assert.deepEqual(
      argumentCaptures.map((capture) => capture.node.startPosition.row),
      [11],
    );
    assert.equal(
      argumentCaptures.every((capture) => capture.node.startPosition.row >= 10),
      true,
    );
  });

  it("bounds raw work inside a 6000-row table parent", async () => {
    const lines = ["local value = {"];
    for (let i = 0; i < 6000; i++) lines.push(`  key_${i} = value_${i},`);
    lines.push("}");
    await setUp(lines.join("\r\n"));

    const tileCaptures = await rawCaptures(2998, 3004);
    assert.ok(tileCaptures.length <= 64);
    assert.equal(
      tileCaptures
        .filter((capture) => capture.name.startsWith("punctuation.definition.table."))
        .every(
          (capture) =>
            capture.node.startPosition.row >= 2998 && capture.node.startPosition.row < 3004,
        ),
      true,
    );
  });

  it("keeps attributes local inside a 6000-name variable list", async () => {
    const lines = Array.from({ length: 6000 }, (_, index) => {
      const prefix = index === 0 ? "local " : "  ";
      const suffix = index === 5999 ? "" : ",";
      return `${prefix}value_${index} <const>${suffix}`;
    });
    lines.push("= nil");
    await setUp(lines.join("\r\n"));
    assert.equal(editor.languageMode.tree.rootNode.hasError, false);

    assert.ok(
      scopesAt(0, "<").includes("punctuation.definition.attribute.begin.bracket.angle.lua"),
    );
    assert.ok(scopesAt(0, "const").includes("entity.other.attribute-name.lua"));
    assert.ok(scopesAt(0, ">").includes("punctuation.definition.attribute.end.bracket.angle.lua"));

    const startRow = 2998;
    const endRow = startRow + 6;
    const captures = await rawCaptures(startRow, endRow);
    assert.ok(captures.length <= 72);
    assert.equal(
      captures
        .filter(({ name }) =>
          [
            "punctuation.definition.attribute.begin.bracket.angle.lua",
            "entity.other.attribute-name.lua",
            "punctuation.definition.attribute.end.bracket.angle.lua",
          ].includes(name),
        )
        .every(({ node }) => node.startPosition.row >= startRow && node.startPosition.row < endRow),
      true,
    );
  });
});
