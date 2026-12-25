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
  // Extension-loader compatibility: pi virtualizes only bare @earendil-works/*
  // module IDs; source must not deep-import package subpaths like pi-tui/dist/layout.js.
  {
    const fs = require("node:fs");
    const root = path.join(__dirname, "..");
    const files = [];
    for (const dir of ["src", "examples"]) {
      const walk = (relative) => {
        for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
          const child = path.join(relative, entry.name);
          if (entry.isDirectory()) walk(child);
          else if (entry.name.endsWith(".ts")) files.push(child);
        }
      };
      walk(dir);
    }
    const deepImport = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']@earendil-works\/[^"']+\/[^"']+["']/;
    for (const file of files) {
      const source = fs.readFileSync(path.join(root, file), "utf8");
      if (deepImport.test(source)) {
        console.error(`FAIL ${file} deep-imports a pi virtual package subpath`);
        process.exit(1);
      }
    }
    console.log("ok source avoids pi virtual-package deep imports");
  }

  const pac = await jiti.import("@earendil-works/pi-coding-agent");
  pac.initTheme("dark"); // keyHint() needs the host-initialized global theme
  const { SelectDialog } = await jiti.import("./src/select.ts");

  const theme = {
    fg: (_c, t) => t,
    bg: (_c, t) => t,
    bold: (t) => t,
    italic: (t) => t,
    underline: (t) => t,
    strikethrough: (t) => t,
  };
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
  if (!focusedOut.includes("\x1b_pi:fc\x07")) {
    console.error("FAIL focused note should show caret:", JSON.stringify(focusedOut));
    process.exit(1);
  }
  console.log("ok focused note shows caret");
  caret.dialog.handleInput("\x1b[A"); // exit note (cursor: note row -> last item)
  const unfocusedOut = caret.dialog.render(80).join("\n");
  if (unfocusedOut.includes("\x1b_pi:fc\x07") || unfocusedOut.includes("\x1b_pi:c\x07")) {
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

  // --- LiveLog ---
  const { LiveLog } = await jiti.import("./src/live-log.ts");
  {
    const log = new LiveLog({ theme, visibleLines: 3, bufferLines: 5 });
    for (let i = 1; i <= 10; i++) log.push(`line ${i}`);
    if (log.lineCount !== 5 || log.droppedCount !== 5) {
      console.error("FAIL ring buffer bounds:", log.lineCount, log.droppedCount);
      process.exit(1);
    }
    let out = log.render(40);
    if (out.length !== 3 || !out[2].includes("line 10") || !out[0].includes("line 8")) {
      console.error("FAIL follow shows tail:", JSON.stringify(out));
      process.exit(1);
    }
    log.scrollBy(-1); // break follow
    out = log.render(40);
    if (log.follow || !out[2].includes("line 9") || !out[0].includes("line 7")) {
      console.error("FAIL scroll-up breaks follow:", JSON.stringify(out));
      process.exit(1);
    }
    log.scrollBy(-99); // to top of buffer
    out = log.render(40);
    if (log.follow || !out[0].includes("+5 earlier lines")) {
      console.error("FAIL dropped-lines marker:", JSON.stringify(out));
      process.exit(1);
    }
    log.scrollBy(99); // back to bottom
    if (!log.follow || !log.render(40)[2].includes("line 10")) {
      console.error("FAIL bottom re-enables follow");
      process.exit(1);
    }
    const pad = new LiveLog({ theme, visibleLines: 4 });
    pad.push("only one line");
    if (pad.render(40).length !== 4) {
      console.error("FAIL height stays fixed via padding");
      process.exit(1);
    }
    console.log("ok LiveLog follow/break/marker/padding");
  }

  // --- StreamCard ---
  const { StreamCard } = await jiti.import("./src/stream-card.ts");
  {
    const card = new StreamCard({
      title: "demo_agent",
      theme,
      visibleLines: 2,
      detail: () => "turn 3",
    });
    card.setActivity("reading src/auth.ts");
    card.push("read src/auth.ts");
    card.push("84 lines");
    card.setExpanded(true);
    let out = card.render(60);
    if (out.length !== 4) {
      console.error("FAIL running height = header + activity + window:", out.length);
      process.exit(1);
    }
    if (!/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(out[0]) || !out[0].includes("demo_agent") || !out[0].includes("turn 3")) {
      console.error("FAIL running header:", JSON.stringify(out[0]));
      process.exit(1);
    }
    if (!out[1].includes("reading src/auth.ts") || !out[2].includes("read src/auth.ts")) {
      console.error("FAIL activity + tail:", JSON.stringify(out));
      process.exit(1);
    }
    card.setExpanded(false);
    out = card.render(60);
    if (out.length !== 2 || !out[1].includes("reading src/auth.ts")) {
      console.error("FAIL collapsed running card = header + activity:", JSON.stringify(out));
      process.exit(1);
    }
    card.setExpanded(true);
    card.finish({ markdown: "## Summary\n\n- done", detail: "done · 2 turns" });
    out = card.render(60);
    if (!out[0].includes("✓") || !out[0].includes("done · 2 turns")) {
      console.error("FAIL finished header:", JSON.stringify(out[0]));
      process.exit(1);
    }
    if (!out.join("\n").includes("Summary") || out.some((l) => l.includes("84 lines"))) {
      console.error("FAIL final markdown replaces tail:", JSON.stringify(out));
      process.exit(1);
    }
    card.setExpanded(false);
    out = card.render(60);
    if (out.length !== 2 || !out[1].includes("Summary")) {
      console.error("FAIL collapsed final = preview line:", JSON.stringify(out));
      process.exit(1);
    }
    // replay-from-details: fresh card + immediate finish renders the same final state
    const replay = new StreamCard({ title: "demo_agent", theme });
    replay.setExpanded(false);
    replay.finish({ markdown: "## Summary\n\n- done", detail: "done · 2 turns" });
    if (replay.render(60).join("\n") !== out.join("\n")) {
      console.error("FAIL replay card must match finished card");
      process.exit(1);
    }
    // error glyph
    const err = new StreamCard({ title: "x", theme });
    err.finish({ status: "error" });
    if (!err.render(40)[0].includes("✗")) {
      console.error("FAIL error glyph");
      process.exit(1);
    }
    console.log("ok StreamCard live/collapsed/final/replay/glyphs");
  }

  // --- SessionViewer ---
  const { SessionViewer } = await jiti.import("./src/session-viewer.ts");
  {
    // Real pi-ai/coding-agent shapes: string user content, images, SDK tool
    // call field names, non-model roles, and unknown future blocks.
    const messages = [
      { role: "user", content: "summarize auth" },
      { role: "user", content: [{ type: "image", data: "aW1n", mimeType: "image/png" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hmm" },
          { type: "text", text: "Checking **auth** now." },
          { type: "mystery", value: 1 },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc1", name: "read", arguments: { path: "src/auth.ts" } }],
      },
      {
        role: "toolResult",
        toolCallId: "tc1",
        toolName: "read",
        content: [
          { type: "text", text: "42 lines" },
          { type: "image", data: "aW1n", mimeType: "image/png" },
        ],
        isError: false,
      },
      { role: "custom", customType: "custom.type", content: "custom body", display: true },
      { role: "custom", customType: "hidden", content: "secret context", display: false },
      { role: "assistant", content: [], stopReason: "error", errorMessage: "provider failed" },
      { role: "assistant", content: [], stopReason: "aborted" },
      { role: "assistant", content: [{ type: "toolCall", id: "tc2", name: "write", arguments: { content: "a\nb" } }] },
      { role: "compactionSummary", summary: "older context" },
      { role: "branchSummary", summary: "other branch" },
      { role: "bashExecution", command: "git status", output: "clean" },
      { role: "bashExecution", command: "printf\nx", output: "x" },
      { role: "futureRole", content: [{ type: "newBlock" }] },
    ];
    const listeners = new Set();
    const source = {
      messages,
      subscribe(l) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    };
    let renders = 0;
    let closed = false;
    const sent = [];
    const observedErrors = [];
    let stopped = false;
    const terminal = { rows: 50 };
    const tui = { terminal, requestRender: () => renders++ };
    const makeViewer = (bodyLines = 30, withTui = true, overrides = {}) =>
      new SessionViewer({
        title: "T",
        source,
        theme,
        keybindings: kb,
        ...(withTui ? { tui } : {}),
        subtitle: () => "task metadata",
        status: () => "running",
        done: () => {
          closed = true;
        },
        onSend: async (m) => {
          sent.push(m);
        },
        onStop: async () => {
          stopped = true;
        },
        onError: (e) => observedErrors.push(e),
        maxBodyLines: bodyLines,
        ...overrides,
      });
    const ptui = await jiti.import("@earendil-works/pi-tui");
    let v = makeViewer();
    v.focused = true;
    // Tall enough to inspect the full polished transcript at once.
    terminal.rows = 200;
    const padded = v.render(70);
    const full = padded.join("\n");
    for (const needle of [
      "summarize auth",
      "[image image/png]",
      "Thinking...",
      "Checking auth now.",
      "read",
      "path=src/auth.ts",
      "unsupported assistant content: mystery",
      "42 lines",
      "custom.type",
      "custom body",
      "compaction",
      "older context",
      "branch summary",
      "other branch",
      "error: provider failed",
      "aborted",
      "write",
      "content=a ⏎ b",
      "… running",
      "git status",
      "clean",
      "printf ⏎ x",
      "futureRole",
      "unsupported newBlock content",
      "running",
      "task metadata",
    ]) {
      if (!full.includes(needle)) {
        console.error(`FAIL viewer missing ${JSON.stringify(needle)}:`, JSON.stringify(full));
        process.exit(1);
      }
    }
    if (full.includes("secret context")) {
      console.error("FAIL display:false custom message should be hidden");
      process.exit(1);
    }
    if (!full.includes("42 lines") || (full.match(/42 lines/g) || []).length !== 1) {
      console.error("FAIL matched toolResult should render once inside its tool block");
      process.exit(1);
    }
    if (padded.some((l) => /[\r\n]/.test(l))) {
      console.error("FAIL rendered rows must never contain embedded newlines");
      process.exit(1);
    }
    const stripAnsi = (line) => line.replace(/\x1b\[[0-9;]*m/g, "");
    const headerTop = stripAnsi(padded[0]);
    const headerSubtitle = stripAnsi(padded[1]);
    const headerBottom = stripAnsi(padded[2]);
    if (!headerTop.startsWith("╭─ ") || !headerTop.includes("T — running") || !headerTop.endsWith("╮") ||
        !headerSubtitle.startsWith("│ ") || !headerSubtitle.includes("task metadata") || !headerSubtitle.endsWith("│") ||
        !/^╰─+╯$/.test(headerBottom)) {
      console.error("FAIL header should be boxed separately from transcript:", JSON.stringify(padded.slice(0, 5)));
      process.exit(1);
    }
    if (padded.length !== 200 || padded.some((l) => ptui.visibleWidth(l) !== 70)) {
      console.error("FAIL full-viewport exact height/opacity:", padded.length, padded.map(ptui.visibleWidth));
      process.exit(1);
    }
    if (padded.slice(3, -1).some((l) => l.startsWith("┌") || l.startsWith("└") || l.startsWith("│ ")) ||
        !padded.at(-1).startsWith(" ")) {
      console.error("FAIL transcript should stay unboxed and hints left-padded");
      process.exit(1);
    }
    terminal.rows = 50;
    const fifty = v.render(70);
    if (fifty.length !== 50 || fifty.some((l) => ptui.visibleWidth(l) !== 70)) {
      console.error("FAIL 50-row viewport exactness:", fifty.length, fifty.map(ptui.visibleWidth));
      process.exit(1);
    }
    terminal.rows = 12;
    const short = v.render(50);
    if (short.length !== 12 || short.some((l) => ptui.visibleWidth(l) !== 50) ||
        !short.at(-1).includes("esc") || !short[0].startsWith("╭")) {
      console.error("FAIL resized short viewport/footer:", JSON.stringify(short));
      process.exit(1);
    }
    terminal.rows = 1;
    const oneRow = v.render(50);
    terminal.rows = 2;
    const twoRows = v.render(50);
    if (oneRow.length !== 1 || twoRows.length !== 2 ||
        [...oneRow, ...twoRows].some((l) => ptui.visibleWidth(l) !== 50) ||
        !oneRow[0].includes("esc") || !twoRows[1].includes("esc") ||
        !twoRows[0].startsWith("╭")) {
      console.error("FAIL tiny viewport exactness", oneRow, twoRows);
      process.exit(1);
    }
    for (const rows of [3, 4, 5]) {
      const tiny = new SessionViewer({
        title: "tiny",
        source: { messages: [], subscribe: () => () => {} },
        theme,
        keybindings: kb,
        tui: { terminal: { rows }, requestRender() {} },
        done() {},
        onSend() {},
      });
      const tinyLines = tiny.render(80);
      if (tinyLines.length !== rows || tinyLines.some((l) => ptui.visibleWidth(l) !== 80) ||
          !tinyLines[0].startsWith("╭") || !tinyLines.at(-1).includes("esc")) {
        console.error(`FAIL tiny viewport rows=${rows}:`, JSON.stringify(tinyLines));
        process.exit(1);
      }
      tiny.dispose();
    }
    terminal.rows = 50;
    console.log("ok SessionViewer SDK messages + opaque full viewport/resize/footer");

    // Follow-tail, break on scroll, End restoration, and shrinking-transcript clamp.
    const sv = makeViewer(4, false, { onSend: undefined, onStop: undefined });
    const tailWindow = sv.render(70).join("\n");
    sv.handleInput("\x1b[A");
    if (sv.render(70).join("\n") === tailWindow) {
      console.error("FAIL scroll-up should move the window");
      process.exit(1);
    }
    sv.handleInput("\x1b[F");
    if (sv.render(70).join("\n") !== tailWindow) {
      console.error("FAIL End should restore the tail window");
      process.exit(1);
    }
    sv.handleInput("\x1b[H");
    messages.splice(1);
    const clamped = sv.render(70).join("\n");
    if (!clamped.includes("summarize auth")) {
      console.error("FAIL transcript shrink should clamp offset", clamped);
      process.exit(1);
    }
    messages.push(...[
      { role: "assistant", content: [{ type: "text", text: "stream" }] },
    ]);
    const tail = messages.at(-1);
    tail.content[0].text += "ing now";
    const streamed = sv.render(70).join("\n");
    if (!streamed.includes("streaming now")) {
      console.error("FAIL streaming tail refresh", streamed);
      process.exit(1);
    }
    sv.dispose();

    // The composer is always live: plain x is text, Enter sends, Ctrl+X stops.
    v.dispose();
    v = makeViewer();
    v.focused = true;
    v.handleInput("x");
    v.handleInput("hi there");
    v.handleInput("\r");
    await new Promise((resolve) => setImmediate(resolve));
    if (sent.join(",") !== "xhi there" || stopped !== false) {
      console.error("FAIL direct composer send:", sent, stopped);
      process.exit(1);
    }
    v.handleInput("\x18");
    await new Promise((resolve) => setImmediate(resolve));
    if (!stopped) {
      console.error("FAIL Ctrl+X should call onStop");
      process.exit(1);
    }
    console.log("ok SessionViewer direct composer + async send/stop");

    // Home/End move the composer cursor when the composer is focused,
    // matching pi's editor behavior instead of scrolling the transcript.
    sent.length = 0;
    v.dispose();
    v = makeViewer();
    v.focused = true;
    v.handleInput("ab");
    v.handleInput("\x1b[H"); // Home -> start of composer text
    v.handleInput("X");
    v.handleInput("\x1b[F"); // End -> end of composer text
    v.handleInput("Y");
    v.handleInput("\r");
    await new Promise((resolve) => setImmediate(resolve));
    if (sent[0] !== "XabY") {
      console.error("FAIL composer Home/End editing:", JSON.stringify(sent[0]));
      process.exit(1);
    }
    console.log("ok SessionViewer composer Home/End edit text");

    // The composer is a multiline pi-tui Editor: newline inserts without
    // submitting, and Enter submits the joined lines.
    sent.length = 0;
    v.dispose();
    v = makeViewer();
    v.focused = true;
    v.handleInput("first line");
    v.handleInput("\n");
    v.handleInput("second line");
    const multiline = v.render(70).join("\n");
    if (!multiline.includes("first line") || !multiline.includes("second line") ||
        !multiline.includes("─")) {
      console.error("FAIL multiline composer render:", JSON.stringify(multiline));
      process.exit(1);
    }
    v.handleInput("\r");
    await new Promise((resolve) => setImmediate(resolve));
    if (sent[0] !== "first line\nsecond line") {
      console.error("FAIL multiline composer submit:", JSON.stringify(sent[0]));
      process.exit(1);
    }
    if (!v.input || !Array.isArray(v.input.history) || v.input.history[0] !== "first line\nsecond line") {
      console.error("FAIL composer submit should record history:", v.input && v.input.history);
      process.exit(1);
    }
    console.log("ok SessionViewer multiline editor composer");

    // Queued steering/follow-up inputs render above the composer and disappear
    // once delivered; only the first few are shown.
    let queuedItems = [
      { kind: "steering", text: "keep the API stable" },
      { kind: "followUp", text: "check refresh tokens" },
    ];
    const queueViewer = new SessionViewer({
      title: "Q",
      source: {
        messages: [{ role: "assistant", content: [{ type: "text", text: "working" }] }],
        subscribe: () => () => {},
        queuedMessages: () => queuedItems,
      },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 30 }, requestRender() {} },
      done() {},
      onSend() {},
    });
    const queuedLinesOut = queueViewer.render(80);
    const queuedText = queuedLinesOut.join("\n");
    if (!queuedText.includes("Steering: keep the API stable") ||
        !queuedText.includes("Follow-up: check refresh tokens") ||
        !queuedText.includes("── queued (2)")) {
      console.error("FAIL queued input band missing:", JSON.stringify(queuedText));
      process.exit(1);
    }
    const ruleIndex = queuedLinesOut.findIndex((line) => line.includes("queued (2)"));
    const firstSteer = queuedLinesOut.findIndex((line) => line.includes("Steering: keep"));
    const transcriptLine = queuedLinesOut.findIndex((line) => line.includes("working"));
    if (transcriptLine < 0 || ruleIndex <= transcriptLine || firstSteer <= ruleIndex) {
      console.error("FAIL queued container should be separated below transcript");
      process.exit(1);
    }
    queuedItems = [
      { kind: "steering", text: "one" },
      { kind: "steering", text: "two" },
      { kind: "steering", text: "three" },
      { kind: "steering", text: "four" },
    ];
    const overflowText = queueViewer.render(80).join("\n");
    if (!overflowText.includes("… +1 more queued") || !overflowText.includes("── steering (4)")) {
      console.error("FAIL queued overflow indicator");
      process.exit(1);
    }
    queuedItems = [];
    const clearedQueue = queueViewer.render(80).join("\n");
    if (clearedQueue.includes("Steering:") || clearedQueue.includes("Follow-up:")) {
      console.error("FAIL queued band should clear after delivery:", JSON.stringify(clearedQueue));
      process.exit(1);
    }
    queueViewer.dispose();

    // Display-only queue: follow-up label, sanitized single-line text, bottom
    // rule closing the section, and malformed queue entries ignored.
    const displayQueueViewer = new SessionViewer({
      title: "Q2",
      source: {
        messages: [{ role: "assistant", content: [{ type: "text", text: "working" }] }],
        subscribe: () => () => {},
        queuedMessages: () => [
          null,
          { kind: "bad", text: "ignored" },
          { kind: "steering", text: 42 },
          { kind: "followUp", text: "line1\nline2 \x1b[5Dbad" },
        ],
      },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 20 }, requestRender() {} },
      done() {},
    });
    const displayQueueLines = displayQueueViewer.render(80);
    const displayQueueText = displayQueueLines.join("\n");
    const followLine = displayQueueLines.find((line) => line.includes("Follow-up:")) ?? "";
    if (!displayQueueText.includes("── follow-up (1)") ||
        !followLine.includes("Follow-up: line1 ⏎ line2 bad") ||
        followLine.includes("\x1b") ||
        displayQueueText.includes("ignored")) {
      console.error("FAIL display-only queued section:", JSON.stringify(displayQueueText));
      process.exit(1);
    }
    const lastQueueRule = displayQueueLines.findLastIndex((line) => line.includes("──"));
    if (lastQueueRule < 0 || displayQueueLines[lastQueueRule].includes("follow-up")) {
      console.error("FAIL display-only queue should close with bottom rule:", JSON.stringify(displayQueueLines));
      process.exit(1);
    }
    displayQueueViewer.dispose();

    // Short terminal with queued rows and a multiline draft must keep exact
    // viewport size/width and keep the composer + hints on screen.
    const shortQueueViewer = new SessionViewer({
      title: "short",
      source: {
        messages: [{ role: "assistant", content: [{ type: "text", text: "content" }] }],
        subscribe: () => () => {},
        queuedMessages: () => [
          { kind: "steering", text: "q1" },
          { kind: "steering", text: "q2" },
          { kind: "steering", text: "q3" },
          { kind: "steering", text: "q4" },
          { kind: "steering", text: "q5" },
        ],
      },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 8 }, requestRender() {} },
      done() {},
      onSend() {},
    });
    shortQueueViewer.focused = true;
    for (const [index, draftLine] of ["draft one", "draft two", "draft three", "draft four", "draft five"].entries()) {
      if (index > 0) shortQueueViewer.handleInput("\n");
      shortQueueViewer.handleInput(draftLine);
    }
    const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
    const shortLines = shortQueueViewer.render(40);
    const shortText = shortLines.join("\n");
    if (shortLines.length !== 8 || shortLines.some((line) => visibleWidth(line) !== 40) ||
        !shortText.includes("steering (5)") || !shortText.includes("Steering: q1") ||
        shortText.includes("more queued") || !shortText.includes("enter") || !shortText.includes("─")) {
      console.error("FAIL short-terminal queue/editor layout:", JSON.stringify(shortLines));
      process.exit(1);
    }
    shortQueueViewer.dispose();

    // Optional footer note is appended after key hints with a │ separator:
    // plain strings are sanitized; getters receive theme and may return styled
    // ANSI text (trusted, truncated ANSI-safely); empty notes omit separator.
    const styledTheme = {
      ...theme,
      fg: (color, text) => `\x1b[${color === "accent" ? 35 : 90}m${text}\x1b[0m`,
    };
    let styledThemeSeen;
    let footerNote = (activeTheme) => {
      styledThemeSeen = activeTheme;
      return activeTheme.fg("accent", "custom note!") + "\nsecond line";
    };
    const footerViewer = new SessionViewer({
      title: "footer",
      source: {
        messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }] }],
        subscribe: () => () => {},
      },
      theme: styledTheme,
      keybindings: kb,
      tui: { terminal: { rows: 20 }, requestRender() {} },
      done() {},
      onSend() {},
      footerNote: (activeTheme) => footerNote(activeTheme),
    });
    const footerLine = footerViewer.render(140).find((line) => line.includes("custom note!")) ?? "";
    if (styledThemeSeen !== styledTheme ||
        !footerLine.includes("│") ||
        !footerLine.includes("\x1b[35mcustom note!\x1b[0m second line") ||
        footerLine.includes("\n") || !footerLine.includes("close")) {
      console.error("FAIL styled footerNote should append themed note:", JSON.stringify(footerLine));
      process.exit(1);
    }
    const narrowStyled = footerViewer.render(60);
    if (narrowStyled.some((line) => visibleWidth(line) !== 60)) {
      console.error("FAIL narrow styled footerNote viewport width", narrowStyled.map(visibleWidth));
      process.exit(1);
    }
    footerNote = () => "   ";
    const emptyNoteLine = footerViewer.render(140).find((line) => line.includes("close")) ?? "";
    if (emptyNoteLine.includes("│")) {
      console.error("FAIL empty footerNote should omit separator:", JSON.stringify(emptyNoteLine));
      process.exit(1);
    }
    footerViewer.dispose();

    const staticNoteViewer = new SessionViewer({
      title: "footer-static",
      source: { messages: [], subscribe: () => () => {} },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 12 }, requestRender() {} },
      done() {},
      footerNote: "static\x1b[5D note",
    });
    const staticNoteText = staticNoteViewer.render(140).join("\n");
    if (!staticNoteText.includes("│ static note") || staticNoteText.includes("\x1b[5D")) {
      console.error("FAIL static footerNote should render sanitized");
      process.exit(1);
    }
    // Width truncation must keep exact viewport rows/width with footer notes.
    const narrowNoteLines = staticNoteViewer.render(60);
    if (narrowNoteLines.length !== 12 || narrowNoteLines.some((line) => visibleWidth(line) !== 60)) {
      console.error("FAIL narrow footerNote render:", narrowNoteLines.length, narrowNoteLines.map(visibleWidth));
      process.exit(1);
    }
    staticNoteViewer.dispose();
    console.log("ok SessionViewer queued steering/follow-up band");

    // Concurrent submissions are independent; sync throws and async rejection
    // become visible errors and onError calls, never floating rejections.
    const pending = [];
    const errors = [];
    const asyncViewer = makeViewer(30, true, {
      onSend: (m) => new Promise((resolve, reject) => pending.push({ m, resolve, reject })),
      onStop: async () => { throw new Error("stop failed"); },
      onError: async (e) => {
        errors.push(e.message);
        if (e.message === "stop failed") throw new Error("observer failed");
      },
    });
    asyncViewer.focused = true;
    asyncViewer.handleInput("one");
    asyncViewer.handleInput("\r");
    asyncViewer.handleInput("two");
    asyncViewer.handleInput("\r");
    await Promise.resolve();
    if (pending.map((p) => p.m).join(",") !== "one,two") {
      console.error("FAIL concurrent sends", pending);
      process.exit(1);
    }
    pending[0].resolve();
    pending[1].reject(new Error("send failed"));
    asyncViewer.handleInput("\x18");
    await new Promise((resolve) => setImmediate(resolve));
    const asyncOutput = asyncViewer.render(70).join("\n");
    if (!asyncOutput.includes("stop failed") || !errors.includes("send failed") || !errors.includes("stop failed")) {
      console.error("FAIL async callback errors", asyncOutput, errors);
      process.exit(1);
    }
    asyncViewer.handleInput("\x18"); // second stop settles after the first
    await new Promise((resolve) => setImmediate(resolve));
    asyncViewer.dispose();

    const syncViewer = makeViewer(30, true, {
      onSend: () => { throw new Error("sync\nfailed"); },
    });
    syncViewer.handleInput("bad");
    syncViewer.handleInput("\r");
    await new Promise((resolve) => setImmediate(resolve));
    if (!syncViewer.render(70).join("\n").includes("sync ⏎ failed")) {
      console.error("FAIL sync callback throw should be visible");
      process.exit(1);
    }
    syncViewer.dispose();

    // A hostile rejection value must not escape as an unhandled rejection or
    // leave the pending counter stuck forever.
    let unhandled = 0;
    const onUnhandled = () => { unhandled++; };
    process.on("unhandledRejection", onUnhandled);
    const evil = { toString() { throw new Error("cannot stringify"); } };
    const evilViewer = makeViewer(30, true, {
      onSend: () => Promise.reject(evil),
      onError: () => {},
    });
    evilViewer.focused = true;
    evilViewer.handleInput("bad");
    evilViewer.handleInput("\r");
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    process.off("unhandledRejection", onUnhandled);
    const evilOutput = evilViewer.render(70).join("\n");
    if (unhandled !== 0 || evilOutput.includes("pending") || !evilOutput.includes("error:")) {
      console.error("FAIL hostile rejection containment:", unhandled, JSON.stringify(evilOutput));
      process.exit(1);
    }
    evilViewer.dispose();
    console.log("ok SessionViewer hostile rejection containment");
    console.log("ok SessionViewer concurrent + sync/async error containment");

    // Source changes drive requestRender until dispose.
    const before = renders;
    for (const l of [...listeners]) l();
    if (renders !== before + 1) {
      console.error("FAIL subscription should requestRender", before, renders);
      process.exit(1);
    }
    v.dispose();
    for (const l of [...listeners]) l();
    if (renders !== before + 1) {
      console.error("FAIL dispose should unsubscribe");
      process.exit(1);
    }
    v = makeViewer();
    v.handleInput("\x1b");
    if (!closed) {
      console.error("FAIL esc should close");
      process.exit(1);
    }
    v.setTheme({ ...theme, bold: (text) => `*${text}*` });
    if (!v.render(70).join("\n").includes("*T*")) {
      console.error("FAIL replacement theme should rebind");
      process.exit(1);
    }
    v.dispose();
    console.log("ok SessionViewer scroll/stream/dispose/close/theme");

    // Malformed null entries are skipped without crashing defensive rendering.
    const nullViewer = makeViewer(10, true, {
      source: {
        messages: [null, { role: "user", content: "after null" }],
        subscribe: () => () => {},
      },
    });
    let nullText;
    try {
      nullText = nullViewer.render(70).join("\n");
    } catch (error) {
      console.error("FAIL null message entry crashed render:", error && error.message);
      process.exit(1);
    }
    if (!nullText.includes("after null")) {
      console.error("FAIL null message entry should be skipped:", JSON.stringify(nullText));
      process.exit(1);
    }
    nullViewer.dispose();
    console.log("ok SessionViewer skips null message entries");

    // Headless maxBodyLines is the transcript row count regardless of subtitle.
    const headlessMessages = Array.from({ length: 12 }, (_, i) => ({
      role: "user",
      content: `L${String(i).padStart(2, "0")}`,
    }));
    const makeHeadless = (withSubtitle) => makeViewer(4, false, {
      source: { messages: headlessMessages, subscribe: () => () => {} },
      ...(withSubtitle ? { subtitle: () => "meta" } : { subtitle: undefined }),
    });
    const countVisible = (text) => (text.match(/L\d\d/g) || []).length;
    const noSubtitle = makeHeadless(false);
    const withSubtitle = makeHeadless(true);
    const noSubtitleText = noSubtitle.render(50).join("\n");
    const subtitleText = withSubtitle.render(50).join("\n");
    if (noSubtitle.scrollView.viewportHeight !== 4 || withSubtitle.scrollView.viewportHeight !== 4) {
      console.error("FAIL headless maxBodyLines off-by-one:",
        noSubtitle.scrollView.viewportHeight, withSubtitle.scrollView.viewportHeight);
      process.exit(1);
    }
    if (countVisible(noSubtitleText) < 1 || countVisible(subtitleText) < 1) {
      console.error("FAIL headless transcript should show content:", noSubtitleText, subtitleText);
      process.exit(1);
    }
    const withQueue = makeViewer(4, false, {
      source: {
        messages: headlessMessages,
        subscribe: () => () => {},
        queuedMessages: () => [
          { kind: "steering", text: "queued one" },
          { kind: "followUp", text: "queued two" },
        ],
      },
    });
    const queueHeadlessText = withQueue.render(50).join("\n");
    if (withQueue.scrollView.viewportHeight !== 4 ||
        !queueHeadlessText.includes("Steering: queued one") ||
        countVisible(queueHeadlessText) < 1) {
      console.error("FAIL headless maxBodyLines should exclude queued section chrome:",
        withQueue.scrollView.viewportHeight, JSON.stringify(queueHeadlessText));
      process.exit(1);
    }
    noSubtitle.dispose();
    withSubtitle.dispose();
    withQueue.dispose();
    console.log("ok SessionViewer headless maxBodyLines honors subtitle chrome");
  }

  // --- SessionViewer display-only mode ---
  {
    const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
    const displayMessages = Array.from({ length: 30 }, (_, i) => ({
      role: "assistant",
      content: [{ type: "text", text: `display row ${i}` }],
    }));
    const displayTerminal = { rows: 16 };
    let displayClosed = false;
    let displayRenders = 0;
    const displayViewer = new SessionViewer({
      title: "display",
      source: {
        messages: displayMessages,
        subscribe() { return () => {}; },
      },
      theme,
      keybindings: kb,
      tui: { terminal: displayTerminal, requestRender() { displayRenders++; } },
      done() { displayClosed = true; },
    });
    if (displayViewer.input !== undefined) {
      console.error("FAIL display-only viewer must not allocate an Input");
      process.exit(1);
    }
    displayViewer.focused = true;
    const initialRender = displayViewer.render(80);
    const initialText = initialRender.join("\n");
    for (const hidden of ["enter", "send", "ctrl+x", "stop", "message", "composer", "action"]) {
      if (new RegExp(`\\b${hidden.replace("+", "\\+")}\\b`, "i").test(initialText)) {
        console.error(`FAIL display-only viewer should not show ${hidden} hint/composer:`, JSON.stringify(initialText));
        process.exit(1);
      }
    }
    if (!initialText.includes("esc") || !initialText.includes("close") ||
        !initialText.includes("scroll")) {
      console.error("FAIL display-only viewer should keep scroll/close hints:", JSON.stringify(initialText));
      process.exit(1);
    }
    if (initialRender.length !== 16 || initialRender.some((line) => visibleWidth(line) !== 80)) {
      console.error("FAIL display-only viewport dimensions", initialRender.length, initialRender.map(visibleWidth));
      process.exit(1);
    }
    const rendersBeforeNoOps = displayRenders;
    for (const ch of "hidden draft") displayViewer.handleInput(ch);
    displayViewer.handleInput("\r");
    displayViewer.handleInput("\x18");
    const rendersAfterNoOps = displayRenders;
    const afterNoOps = displayViewer.render(80).join("\n");
    if (afterNoOps !== initialText || displayClosed ||
        rendersAfterNoOps !== rendersBeforeNoOps) {
      console.error("FAIL display-only text/Enter/Ctrl+X must be no-ops without hidden state",
        displayClosed, rendersAfterNoOps - rendersBeforeNoOps, JSON.stringify(afterNoOps));
      process.exit(1);
    }
    if (afterNoOps.includes("hidden")) {
      console.error("FAIL display-only input must not affect rendering");
      process.exit(1);
    }

    // Keyboard scrolling still works and End restores the tail.
    const scroll = displayViewer.scrollView;
    const initialTop = scroll.scrollTop;
    displayViewer.handleInput("\x1b[A");
    const scrolledUp = displayViewer.render(80).join("\n");
    if (scroll.scrollTop >= initialTop || scrolledUp === afterNoOps) {
      console.error("FAIL display-only keyboard scroll", initialTop, scroll.scrollTop);
      process.exit(1);
    }

    // Mouse wheel still scrolls the transcript and can restore follow-end.
    displayViewer.handleInput("\x1b[F");
    displayViewer.render(80);
    const tailTop = scroll.scrollTop;
    displayViewer.handleInput("\x1b[<64;10;5M");
    const wheelText = displayViewer.render(80).join("\n");
    if (scroll.scrollTop !== tailTop - 1 || scroll.isFollowingEnd || wheelText === afterNoOps) {
      console.error("FAIL display-only wheel scroll", tailTop, scroll.scrollTop, scroll.isFollowingEnd);
      process.exit(1);
    }
    displayViewer.handleInput("\x1b[<65;10;5M");
    displayViewer.render(80);
    if (!scroll.isFollowingEnd) {
      console.error("FAIL display-only wheel down should restore follow-end");
      process.exit(1);
    }

    // Escape still closes.
    displayViewer.handleInput("\x1b");
    if (!displayClosed) {
      console.error("FAIL display-only Esc should close");
      process.exit(1);
    }
    displayViewer.dispose();
    console.log("ok SessionViewer display-only ignores composer keys, scrolls, and closes");
  }

  // --- SessionViewer content sanitization ---
  {
    const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
    const dirtyMessages = [
      { role: "toolResult", toolCallId: "t1", content: "tool result ok\rOVERWRITE" },
      { role: "toolResult", toolCallId: "t2", content: [{ type: "text", text: "ansi tool \x1b[5Dcursor end" }] },
      { role: "user", content: "user line\r\nnext \x1b[31mred\x1b[0m \x1b[5D!\x07\u009b" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "assistant **safe**\r\nsecond \x1b[5Dtail" },
          { type: "thinking", thinking: "hidden \r\x1b[5Dthinking" },
          {
            type: "toolCall",
            id: "tc-dirty",
            name: "read\x1b[5Dx",
            arguments: {
              path: "src/a\x1b[5Db.ts",
              content: "a\rb",
              nested: { note: "x\x1b[5Dy\x07" },
            },
          },
        ],
      },
      { role: "custom", customType: "custom\x1b[5Dtype", content: "custom body\r\nwith \x1b[5Dansi", display: true },
      { role: "compactionSummary", summary: "compaction\r\nsummary \x1b[5Dtail" },
      { role: "branchSummary", summary: "branch \x1b[5Dtail" },
      { role: "bashExecution", command: "echo bad\rls", output: "out\x1b[5D!\nnext" },
    ];
    const dirtyViewer = new SessionViewer({
      title: "sanitize",
      source: {
        messages: dirtyMessages,
        subscribe() { return () => {}; },
      },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 140 }, requestRender() {} },
      done() {},
    });
    const width = 64;
    const lines = dirtyViewer.render(width);
    const disallowed = (line) => {
      for (let i = 0; i < line.length; i++) {
        const code = line.charCodeAt(i);
        if (code === 0x1b) {
          const rest = line.slice(i);
          let allowed = /^\x1b\[[0-9;]*m/.exec(rest);
          if (allowed === null) {
            allowed = /^\x1b\]8;[^\x07\x1b]*;[^\x07\x1b]*(?:\x07|\x1b\\)/.exec(rest);
          }
          if (allowed === null) {
            allowed = /^\x1b_pi:[^\x07\x1b]*(?:\x07|\x1b\\)/.exec(rest);
          }
          if (allowed === null) {
            return `unexpected escape at ${i}: ${JSON.stringify(rest.slice(0, 24))}`;
          }
          i += allowed[0].length - 1;
          continue;
        }
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
          return `raw control U+${code.toString(16).padStart(4, "0")} at ${i}`;
        }
      }
      return undefined;
    };
    if (lines.length !== 140) {
      console.error("FAIL sanitize viewport height:", lines.length);
      process.exit(1);
    }
    for (const [index, line] of lines.entries()) {
      if (visibleWidth(line) !== width) {
        console.error(`FAIL sanitize row ${index} width:`, visibleWidth(line), JSON.stringify(line));
        process.exit(1);
      }
      const bad = disallowed(line);
      if (bad !== undefined) {
        console.error(`FAIL sanitize row ${index} terminal safety: ${bad}:`, JSON.stringify(line));
        process.exit(1);
      }
    }
    const sanitizeHeaderBottom = lines[1].replace(/\x1b\[[0-9;]*m/g, "");
    if (sanitizeHeaderBottom !== `╰${"─".repeat(width - 2)}╯` ||
        lines.slice(2, -1).some((line) => line.startsWith("┌") || line.startsWith("└") || line.startsWith("│ ")) ||
        !lines[0].startsWith("╭") || !lines.at(-1).startsWith(" ")) {
      console.error("FAIL sanitize header/transcript alignment:", JSON.stringify(lines.slice(0, 5)));
      process.exit(1);
    }
    const text = lines.join("\n");
    for (const needle of [
      "tool result okOVERWRITE",
      "ansi tool cursor end",
      "user line",
      "next red !",
      "assistant safe",
      "second tail",
      "readx",
      "path=src/ab.ts",
      "content=a ⏎ b",
      "[customtype]",
      "custom body",
      "with ansi",
      "[compaction]",
      "summary tail",
      "branch summary",
      "branch tail",
      "$ echo bad ⏎ ls",
      "out!",
      "next",
    ]) {
      if (!text.includes(needle)) {
        console.error(`FAIL sanitize missing readable content ${JSON.stringify(needle)}:`, JSON.stringify(text));
        process.exit(1);
      }
    }
    for (const leaked of ["\x1b[5D", "\x1b[31m", "\r", "\u009b"]) {
      if (text.includes(leaked)) {
        console.error(`FAIL sanitize leaked ${JSON.stringify(leaked)}:`, JSON.stringify(text));
        process.exit(1);
      }
    }
    dirtyViewer.dispose();
    console.log("ok SessionViewer sanitizes control/escape content across message shapes");
  }

  // --- SessionViewer polished transcript semantics + tool pairing/cache ---
  {
    const tokenCalls = [];
    const auditTheme = {
      ...theme,
      fg: (color, text) => {
        tokenCalls.push("fg:" + color);
        return text;
      },
      bg: (color, text) => {
        tokenCalls.push("bg:" + color);
        return text;
      },
    };
    const auditMessages = [
      { role: "user", content: "# Heading\nuser body" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "plan" },
          { type: "toolCall", id: "ok1", name: "shell", arguments: { cmd: "ls" } },
        ],
      },
      { role: "toolResult", toolCallId: "ok1", toolName: "shell", content: "first output" },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "err1", name: "broken", arguments: { path: "x" } }],
      },
      {
        role: "toolResult",
        toolCallId: "err1",
        toolName: "broken",
        content: [{ type: "text", text: "boom" }],
        isError: true,
      },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "pending1", name: "waiting", arguments: { n: 1 } }],
      },
      { role: "toolResult", toolCallId: "orphan", toolName: "orphanTool", content: "orphan out" },
      { role: "custom", customType: "note", content: "custom md", display: true },
    ];
    const auditViewer = new SessionViewer({
      title: "audit",
      source: { messages: auditMessages, subscribe: () => () => {} },
      theme: auditTheme,
      keybindings: kb,
      tui: { terminal: { rows: 120 }, requestRender() {} },
      done() {},
    });
    const auditText = auditViewer.render(70).join("\n");
    for (const needle of [
      "Heading", "user body", "Thinking...", "shell", "cmd=ls", "first output",
      "broken", "path=x", "boom", "waiting", "n=1", "… running",
      "orphanTool", "orphan out", "custom md",
    ]) {
      if (!auditText.includes(needle)) {
        console.error(`FAIL audit transcript missing ${JSON.stringify(needle)}:`, JSON.stringify(auditText));
        process.exit(1);
      }
    }
    if ((auditText.match(/first output/g) || []).length !== 1) {
      console.error("FAIL matched success result must render once with its call");
      process.exit(1);
    }
    for (const token of [
      "bg:userMessageBg", "fg:userMessageText", "fg:mdHeading",
      "fg:thinkingText", "bg:toolPendingBg", "bg:toolSuccessBg", "bg:toolErrorBg",
      "fg:toolTitle", "fg:toolOutput", "fg:error",
      "bg:customMessageBg", "fg:customMessageLabel", "fg:customMessageText",
    ]) {
      if (!tokenCalls.includes(token)) {
        console.error(`FAIL audit theme token not used: ${token}`, [...new Set(tokenCalls)]);
        process.exit(1);
      }
    }
    auditViewer.dispose();

    // Streaming tail and paired tool-result changes update live without stale cache.
    const updateMessages = [
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "u1", name: "read", arguments: { path: "a.txt" } }],
      },
    ];
    const updateViewer = new SessionViewer({
      title: "stream",
      source: { messages: updateMessages, subscribe: () => () => {} },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 40 }, requestRender() {} },
      done() {},
    });
    const pendingText = updateViewer.render(60).join("\n");
    if (!pendingText.includes("… running")) {
      console.error("FAIL pending tool call should render running state:", JSON.stringify(pendingText));
      process.exit(1);
    }
    updateMessages.push({
      role: "toolResult",
      toolCallId: "u1",
      toolName: "read",
      content: [{ type: "text", text: "first result" }],
    });
    let updatedText = updateViewer.render(60).join("\n");
    if (!updatedText.includes("first result") || updatedText.includes("… running")) {
      console.error("FAIL tool result arrival should replace pending state:", JSON.stringify(updatedText));
      process.exit(1);
    }
    updateMessages.at(-1).content[0].text = "second result";
    updatedText = updateViewer.render(60).join("\n");
    if (!updatedText.includes("second result") || updatedText.includes("first result")) {
      console.error("FAIL streaming tool result update should bypass stale cache:", JSON.stringify(updatedText));
      process.exit(1);
    }
    updateMessages.push({ role: "assistant", content: [{ type: "text", text: "done streaming" }] });
    updatedText = updateViewer.render(60).join("\n");
    if (!updatedText.includes("second result") || !updatedText.includes("done streaming")) {
      console.error("FAIL cached tool pair should retain latest result:", JSON.stringify(updatedText));
      process.exit(1);
    }
    updateViewer.dispose();

    // A non-tail assistant paired with a cached tool result invalidates when
    // the result record identity changes (record replacement, not mutation).
    const cachedMessages = [
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "cached.txt" } }],
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "read",
        content: [{ type: "text", text: "cached v1" }],
      },
      { role: "assistant", content: [{ type: "text", text: "middle" }] },
      { role: "assistant", content: [{ type: "text", text: "tail" }] },
    ];
    const cachedViewer = new SessionViewer({
      title: "cache",
      source: { messages: cachedMessages, subscribe: () => () => {} },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 40 }, requestRender() {} },
      done() {},
    });
    if (!cachedViewer.render(60).join("\n").includes("cached v1")) {
      console.error("FAIL cached tool pair initial render");
      process.exit(1);
    }
    cachedMessages[1] = {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "read",
      content: [{ type: "text", text: "cached v2" }],
    };
    const cachedUpdated = cachedViewer.render(60).join("\n");
    if (!cachedUpdated.includes("cached v2") || cachedUpdated.includes("cached v1")) {
      console.error("FAIL cached tool pair should invalidate on result record replacement:", JSON.stringify(cachedUpdated));
      process.exit(1);
    }
    cachedViewer.dispose();
    console.log("ok SessionViewer polished transcript pairing/theme/stream cache");
  }

  // --- SessionViewer clipped multiline editor ---
  {
    const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
    const clipViewer = new SessionViewer({
      title: "clip",
      source: { messages: [], subscribe: () => () => {} },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 10 }, requestRender() {} },
      done() {},
      onSend() {},
    });
    clipViewer.focused = true;
    for (let i = 1; i <= 8; i++) {
      if (i > 1) clipViewer.handleInput("\n");
      clipViewer.handleInput(`draft line ${i}`);
    }
    const clipLines = clipViewer.render(50);
    const clipText = clipLines.join("\n");
    if (clipLines.length !== 10 || clipLines.some((line) => visibleWidth(line) !== 50) ||
        !clipText.includes("draft line 8") || clipText.includes("draft line 1")) {
      console.error("FAIL clipped editor should keep the cursor line visible:", JSON.stringify(clipLines));
      process.exit(1);
    }
    clipViewer.dispose();
    console.log("ok SessionViewer clipped multiline editor keeps cursor visible");
  }

  // --- SessionViewer scrollbar cell isolation ---
  {
    const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
    const unclosedTheme = {
      heading: (t) => `\x1b[1m${t}`,
      link: (t) => `\x1b[4m${t}`,
      linkUrl: (t) => `\x1b[2m${t}`,
      code: (t) => `\x1b[36m${t}`,
      codeBlock: (t) => `\x1b[36m${t}`,
      codeBlockBorder: (t) => `\x1b[90m${t}`,
      quote: (t) => `\x1b[3m${t}`,
      quoteBorder: (t) => `\x1b[90m${t}`,
      hr: (t) => `\x1b[90m${t}`,
      listBullet: (t) => `\x1b[33m${t}`,
      bold: (t) => `\x1b[1m${t}`,
      italic: (t) => `\x1b[3m${t}`,
      strikethrough: (t) => `\x1b[9m${t}`,
      underline: (t) => `\x1b[4m${t}`,
    };
    const isolationViewer = new SessionViewer({
      title: "iso",
      source: {
        messages: [
          { role: "assistant", content: [{ type: "text", text: "**bold** tail 界界界" }] },
        ],
        subscribe: () => () => {},
      },
      theme,
      keybindings: kb,
      tui: { terminal: { rows: 14 }, requestRender() {} },
      done() {},
      markdownTheme: unclosedTheme,
    });
    const isolationLines = isolationViewer.render(40);
    if (isolationLines.some((line) => visibleWidth(line) !== 40) ||
        !isolationLines.some((line) => line.includes("bold tail"))) {
      console.error("FAIL scrollbar isolation render dimensions/content", JSON.stringify(isolationLines));
      process.exit(1);
    }
    for (const line of isolationLines) {
      const plain = line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;;\x07/g, "");
      if (/[│┃]$/.test(plain) && !/\x1b\[0m\x1b\]8;;\x07[│┃]$/.test(line)) {
        console.error("FAIL scrollbar glyph must isolate itself from content styles/links", JSON.stringify(line));
        process.exit(1);
      }
    }
    isolationViewer.dispose();
    console.log("ok SessionViewer scrollbar cell isolation");
  }

  // --- SessionViewer ScrollView mouse + scrollbar behavior ---
  {
    const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
    const wheelMessages = Array.from({ length: 30 }, (_, i) => ({
      role: "assistant",
      content: [{ type: "text", text: `row ${i}` }],
    }));
    const wheelSource = {
      messages: wheelMessages,
      subscribe() { return () => {}; },
    };
    const wheelTheme = {
      ...theme,
      fg: (color, text) => color === "scrollbarThumb" ? `\x1b[42m${text}\x1b[49m` : text,
    };
    const wheelTerminal = { rows: 16 };
    const wheelViewer = new SessionViewer({
      title: "mouse",
      source: wheelSource,
      theme: wheelTheme,
      keybindings: kb,
      tui: { terminal: wheelTerminal, requestRender() {} },
      done() {},
      onSend() {},
    });
    wheelViewer.focused = true;
    const scroll = wheelViewer.scrollView;
    const stripAnsi = (line) => line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;;\x07/g, "");
    // Header box rows=2 (no subtitle); transcript viewport follows it.
    const transcriptCells = (lines, rowsIndex, count) => lines
      .slice(rowsIndex, rowsIndex + count)
      .map((line) => stripAnsi(line).slice(-1));
    let frameLines = wheelViewer.render(60);
    if (!scroll.isFollowingEnd || scroll.scrollTop !== 51 || scroll.viewportHeight !== 9) {
      console.error("FAIL initial ScrollView follow-end/layout", scroll.scrollTop, scroll.viewportHeight);
      process.exit(1);
    }
    const initialCells = transcriptCells(frameLines, 2, 9);
    if (frameLines.length !== 16 || frameLines.some((line) => visibleWidth(line) !== 60) ||
        !scroll.isScrollbarVisible ||
        !initialCells.slice(0, 7).every((cell) => cell === "│") ||
        !initialCells.slice(7).every((cell) => cell === "┃")) {
      console.error("FAIL scrollbar should show a real thumb in the last column of transcript rows", initialCells, frameLines.length);
      process.exit(1);
    }
    if (!frameLines.join("\n").includes("row 29") || !frameLines.some((line) => line.includes("\x1b[42m"))) {
      console.error("FAIL tail content / visible themed scrollbar");
      process.exit(1);
    }

    // SGR wheel-up over the transcript moves real ScrollView state and visible rows.
    wheelViewer.handleInput("\x1b[<64;10;5M");
    frameLines = wheelViewer.render(60);
    if (scroll.scrollTop !== 50 || scroll.isFollowingEnd ||
        !frameLines.join("\n").includes("row 28") || frameLines.join("\n").includes("row 29")) {
      console.error("FAIL SGR wheel-up behavior", scroll.scrollTop, frameLines.join("\n"));
      process.exit(1);
    }
    wheelViewer.handleInput("\x1b[<65;10;5M");
    wheelViewer.render(60);
    if (scroll.scrollTop !== 51 || !scroll.isFollowingEnd) {
      console.error("FAIL SGR wheel-down should restore follow-end");
      process.exit(1);
    }

    // PageUp moves the actual thumb to the track start; growth preserves manual position.
    for (let i = 0; i < 20 && scroll.scrollTop > 0; i++) {
      wheelViewer.handleInput("\x1b[5~");
      wheelViewer.render(60);
    }
    const topCells = transcriptCells(wheelViewer.render(60), 2, 9);
    if (scroll.scrollTop !== 0 ||
        !topCells.slice(0, 2).every((cell) => cell === "┃") ||
        !topCells.slice(2).every((cell) => cell === "│")) {
      console.error("FAIL PageUp should move scrollbar thumb to start", topCells);
      process.exit(1);
    }
    wheelMessages.push({ role: "assistant", content: [{ type: "text", text: "row 30" }] });
    wheelViewer.render(60);
    if (scroll.scrollTop !== 0) {
      console.error("FAIL content growth moved a manually scrolled viewport");
      process.exit(1);
    }
    for (let i = 0; i < 20 && !scroll.isFollowingEnd; i++) {
      wheelViewer.handleInput("\x1b[6~");
      wheelViewer.render(60);
    }
    if (!scroll.isFollowingEnd || !wheelViewer.render(60).join("\n").includes("row 30")) {
      console.error("FAIL PageDown should follow newly grown content");
      process.exit(1);
    }

    // Legacy X10 wheel encoding is routed too.
    const legacyWheelUp = "\x1b[M" + String.fromCharCode(32 + 64, 33 + 10, 33 + 5);
    wheelViewer.handleInput(legacyWheelUp);
    const manualTop = scroll.scrollTop;
    wheelMessages.push({ role: "assistant", content: [{ type: "text", text: "row 31" }] });
    wheelViewer.render(60);
    if (scroll.isFollowingEnd || scroll.scrollTop !== manualTop) {
      console.error("FAIL legacy wheel / streaming growth preservation");
      process.exit(1);
    }
    for (let i = 0; i < 20 && !scroll.isFollowingEnd; i++) {
      wheelViewer.handleInput("\x1b[6~");
      wheelViewer.render(60);
    }

    // Height and width resize reallocate the public layout and retain opacity.
    wheelTerminal.rows = 12;
    const resized = wheelViewer.render(40);
    const resizedCells = transcriptCells(resized, 2, 5);
    if (resized.length !== 12 || resized.some((line) => visibleWidth(line) !== 40) ||
        scroll.viewportHeight !== 5 || !scroll.isFollowingEnd ||
        !resizedCells.every((cell) => cell === "│" || cell === "┃") ||
        resizedCells[0] !== "│" || resizedCells.at(-1) !== "┃") {
      console.error("FAIL ScrollView resize/opacity", resized.length, scroll.viewportHeight, resizedCells);
      process.exit(1);
    }
    wheelTerminal.rows = 6;
    const noBody = wheelViewer.render(8);
    if (scroll.viewportHeight !== 0) {
      console.error("FAIL expected zero body rows at rows=6", scroll.viewportHeight);
      process.exit(1);
    }
    wheelViewer.handleInput("\x1b[<64;10;5M");
    wheelViewer.handleInput("\x1b[A");
    wheelViewer.handleInput("\x1b[5~");
    if (!scroll.isFollowingEnd) {
      console.error("FAIL zero-height wheel/keyboard input must not break follow-end");
      process.exit(1);
    }
    wheelTerminal.rows = 10;
    const narrow = wheelViewer.render(8);
    if (noBody.length !== 6 || narrow.length !== 10 ||
        [...noBody, ...narrow].some((line) => visibleWidth(line) !== 8)) {
      console.error("FAIL narrow/zero-body layout dimensions");
      process.exit(1);
    }
    wheelTerminal.rows = 1;
    if (wheelViewer.render(8).length !== 1 || visibleWidth(wheelViewer.render(8)[0]) !== 8) {
      console.error("FAIL tiny terminal render dimensions");
      process.exit(1);
    }
    wheelViewer.dispose();
    console.log("ok SessionViewer ScrollView wheel/follow/scrollbar-growth/resize");
  }

  // --- SessionViewer real TuiAltScreen overlay input/compositing ---
  {
    const { TuiAltScreen } = await jiti.import("@earendil-works/pi-tui");
    let terminalInput;
    let writes = [];
    const terminal = {
      columns: 60,
      rows: 16,
      kittyProtocolActive: false,
      start(onInput) { terminalInput = onInput; },
      stop() {},
      async drainInput() {},
      write(data) { writes.push(data); },
      moveBy() {},
      hideCursor() {},
      showCursor() {},
      clearLine() {},
      clearFromCursor() {},
      clearScreen() {},
      setTitle() {},
      setProgress() {},
    };
    const host = new TuiAltScreen(terminal);
    host.addChild({
      render: () => Array.from({ length: 16 }, () => "BACKDROP"),
      invalidate() {},
    });
    const hostMessages = Array.from({ length: 30 }, (_, i) => ({
      role: "assistant",
      content: [{ type: "text", text: `host row ${i}` }],
    }));
    const hostViewer = new SessionViewer({
      title: "host",
      source: { messages: hostMessages, subscribe: () => () => {} },
      theme,
      keybindings: kb,
      tui: host,
      done() {},
      onSend() {},
    });
    host.start();
    const handle = host.showOverlay(hostViewer, {
      anchor: "top-left",
      width: "100%",
      maxHeight: "100%",
      margin: 0,
    });
    writes = [];
    host.renderNow(true);
    const initialOutput = writes.join("");
    if (initialOutput.includes("BACKDROP") || !initialOutput.includes("host row 29")) {
      console.error("FAIL real overlay should opaquely cover text backdrop");
      process.exit(1);
    }
    const beforeWheel = hostViewer.scrollView.scrollTop;
    terminalInput("\x1b[<64;10;5M");
    if (hostViewer.scrollView.scrollTop !== beforeWheel - 1) {
      console.error("FAIL TuiAltScreen did not forward wheel to overlay", beforeWheel, hostViewer.scrollView.scrollTop);
      process.exit(1);
    }
    writes = [];
    host.renderNow(true);
    if (writes.join("").includes("BACKDROP")) {
      console.error("FAIL real overlay backdrop bleed after wheel");
      process.exit(1);
    }
    handle.hide();
    hostViewer.dispose();
    host.stop({ preserveScreen: true });
    console.log("ok SessionViewer TuiAltScreen wheel forwarding + opaque compositing");
  }

  // --- demo extension integration: real read-only tools in the fake session ---
  {
    const { FakeAgentSession } = await jiti.import("./examples/subagent-demo/fake-agent.ts");
    const session = new FakeAgentSession(0); // no artificial delays
    const output = await session.run("survey the repo");
    const toolCalls = session.messages
      .filter((m) => m.role === "assistant")
      .flatMap((m) => m.content)
      .filter((b) => b.type === "toolCall")
      .map((b) => b.name);
    if (toolCalls.join(",") !== "find,read,grep,ls") {
      console.error("FAIL demo should run all four read-only tools:", toolCalls);
      process.exit(1);
    }
    const toolResults = session.messages.filter((m) => m.role === "toolResult");
    if (toolResults.length !== 4 || toolResults.some((m) => m.isError === true)) {
      console.error("FAIL demo tool results:", toolResults.length);
      process.exit(1);
    }
    if (!/\d+ files/.test(output) || !/\d+ matches/.test(output)) {
      console.error("FAIL demo summary should quote real numbers:", output);
      process.exit(1);
    }
    const dv = new SessionViewer({
      title: "T",
      source: session,
      theme,
      keybindings: kb,
      tui: { requestRender() {} },
      done: () => {},
      maxBodyLines: 120,
    });
    dv.render(70);
    dv.handleInput("\x1b[H");
    const renderedLines = dv.render(70);
    const rendered = renderedLines.join("\n");
    for (const needle of [
      "find", "pattern=*.ts", "read", "path=src/", "grep", "ls",
      "more lines", "Summary",
    ]) {
      if (!rendered.includes(needle)) {
        console.error(`FAIL demo viewer missing ${needle}`, JSON.stringify(rendered));
        process.exit(1);
      }
    }
    if (rendered.includes("… running") || rendered.includes("[ tool result ]")) {
      console.error("FAIL paired demo tool calls should not render as pending/standalone results");
      process.exit(1);
    }
    // every rendered line pads to full width; the header is boxed while the
    // transcript stays unboxed and the hints row keeps one-space padding.
    const ptui = await jiti.import("@earendil-works/pi-tui");
    const padded = renderedLines;
    if (padded.length !== 124 || padded.some((l) => ptui.visibleWidth(l) !== 70)) {
      console.error("FAIL viewer lines must pad to full viewport width/height",
        padded.length, padded.map(ptui.visibleWidth));
      process.exit(1);
    }
    if (padded.slice(2, -1).some((l) => l.startsWith("┌") || l.startsWith("└") || l.startsWith("│ "))) {
      console.error("FAIL transcript must not draw box chrome");
      process.exit(1);
    }
    if (!padded[0].startsWith("╭") || !padded[1].startsWith("╰") ||
        !padded.at(-1).startsWith(" ") || !padded.at(-1).includes("esc")) {
      console.error("FAIL boxed header/hints alignment");
      process.exit(1);
    }
    console.log("ok viewer lines pad to full width with boxed header and unboxed transcript");
    dv.dispose();
    console.log("ok demo session runs real read-only tools end-to-end");

    // Demo steering now queues first, then a scripted checkpoint delivers it as
    // a user message in the transcript.
    const steeringSession = new FakeAgentSession(0);
    const running = steeringSession.run("survey the repo");
    await steeringSession.steer("focus on auth");
    if (steeringSession.queuedMessages().length !== 1 ||
        steeringSession.queuedMessages()[0].text !== "focus on auth") {
      console.error("FAIL fake agent should queue steer before delivery:", steeringSession.queuedMessages());
      process.exit(1);
    }
    await running;
    const delivered = steeringSession.messages.some(
      (message) => message.role === "user" && JSON.stringify(message.content).includes("focus on auth"),
    );
    if (!delivered || steeringSession.queuedMessages().length !== 0) {
      console.error("FAIL fake agent should deliver queued steer at checkpoint", steeringSession.messages);
      process.exit(1);
    }
    console.log("ok demo fake agent queues and delivers steers");
  }

  // --- session browser demo: fixture session loading + read-only rendering ---
  {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");
    const browser = await jiti.import("./examples/session-browser/index.ts");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-widgets-session-"));
    try {
      const now = new Date().toISOString();
      const fixture = path.join(tmpDir, "session.jsonl");
      const entries = [
        { type: "session", version: 3, id: "00000000-0000-4000-8000-000000000001", timestamp: now, cwd: tmpDir },
        { type: "model_change", id: "e1", parentId: null, timestamp: now, provider: "test", modelId: "test-model" },
        { type: "message", id: "e2", parentId: "e1", timestamp: now, message: { role: "user", content: "Survey the repo", timestamp: Date.now() } },
        {
          type: "message",
          id: "e3",
          parentId: "e2",
          timestamp: now,
          message: {
            role: "assistant",
            content: [
              { type: "text", text: "Looking at files." },
              { type: "thinking", thinking: "hidden plan" },
              { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "src/index.ts" } },
            ],
            stopReason: "toolUse",
            timestamp: Date.now(),
          },
        },
        {
          type: "message",
          id: "e4",
          parentId: "e3",
          timestamp: now,
          message: {
            role: "toolResult",
            toolCallId: "tc-1",
            toolName: "read",
            content: [{ type: "text", text: "42 lines\nsecond line" }],
            isError: false,
            timestamp: Date.now(),
          },
        },
        {
          type: "message",
          id: "e5",
          parentId: "e4",
          timestamp: now,
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Done: **summary**." }],
            stopReason: "stop",
            timestamp: Date.now(),
          },
        },
        { type: "compaction", id: "e6", parentId: "e5", timestamp: now, summary: "earlier context", firstKeptEntryId: "e5", tokensBefore: 42 },
        { type: "branch_summary", id: "e7", parentId: "e6", timestamp: now, fromId: "e1", summary: "other branch" },
        { type: "custom_message", id: "e8", parentId: "e7", timestamp: now, customType: "demo.note", content: "custom body", display: true },
        { type: "custom_message", id: "e9", parentId: "e8", timestamp: now, customType: "demo.hidden", content: "secret", display: false },
        { type: "session_info", id: "e10", parentId: "e9", timestamp: now, name: "demo-session" },
      ];
      fs.writeFileSync(fixture, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");

      const messages = browser.loadSessionMessages(fixture);
      const roles = messages.map((message) => message.role);
      if (JSON.stringify(roles) !== JSON.stringify(["user", "assistant", "toolResult", "assistant", "compactionSummary", "branchSummary", "custom", "custom"])) {
        console.error("FAIL session browser branch projection:", roles);
        process.exit(1);
      }
      const dirtyLabel = browser.sessionLabel({
        path: fixture,
        id: "00000000-0000-4000-8000-000000000001",
        cwd: "/tmp\x1b[5Ddir",
        name: "bad\x1b[5Dname",
        created: new Date(now),
        modified: new Date(now),
        messageCount: 3,
        firstMessage: "x",
        allMessagesText: "x",
      });
      if (dirtyLabel.includes("\x1b") || !dirtyLabel.includes("badname")) {
        console.error("FAIL session browser selector label should be sanitized:", JSON.stringify(dirtyLabel));
        process.exit(1);
      }

      let captured;
      const fakeUi = {
        async custom(factory, options) {
          captured = {
            options,
            viewer: factory(
              { terminal: { rows: 80 }, requestRender() {} },
              theme,
              kb,
              () => {},
            ),
          };
          return undefined;
        },
      };
      await browser.openSessionViewer(fakeUi, {
        path: fixture,
        id: "00000000-0000-4000-8000-000000000001",
        cwd: tmpDir,
        name: "demo-session",
        created: new Date(now),
        modified: new Date(now),
        messageCount: messages.length,
        firstMessage: "Survey the repo",
        allMessagesText: "Survey the repo",
      });
      const viewer = captured.viewer;
      const lines = viewer.render(90);
      const text = lines.join("\n");
      for (const needle of [
        "session demo-session", "recorded", "Survey the repo", "Looking at files.",
        "Done: summary.", "42 lines", "earlier context", "other branch", "custom body",
        "enter send", "ctrl+x stop", "esc close",
      ]) {
        if (!text.includes(needle)) {
          console.error(`FAIL session browser viewer missing ${JSON.stringify(needle)}:`, JSON.stringify(text));
          process.exit(1);
        }
      }
      if (text.includes("secret")) {
        console.error("FAIL session browser should hide display:false custom message");
        process.exit(1);
      }
      if (lines.length !== 80 || lines.some((line) => visibleWidth(line) !== 90)) {
        console.error("FAIL session browser viewer viewport opaqueness");
        process.exit(1);
      }
      if (!lines.some((line) => line.includes("───"))) {
        console.error("FAIL session browser composer should render editor borders", JSON.stringify(lines));
        process.exit(1);
      }
      // Multiline composer chrome is present for demo parity; submitting
      // enqueues a local demo steer shown in the steering container; Ctrl+X
      // clears the demo queue.
      viewer.focused = true;
      viewer.handleInput("hello");
      viewer.handleInput("\n");
      viewer.handleInput("world");
      const draft = viewer.render(90).join("\n");
      if (!draft.includes("hello") || !draft.includes("world")) {
        console.error("FAIL session browser multiline draft:", JSON.stringify(draft));
        process.exit(1);
      }
      viewer.handleInput("\r");
      await new Promise((resolve) => setImmediate(resolve));
      const afterSend = viewer.render(90).join("\n");
      if (!afterSend.includes("Steering: hello ⏎ world") ||
          !afterSend.includes("── steering (1)")) {
        console.error("FAIL session browser steering queue demo:", JSON.stringify(afterSend));
        process.exit(1);
      }
      viewer.handleInput("\x18");
      await new Promise((resolve) => setImmediate(resolve));
      const cleared = viewer.render(90).join("\n");
      if (cleared.includes("Steering:")) {
        console.error("FAIL session browser Ctrl+X should clear demo queue:", JSON.stringify(cleared));
        process.exit(1);
      }
      viewer.dispose();
      console.log("ok session browser loads fixture sessions and renders composer chrome");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // --- BoxFrame / HeaderBox / AnsiLines ---
  const { AnsiLines, BoxFrame, HeaderBox } = await jiti.import("./src/box-frame.ts");
  const ptui0 = await jiti.import("@earendil-works/pi-tui");
  {
    const header = new HeaderBox({
      theme,
      title: (t) => t.fg("accent", "Title") + t.fg("muted", " — live"),
      subtitle: (t) => t.fg("muted", "subtitle line"),
      rounded: true,
    });
    const rows = header.render(36);
    if (!rows[0].startsWith("╭─ ") || !rows[0].includes("Title — live") || !rows[0].endsWith("╮") ||
        !rows[1].startsWith("│ ") || !rows[1].includes("subtitle line") || !rows[1].endsWith("│") ||
        !rows[2].startsWith("╰") || !rows[2].endsWith("╯") ||
        rows.some((line) => ptui0.visibleWidth(line) !== 36)) {
      console.error("FAIL HeaderBox render:", JSON.stringify(rows));
      process.exit(1);
    }
    const noBottom = new HeaderBox({
      theme,
      title: () => "compact",
      bottomBorder: false,
    }).render(24);
    if (noBottom.length !== 1 || !noBottom[0].startsWith("┌─ ") || !noBottom[0].endsWith("┐") ||
        ptui0.visibleWidth(noBottom[0]) !== 24) {
      console.error("FAIL HeaderBox bottomBorder:false:", JSON.stringify(noBottom));
      process.exit(1);
    }
    const noBottomSubtitle = new HeaderBox({
      theme,
      title: () => "compact",
      subtitle: () => "subtitle row",
      bottomBorder: false,
    }).render(24);
    if (noBottomSubtitle.length !== 2 ||
        !noBottomSubtitle[0].startsWith("┌─ ") ||
        !noBottomSubtitle[1].includes("subtitle row") ||
        noBottomSubtitle[1].includes("│") ||
        noBottomSubtitle.some((line) => ptui0.visibleWidth(line) !== 24)) {
      console.error("FAIL HeaderBox no-bottom subtitle row:", JSON.stringify(noBottomSubtitle));
      process.exit(1);
    }
    const multilineHeader = new HeaderBox({
      theme,
      title: () => "line one\nline two",
      subtitle: () => "sub one\r\nsub two",
      rounded: true,
    }).render(40);
    if (multilineHeader.some((line) => /[\r\n]/.test(line)) ||
        !multilineHeader[0].includes("line one line two") ||
        !multilineHeader[1].includes("sub one sub two") ||
        multilineHeader.some((line) => ptui0.visibleWidth(line) !== 40)) {
      console.error("FAIL HeaderBox single-line normalization:", JSON.stringify(multilineHeader));
      process.exit(1);
    }
    for (const width of [1, 2, 5]) {
      const edgeRows = new HeaderBox({
        theme,
        title: () => "T",
        subtitle: () => "S",
        rounded: true,
      }).render(width);
      if (edgeRows.length !== 3 || edgeRows.some((line) => ptui0.visibleWidth(line) !== width)) {
        console.error(`FAIL HeaderBox narrow width ${width}:`, JSON.stringify(edgeRows));
        process.exit(1);
      }
    }
    const ansiTheme = {
      ...theme,
      fg: (_color, text) => `\x1b[35m${text}\x1b[0m`,
    };
    const ansiHeader = new HeaderBox({
      theme: ansiTheme,
      title: () => `long title ${'x'.repeat(100)}`,
      subtitle: () => "ansi subtitle",
      rounded: true,
    });
    const ansiRows = ansiHeader.render(24);
    if (ansiRows.some((line) => ptui0.visibleWidth(line) !== 24) ||
        ansiRows.some((line) => /[\r\n]/.test(line)) ||
        !ansiRows[0].includes("\x1b[35m")) {
      console.error("FAIL HeaderBox ANSI-aware truncation:", JSON.stringify(ansiRows));
      process.exit(1);
    }
    const switchTheme = {
      ...theme,
      fg: (color, text) => `[${color}]${text}`,
    };
    const switchHeader = new HeaderBox({
      theme,
      title: (activeTheme) => activeTheme.fg("accent", "X"),
    });
    switchHeader.setTheme(switchTheme);
    if (!switchHeader.render(24)[0].includes("[accent]X")) {
      console.error("FAIL HeaderBox setTheme should reskin callbacks");
      process.exit(1);
    }
    const { HeaderBox: HeaderBoxFromIndex } = await jiti.import("./src/index.ts");
    const indexRows = typeof HeaderBoxFromIndex === "function"
      ? new HeaderBoxFromIndex({ theme, title: () => "indexed" }).render(20)
      : [];
    if (indexRows.length === 0 || !indexRows[0].includes("indexed") ||
        ptui0.visibleWidth(indexRows[0]) !== 20) {
      console.error("FAIL HeaderBox should be exported from package entry");
      process.exit(1);
    }
  }
  {
    const content = { render: () => ["hello", "x".repeat(200), ""], invalidate: () => {} };
    const box = new BoxFrame({ theme, content });
    const out = box.render(30);
    if (!out[0].startsWith("┌") || !out[out.length - 1].startsWith("└")) {
      console.error("FAIL BoxFrame corners");
      process.exit(1);
    }
    if (out.some((l) => ptui0.visibleWidth(l) !== 30)) {
      console.error("FAIL BoxFrame width exactness:", out.map(ptui0.visibleWidth));
      process.exit(1);
    }
    if (!out[1].includes("│ hello") || !out[1].trimEnd().endsWith("│")) {
      console.error("FAIL BoxFrame padding/walls:", JSON.stringify(out[1]));
      process.exit(1);
    }
    if (ptui0.visibleWidth(out[2]) !== 30 || !out[2].includes("│")) {
      console.error("FAIL BoxFrame overlong line must truncate ANSI-safely");
      process.exit(1);
    }
    const round = new BoxFrame({ theme, content, rounded: true });
    if (!round.render(30)[0].startsWith("╭")) {
      console.error("FAIL BoxFrame rounded corners");
      process.exit(1);
    }
    const styled = { render: () => [theme.fg("error", "bad")], invalidate: () => {} };
    const bgBox = new BoxFrame({
      theme,
      content: styled,
      bg: (s) => `\u001b[44m${s}\u001b[0m`,
    });
    if (!bgBox.render(20)[1].includes("\u001b[44m")) {
      console.error("FAIL BoxFrame bg fill should paint the inner area");
      process.exit(1);
    }
    let calls = 0;
    const lines = new AnsiLines({ lines: () => { calls++; return ["a".repeat(50), "ok"]; } });
    const aout = lines.render(20);
    if (aout.some((l) => ptui0.visibleWidth(l) !== 20) || !aout[1].startsWith("ok")) {
      console.error("FAIL AnsiLines width contract");
      process.exit(1);
    }
    lines.render(20);
    if (calls !== 2) {
      console.error("FAIL AnsiLines must re-read lines each render");
      process.exit(1);
    }
    console.log("ok BoxFrame/HeaderBox chrome + AnsiLines bridge");
  }

  console.log("\nall smoke tests passed");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
