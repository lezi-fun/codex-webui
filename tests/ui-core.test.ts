import { createThreadModelSettings, extractThreadModelSettings, incompatibleThreadEffort } from "../public/thread-model-settings.js";
import { describe, expect, test } from "bun:test";
import { DEFAULT_TURN_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, createTurnWindow, filterAppModels, getComposerAutocomplete, resolveComposerPlaceholder, selectModelState } from "../public/ui-core.js";

describe("conversation turn window", () => {
  test("uses a small default page for fast first paint", () => {
    expect(DEFAULT_TURN_PAGE_SIZE).toBe(5);
  });

  test("opens a long conversation with only the newest turns", () => {
    const turns = Array.from({ length: 2693 }, (_, i) => ({ id: `turn-${i}` }));
    const view = createTurnWindow(turns, 80);
    expect(view.visible).toHaveLength(80);
    expect(view.visible[0].id).toBe("turn-2613");
    expect(view.hiddenCount).toBe(2613);
  });

  test("loads an older page without losing the newest turns", () => {
    const turns = Array.from({ length: 200 }, (_, i) => ({ id: `turn-${i}` }));
    const first = createTurnWindow(turns, 80);
    const second = createTurnWindow(turns, 80, first.start, 80);
    expect(second.visible).toHaveLength(160);
    expect(second.visible[0].id).toBe("turn-40");
    expect(second.visible.at(-1)?.id).toBe("turn-199");
    expect(second.hiddenCount).toBe(40);
  });
});

describe("latest request gate", () => {
  test("invalidates an older async response when a new request starts", () => {
    const gate = createLatestRequestGate();
    const oldRequest = gate.next();
    const currentRequest = gate.next();
    expect(gate.isCurrent(oldRequest)).toBe(false);
    expect(gate.isCurrent(currentRequest)).toBe(true);
  });
});

describe("model selection", () => {
  test("keeps the full catalog for the desktop model picker", () => {
    const models = [
      { model: "gpt-6-astra", displayName: "GPT-6-Astra" },
      { model: "o3", displayName: "o3" },
      { model: "codex-mini", displayName: "Codex Mini" },
      { id: "gpt-6.1-sol", displayName: "GPT-6.1-Sol" },
      { id: "group/fast", displayName: "Fast routing group" },
    ];
    expect(filterAppModels(models)).toEqual(models);
    expect(filterAppModels(models)).not.toBe(models);
    expect(filterAppModels(null)).toEqual([]);
  });

  test("selects a model and its advertised default effort", () => {
    const models = [
      { model: "gpt-6-luna", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
      { model: "gpt-6.1-sol", defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "xhigh" }] },
    ];
    expect(selectModelState(models, "gpt-6.1-sol")).toEqual({ model: "gpt-6.1-sol", effort: "low", efforts: ["low", "xhigh"] });
  });

  test("falls back to the catalog default when saved model is missing", () => {
    const models = [
      { model: "gpt-6-astra", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
    ];
    expect(selectModelState(models, "removed-model").model).toBe("gpt-6-astra");
  });
});

describe("composer placeholder", () => {
  test("matches the native state priority and follow-up variants", () => {
    expect(resolveComposerPlaceholder({ isGoalModeActive: true, isPlanModeActive: true })).toBe("Describe your goal, define measurable outcomes for best results");
    expect(resolveComposerPlaceholder({ isPlanModeActive: true })).toBe("Describe your task to generate a plan...");
    expect(resolveComposerPlaceholder({ placeholderText: "Waiting for worktree setup…" })).toBe("Waiting for worktree setup…");
    expect(resolveComposerPlaceholder({ followUpType: "local", composerMode: "local" })).toBe("Ask for follow-up changes");
    expect(resolveComposerPlaceholder({ followUpType: "local", composerMode: "local", isBackgroundSubagentsPanelVisible: true })).toBe("Ask for follow up changes or @ to tag an agent");
    expect(resolveComposerPlaceholder({ followUpType: "cloud", composerMode: "local" })).toBe("Create a new local task that references this cloud task");
    expect(resolveComposerPlaceholder({ followUpType: "cloud", composerMode: "cloud", cloudStartingState: "working-tree" })).toBe("Create a new cloud task that includes your current code and will reference this task");
    expect(resolveComposerPlaceholder({ composerMode: "cloud" })).toBe("Ask Codex to do anything in the cloud");
    expect(resolveComposerPlaceholder({ isHome: true, composerMode: "local" })).toBe("Do anything");
  });
});

describe("composer autocomplete", () => {
  test("recognizes slash commands only in the leading composer token", () => {
    expect(getComposerAutocomplete("/pla", 4)).toEqual({ type: "slash", query: "pla", start: 0, end: 4 });
    expect(getComposerAutocomplete("  /model", 8)).toEqual({ type: "slash", query: "model", start: 2, end: 8 });
    expect(getComposerAutocomplete("explain /plan", 13)).toBeNull();
  });

  test("recognizes an at mention at the cursor and replaces only that token", () => {
    const match = getComposerAutocomplete("review @pack next", 12);
    expect(match).toEqual({ type: "mention", query: "pack", start: 7, end: 12 });
    expect(applyComposerSuggestion("review @pack next", match!, "@package.json")).toEqual({ text: "review @package.json next", cursor: 20 });
  });

  test("adds a trailing space when completing at the end", () => {
    const slash = getComposerAutocomplete("/plan", 5)!;
    expect(applyComposerSuggestion("/plan", slash, "/plan")).toEqual({ text: "/plan ", cursor: 6 });
  });
});


describe("thread-scoped model overrides", () => {
  test("validates explicit effort against the actual target model, never inferred defaults", () => {
    const models=[{model:"B",supportedReasoningEfforts:[{reasoningEffort:"low"},{reasoningEffort:"medium"}]}];
    expect(incompatibleThreadEffort({effort:"high"},{model:"B"},models)).toBe(true);
    expect(incompatibleThreadEffort({model:"A",effort:"high"},{model:"B"},models)).toBe(false);
    expect(incompatibleThreadEffort({model:"B",effort:"medium"},{model:"A"},models)).toBe(false);
    expect(incompatibleThreadEffort({},{model:"B",effort:"high"},models)).toBe(false);
    expect(incompatibleThreadEffort({effort:"high"},{model:"unknown"},models)).toBe(false);
  });
  test("uses the native read/resume/signal shapes and distinguishes unset from unavailable", () => {
    expect(extractThreadModelSettings({thread:{model:"A",reasoningEffort:"xhigh"}})).toEqual({model:"A",effort:"xhigh"});
    expect(extractThreadModelSettings({thread:{model:null},model:"B",reasoningEffort:null})).toEqual({model:"B",effort:null});
    expect(extractThreadModelSettings({threadId:"one",threadSettings:{model:"C",effort:"low"}})).toEqual({model:"C",effort:"low"});
    expect(extractThreadModelSettings({thread:{modelProvider:"openai"}})).toEqual({});
  });
  test("a newer event wins over a slow read and edits survive until accepted", () => {
    const s=createThreadModelSettings(), older=s.beginRequest("one");
    s.receive("one",{model:"B",effort:"medium"});
    s.receive("one",{model:"A",effort:"low"},older);
    s.edit("one","effort","high");
    const sent=s.capture("one"), sentAt=s.beginRequest("one");
    expect(sent.params).toEqual({effort:"high"});
    expect(s.capture("two").params).toEqual({});
    s.edit("one","effort","high"); // fresh intent, even if the value is the same
    s.receive("one",{model:"C",effort:"low"});
    s.accepted(sent,sentAt);
    expect(s.view("one")).toEqual({model:"C",effort:"high"});
    expect(s.capture("one").params).toEqual({effort:"high"});
    s.accepted(s.capture("one"),s.beginRequest("one"));
    expect(s.capture("one").params).toEqual({});
  });
});
