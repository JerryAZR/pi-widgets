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
    const messages = [
      { role: "user", content: [{ type: "text", text: "summarize auth" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", text: "hmm" },
          { type: "text", text: "Checking **auth** now." },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "toolCall", toolCallId: "tc1", toolName: "read", arguments: { path: "src/auth.ts" } },
        ],
      },
      { role: "toolResult", content: [{ type: "text", text: "42 lines" }], isError: false },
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
    let steered = undefined;
    let stopped = false;
    const makeViewer = (bodyLines = 30) =>
      new SessionViewer({
        title: "T",
        source,
        theme,
        keybindings: kb,
        tui: { requestRender: () => renders++ },
        done: () => {
          closed = true;
        },
        onSteer: (m) => {
          steered = m;
        },
        onStop: () => {
          stopped = true;
        },
        maxBodyLines: bodyLines,
      });
    let v = makeViewer(30); // tall enough to show the whole transcript
    v.focused = true;
    const full = v.render(70).join("\n");
    for (const needle of ["> summarize auth", "· thinking", "auth", "read", "⎿ 42 lines"]) {
      if (!full.includes(needle)) {
        console.error(`FAIL viewer missing ${JSON.stringify(needle)}:`, JSON.stringify(full));
        process.exit(1);
      }
    }
    // scroll up breaks follow; End re-enables it (small window forces scrollability)
    const sv = makeViewer(4);
    const tailWindow = sv.render(70).join("\n");
    sv.handleInput("\x1b[A");
    const scrolled = sv.render(70).join("\n");
    if (scrolled === tailWindow) {
      console.error("FAIL scroll-up should move the window");
      process.exit(1);
    }
    sv.handleInput("\x1b[F"); // End
    if (sv.render(70).join("\n") !== tailWindow) {
      console.error("FAIL End should restore the tail window");
      process.exit(1);
    }
    sv.dispose();
    // steering composer: s opens, text types, enter submits and closes
    v.handleInput("s");
    if (!v.render(70).join("\n").includes("steer message")) {
      console.error("FAIL composer should be visible");
      process.exit(1);
    }
    v.handleInput("hi there");
    v.handleInput("\r");
    if (steered !== "hi there") {
      console.error("FAIL onSteer payload:", steered);
      process.exit(1);
    }
    if (v.render(70).join("\n").includes("steer message")) {
      console.error("FAIL composer should close after submit");
      process.exit(1);
    }
    // stop key
    v.handleInput("x");
    if (!stopped) {
      console.error("FAIL x should call onStop");
      process.exit(1);
    }
    // source changes drive requestRender until dispose
    const before = renders;
    for (const l of [...listeners]) l();
    if (renders !== before + 1) {
      console.error("FAIL subscription should requestRender");
      process.exit(1);
    }
    v.dispose();
    for (const l of [...listeners]) l();
    if (renders !== before + 1) {
      console.error("FAIL dispose should unsubscribe");
      process.exit(1);
    }
    // esc closes
    v = makeViewer();
    v.handleInput("\x1b");
    if (!closed) {
      console.error("FAIL esc should close");
      process.exit(1);
    }
    console.log("ok SessionViewer render/scroll/steer/stop/dispose/close");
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
      .map((b) => b.toolName);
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
      maxBodyLines: 40,
    });
    dv.render(70); // populate lastLineCount before scrolling
    dv.handleInput("\x1b[H"); // Home — the review phase pushes ▸ find out of the tail window
    const rendered = dv.render(70).join("\n");
    for (const needle of ["▸ find", "▸ read", "▸ grep", "▸ ls", "⎿ "]) {
      if (!rendered.includes(needle)) {
        console.error(`FAIL demo viewer missing ${needle}`);
        process.exit(1);
      }
    }
    // every rendered line pads to the full width, inside a full box with
    // inner padding — overlays must not let the transcript bleed through, and
    // content must not sit flush against the overlay edge
    const ptui = await jiti.import("@earendil-works/pi-tui");
    const padded = dv.render(70);
    if (padded.some((l) => ptui.visibleWidth(l) !== 70)) {
      console.error("FAIL viewer lines must pad to full width");
      process.exit(1);
    }
    if (!padded[0].startsWith("┌") || !padded[padded.length - 1].startsWith("└")) {
      console.error("FAIL dialog must draw a full box");
      process.exit(1);
    }
    if (!padded.slice(1, -1).every((l) => l.startsWith("│ "))) {
      console.error("FAIL dialog content needs side borders + inner padding");
      process.exit(1);
    }
    console.log("ok viewer lines pad to full width inside a full box");
    dv.dispose();
    console.log("ok demo session runs real read-only tools end-to-end");
  }

  // --- BoxFrame / AnsiLines ---
  const { AnsiLines, BoxFrame } = await jiti.import("./src/box-frame.ts");
  const ptui0 = await jiti.import("@earendil-works/pi-tui");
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
    console.log("ok BoxFrame corners/width/truncate/rounded/bg + AnsiLines bridge");
  }

  console.log("\nall smoke tests passed");
})().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
