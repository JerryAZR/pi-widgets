/**
 * Headless smoke test for the select dialog state machine.
 *
 * Loads library source through jiti (the same loader pi uses for extensions),
 * stubs the keybindings manager, and drives real input bytes through the
 * component. Run: npm test
 */
const path = require("node:path");

function findJiti() {
  // Direct filesystem path first: package "exports" maps block deep require
  // paths like "pi-coding-agent/node_modules/jiti" even though the dir exists.
  const nested = path.join(
    __dirname,
    "..",
    "node_modules",
    "@earendil-works",
    "pi-coding-agent",
    "node_modules",
    "jiti",
  );
  for (const candidate of [nested, "jiti"]) {
    try {
      return require(candidate);
    } catch {
      /* try next */
    }
  }
  throw new Error("jiti not found (needed to load TS sources like pi does)");
}

const { createJiti } = findJiti();
const jiti = createJiti(path.join(__dirname, "..", "package.json"));

(async () => {
  const pac = await jiti.import("@earendil-works/pi-coding-agent");
  pac.initTheme("dark"); // keyHint() needs the host-initialized global theme
  const { SelectDialog } = await jiti.import("./src/select.ts");

  const theme = { fg: (_c, t) => t, bg: (_c, t) => t, bold: (t) => t };
  const kb = {
    matches: (data, id) =>
      (id === "tui.select.cancel" && data === "\x1b") ||
      (id === "tui.input.tab" && data === "\t") ||
      (id === "tui.input.submit" && data === "\r") ||
      (id === "tui.select.confirm" && data === "\r"),
  };
  const tui = { requestRender() {} };

  function make(items, opts = {}) {
    let result;
    const dialog = new SelectDialog({
      title: "Test",
      items,
      theme,
      keybindings: kb,
      tui,
      annotate: opts.annotate ?? true,
      done: (r) => {
        result = r;
      },
    });
    return { dialog, getResult: () => result };
  }

  const items = [
    { value: "prod", label: "Production", description: "real traffic" },
    { value: "staging", label: "Staging" },
  ];

  const assert = (label, actual, expected) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
      console.error(`FAIL ${label}: ${a} !== ${e}`);
      process.exit(1);
    }
    console.log(`ok ${label}`);
  };

  // renders in list mode
  let g = make(items);
  if (g.dialog.render(80).length === 0) throw new Error("render produced no lines");
  console.log("ok 1 renders in list mode");

  // tab -> annotate -> type -> enter
  g = make(items);
  g.dialog.handleInput("\t");
  for (const ch of "keep db") g.dialog.handleInput(ch);
  g.dialog.handleInput("\r");
  assert("2 annotate submit", g.getResult(), { kind: "choice", value: "prod", index: 0, annotation: "keep db" });

  // enter in list mode -> plain choice, no annotation field
  g = make(items, { annotate: false });
  g.dialog.handleInput("\r");
  assert("3 list enter", g.getResult(), { kind: "choice", value: "prod", index: 0 });

  // esc in list mode -> cancel
  g = make(items, { annotate: false });
  g.dialog.handleInput("\x1b");
  assert("4 esc cancel", g.getResult(), { kind: "cancel" });

  // esc in annotate -> back to list (still open), esc again -> cancel
  g = make(items);
  g.dialog.handleInput("\t");
  g.dialog.handleInput("\x1b");
  assert("5a esc in annotate keeps dialog open", g.getResult(), undefined);
  g.dialog.handleInput("\x1b");
  assert("5b esc in list cancels", g.getResult(), { kind: "cancel" });

  // empty annotation -> plain choice without the field
  g = make(items);
  g.dialog.handleInput("\t");
  g.dialog.handleInput("\r");
  assert("6 empty note omits field", g.getResult(), { kind: "choice", value: "prod", index: 0 });

  // duplicate values -> index disambiguates the exact row
  const dupes = [
    { value: "same", label: "First" },
    { value: "same", label: "Second" },
  ];
  g = make(dupes, { annotate: false });
  g.dialog.handleInput("\x1b[B"); // down arrow
  g.dialog.handleInput("\r");
  assert("8 duplicate values", g.getResult(), { kind: "choice", value: "same", index: 1 });

  // number key selects directly in list mode
  const three = [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
    { value: "c", label: "C" },
  ];
  g = make(three);
  g.dialog.handleInput("3");
  assert("9 number key", g.getResult(), { kind: "choice", value: "c", index: 2 });

  // digit typed in annotate mode is text, never a selection
  g = make(three);
  g.dialog.handleInput("\t");
  g.dialog.handleInput("1");
  g.dialog.handleInput("2");
  g.dialog.handleInput("\r");
  assert("10 digit in note is text", g.getResult(), {
    kind: "choice",
    value: "a",
    index: 0,
    annotation: "12",
  });

  // --- multiSelect ---
  const { MultiSelectDialog } = await jiti.import("./src/multi-select.ts");

  function makeMulti(items, opts = {}) {
    let result;
    const dialog = new MultiSelectDialog({
      title: "Test",
      items,
      theme,
      keybindings: kb,
      tui,
      annotate: opts.annotate,
      initialValues: opts.initialValues,
      done: (r) => {
        result = r;
      },
    });
    return { dialog, getResult: () => result };
  }

  // rows render numbered (1-based); the note row is deliberately unnumbered
  const numbered = makeMulti(items);
  const rendered = numbered.dialog.render(80).join("\n");
  if (!rendered.includes("1.") || !rendered.includes("2.") || !rendered.includes("Add note")) {
    console.error("FAIL numbered rows:", JSON.stringify(rendered));
    process.exit(1);
  }
  if (rendered.includes("3.")) {
    console.error("FAIL note row must not be numbered:", JSON.stringify(rendered));
    process.exit(1);
  }
  console.log("ok rows are numbered, note row unnumbered");

  // caret renders only while the note input is focused
  const caret = makeMulti(items);
  caret.dialog.focused = true; // the TUI host focuses the component (setFocus)
  caret.dialog.handleInput("\x1b[B");
  caret.dialog.handleInput("\x1b[B"); // -> note row
  caret.dialog.handleInput(" "); // on, focused
  caret.dialog.handleInput("x");
  const focusedOut = caret.dialog.render(80).join("\n");
  if (!focusedOut.includes("\x1b[7m")) {
    console.error("FAIL focused note should show caret:", JSON.stringify(focusedOut));
    process.exit(1);
  }
  console.log("ok focused note shows caret");
  caret.dialog.handleInput("\x1b[A"); // exit note (cursor: note row -> last item)
  const unfocusedOut = caret.dialog.render(80).join("\n");
  if (unfocusedOut.includes("\x1b[7m")) {
    console.error("FAIL unfocused note must not show caret:", JSON.stringify(unfocusedOut));
    process.exit(1);
  }
  if (!unfocusedOut.includes("> x")) {
    console.error("FAIL unfocused note text should stay visible:", JSON.stringify(unfocusedOut));
    process.exit(1);
  }
  console.log("ok unfocused note hides caret, keeps text");

  // space toggles cursor row; submit returns both selections in order
  let m = makeMulti(items);
  m.dialog.handleInput(" ");
  m.dialog.handleInput("\x1b[B");
  m.dialog.handleInput(" ");
  m.dialog.handleInput("\r");
  assert("11 multi space toggles", m.getResult(), {
    kind: "choice",
    values: ["prod", "staging"],
    indexes: [0, 1],
  });

  // number keys toggle
  m = makeMulti(items);
  m.dialog.handleInput("2");
  m.dialog.handleInput("\r");
  assert("12 multi digit toggle", m.getResult(), {
    kind: "choice",
    values: ["staging"],
    indexes: [1],
  });

  // none selected + note -> guidance/correction outcome
  m = makeMulti(items);
  m.dialog.handleInput("\t");
  m.dialog.handleInput("focus api");
  m.dialog.handleInput("\r");
  assert("13 multi none + note", m.getResult(), {
    kind: "choice",
    values: [],
    indexes: [],
    annotation: "focus api",
  });

  // toggle off -> empty selection without annotation field
  m = makeMulti(items);
  m.dialog.handleInput(" ");
  m.dialog.handleInput(" ");
  m.dialog.handleInput("\r");
  assert("14 multi toggle off", m.getResult(), { kind: "choice", values: [], indexes: [] });

  // esc cancels
  m = makeMulti(items);
  m.dialog.handleInput("\x1b");
  assert("15 multi esc cancel", m.getResult(), { kind: "cancel" });

  // --- arrow exits note and keeps navigating (both widgets) ---

  // multi: type note -> Down exits note AND moves cursor -> toggle row 1 ->
  // Tab back (draft preserved) -> Enter submits note + selection together
  m = makeMulti(items);
  m.dialog.handleInput("\t");
  m.dialog.handleInput("x");
  m.dialog.handleInput("\x1b[B"); // down: exits note, cursor 0 -> 1
  m.dialog.handleInput(" "); // toggle row 1
  m.dialog.handleInput("\t"); // back into note; draft must survive
  m.dialog.handleInput("\r"); // submit from note
  assert("16 multi arrow-exit round trip", m.getResult(), {
    kind: "choice",
    values: ["staging"],
    indexes: [1],
    annotation: "x",
  });

  // single-select: Down in annotate exits and moves cursor; Enter in list
  // picks the moved-to row. The note was scoped to the entry highlighted when
  // typing ("note on '<label>'"), so it does not follow the cursor.
  g = make(items);
  g.dialog.handleInput("\t");
  g.dialog.handleInput("x");
  g.dialog.handleInput("\x1b[B"); // exits note, cursor -> 1
  g.dialog.handleInput("\r"); // list-mode enter
  assert("17 select arrow-exit then enter", g.getResult(), {
    kind: "choice",
    value: "staging",
    index: 1,
  });

  // --- the note is a toggleable row ---

  // multi: navigate to the note row, toggle on, type; discard via toggle-off
  m = makeMulti(items);
  m.dialog.handleInput("\x1b[B"); // -> staging
  m.dialog.handleInput("\x1b[B"); // -> note row
  m.dialog.handleInput(" "); // on: input focuses
  m.dialog.handleInput("hi");
  m.dialog.handleInput("\x1b[B"); // exit note (cursor clamps at note row)
  m.dialog.handleInput(" "); // off: discards text entirely
  m.dialog.handleInput("\r");
  assert("18 multi note toggle-off discards", m.getResult(), {
    kind: "choice",
    values: [],
    indexes: [],
  });

  console.log("\nall smoke tests passed");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
