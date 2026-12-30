import { describe, expect, test } from "bun:test";
import { createThreadTitleService, sanitizeTitle, TITLE_PROMPT } from "../thread-title-service.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 15));

describe("thread title generation", () => {
  test("sanitizes quotes, prefixes, markdown, punctuation and length", () => {
    expect(sanitizeTitle("标题：**糖尿病大鼠模型**。 \n补充说明")).toBe("糖尿病大鼠模型");
    expect(sanitizeTitle("“Fix SQLite lock on startup.”")).toBe("Fix SQLite lock on startup");
    expect(sanitizeTitle('"Title: Fix login"')).toBe("Fix login");
    expect(sanitizeTitle("\n\n## Title: Codex WebUI 标题生成\nmore")).toBe("Codex WebUI 标题生成");
    expect(sanitizeTitle("标题：")).toBe("");
    expect(sanitizeTitle("")).toBe("");
    expect(sanitizeTitle(null as any)).toBe("");
    const long = sanitizeTitle("这是一个非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常长的标题");
    expect(Array.from(long).length).toBe(40);
  });

  test("samples full source context on turn 1 and turn 3 only and sets thread name", async () => {
    const calls: any[] = [];
    const request = async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === "thread/read") return { thread: { id: params.threadId, name: params.threadId === "t" && calls.filter(c => c.method === "thread/name/set").length > 0 ? (calls.filter(c => c.method === "thread/name/set").at(-1) as any)?.params.name : null } };
      if (method === "thread/sample") return { text: "糖尿病大鼠肾小球排查" };
      if (method === "thread/name/set") return {};
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });

    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "turn-1", status: "completed" } });
    await settle();
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "turn-2", status: "completed" } });
    await settle();
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "turn-3", status: "completed" } });
    await settle();
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "turn-4", status: "completed" } });
    await settle();

    const samples = calls.filter(c => c.method === "thread/sample");
    const sets = calls.filter(c => c.method === "thread/name/set");
    expect(samples.map(c => c.params.expectedTurnId)).toEqual(["turn-1", "turn-3"]);
    expect(sets.map(c => c.params)).toEqual([
      { threadId: "t", name: "糖尿病大鼠肾小球排查" },
      { threadId: "t", name: "糖尿病大鼠肾小球排查" },
    ]);
    expect(samples[0].params).toMatchObject({
      threadId: "t",
      model: "gpt-6-luna",
      effort: "low",
      disableMcp: true,
      stream: false,
      allowInProgressTurn: false,
      prompt: TITLE_PROMPT,
    });
  });

  test("never auto-overwrites manual or pre-existing names, including mid-sample renames", async () => {
    const sets: any[] = [];
    let name: string | null = "人工改的标题";
    const request = async (method: string, params: any) => {
      if (method === "thread/read") return { thread: { id: params.threadId, name } };
      if (method === "thread/sample") return { text: "自动标题" };
      if (method === "thread/name/set") { sets.push(params); name = params.name; return {}; }
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    service.handleNotification("turn/completed", { threadId: "pre", turn: { id: "t1", status: "completed" } });
    await settle();
    expect(sets.length).toBe(0);

    // Unnamed thread, external rename arrives while sampling -> sample finishes after rename.
    name = null;
    const sampleGate = deferred<{ text: string }>();
    const racingRequest = async (method: string, params: any) => {
      if (method === "thread/read") return { thread: { id: params.threadId, name } };
      if (method === "thread/sample") return sampleGate.promise;
      if (method === "thread/name/set") { sets.push(params); return {}; }
      return {};
    };
    const racing = createThreadTitleService({ request: racingRequest, autoEnabled: true });
    racing.handleNotification("turn/completed", { threadId: "race", turn: { id: "t1", status: "completed" } });
    await settle();
    name = "外部刚改的名字";
    racing.handleNotification("thread/name/updated", { threadId: "race", threadName: "外部刚改的名字" });
    sampleGate.resolve({ text: "慢速标题" });
    await settle();
    expect(sets.length).toBe(0);
  });

  test("drops stale sample if a new turn starts before sample finishes", async () => {
    const sets: any[] = [];
    const sampleGate = deferred<{ text: string }>();
    const request = async (method: string, params: any) => {
      if (method === "thread/read") return { thread: { id: params.threadId, name: null } };
      if (method === "thread/sample") return sampleGate.promise;
      if (method === "thread/name/set") { sets.push(params); return {}; }
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    service.handleNotification("turn/completed", { threadId: "s", turn: { id: "t1", status: "completed" } });
    await settle();
    service.handleNotification("turn/started", { threadId: "s", turn: { id: "t2" } });
    sampleGate.resolve({ text: "过时标题" });
    await settle();
    expect(sets).toEqual([]);
  });

  test("manual regeneration forces write on latest finished turn and deduplicates concurrent calls", async () => {
    const calls: string[] = [];
    let sampledTurn = "";
    let resolveSample!: (value: any) => void;
    const request = async (method: string, params: any) => {
      calls.push(method);
      if (method === "thread/resume") return { thread: { id: "old", name: "已有名字", ephemeral: false } };
      if (method === "thread/turns/list") return { data: [{ id: "t-int", status: "interrupted" }, { id: "t-done", status: "completed" }] };
      if (method === "thread/sample") { sampledTurn = params.expectedTurnId; return new Promise(r => { resolveSample = r; }); }
      if (method === "thread/name/set") return {};
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    const p1 = service.generateManual("old");
    const p2 = service.generateManual("old");
    await settle();
    expect(calls.filter(m => m === "thread/resume").length).toBe(1);
    expect(calls.filter(m => m === "thread/sample").length).toBe(1);
    expect(sampledTurn).toBe("t-int");
    resolveSample({ text: "人工触发的标题" });
    expect(await p1).toEqual({ ok: true, name: "人工触发的标题" });
    expect(await p2).toEqual({ ok: true, name: "人工触发的标题" });
  });

  test("manual regeneration returns 409 without sampling when latest turn is still running", async () => {
    const service = createThreadTitleService({
      request: async (method: string) => {
        if (method === "thread/resume") return { thread: { id: "busy", ephemeral: false } };
        if (method === "thread/turns/list") return { data: [{ id: "r1", status: "inProgress" }, { id: "c0", status: "completed" }] };
        throw new Error("must not sample behind an in-progress latest turn");
      },
    });
    const res = await service.generateManual("busy");
    expect(res.ok).toBe(false);
    expect(res.code).toBe(409);
  });

  test("ignores failed/interrupted turns and ephemeral threads for auto titles", async () => {
    const samples: any[] = [];
    const service = createThreadTitleService({
      autoEnabled: true,
      request: async (method: string, params: any) => {
        if (method === "thread/read") return { thread: { id: params.threadId, name: null, ephemeral: params.threadId === "eph" } };
        if (method === "thread/sample") { samples.push(params); return { text: "标题" }; }
        if (method === "thread/name/set") return {};
        return {};
      },
    });
    service.handleNotification("turn/completed", { threadId: "x", turn: { id: "f1", status: "failed" } });
    service.handleNotification("turn/completed", { threadId: "eph", turn: { id: "e1", status: "completed" } });
    await settle();
    expect(samples.length).toBe(0);
  });

  test("manual generation queued during an automatic sample returns structured manual result and dedupes manual callers", async () => {
    const autoGate = deferred<{ text: string }>();
    let sampleCount = 0;
    const sets: any[] = [];
    let currentName: string | null = null;
    const request = async (method: string, params: any) => {
      if (method === "thread/read") return { thread: { id: params.threadId, name: currentName } };
      if (method === "thread/resume") return { thread: { id: params.threadId, name: currentName, ephemeral: false } };
      if (method === "thread/turns/list") return { data: [{ id: "t1", status: "completed" }] };
      if (method === "thread/sample") {
        sampleCount++;
        if (sampleCount === 1) return autoGate.promise;
        return { text: "Manual final title" };
      }
      if (method === "thread/name/set") { sets.push(params); currentName = params.name; return {}; }
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t1", status: "completed" } });
    await settle();
    expect(sampleCount).toBe(1);

    const p1 = service.generateManual("t");
    const p2 = service.generateManual("t");
    autoGate.resolve({ text: "Auto title" });
    await settle();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ ok: true, name: "Manual final title" });
    expect(r2).toEqual({ ok: true, name: "Manual final title" });
    expect(sampleCount).toBe(2);
    expect(sets.map(s => s.name)).toEqual(["Manual final title"]); // superseded auto write is skipped when manual is queued
  });

  test("epoch is rechecked immediately before writeTitle after final readThread", async () => {
    const readGate = deferred<any>();
    let readCount = 0;
    const sets: any[] = [];
    const request = async (method: string, params: any) => {
      if (method === "thread/read") {
        readCount++;
        if (readCount === 2) return readGate.promise;
        return { thread: { id: params.threadId, name: null } };
      }
      if (method === "thread/sample") return { text: "Should not be written" };
      if (method === "thread/name/set") { sets.push(params); return {}; }
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t1", status: "completed" } });
    await settle();
    expect(readCount).toBe(2);
    service.handleNotification("turn/started", { threadId: "t", turn: { id: "t2" } });
    readGate.resolve({ thread: { id: "t", name: null } });
    await settle();
    expect(sets).toEqual([]);
  });

  test("retains third-turn trigger while first sample is pending and keeps two-attempt budget", async () => {
    const gates: Array<ReturnType<typeof deferred<{ text: string }>>> = [];
    const sampledTurns: string[] = [];
    const sets: string[] = [];
    let currentName: string | null = null;
    const request = async (method: string, params: any) => {
      if (method === "thread/read") return { thread: { id: params.threadId, name: currentName } };
      if (method === "thread/sample") {
        sampledTurns.push(params.expectedTurnId);
        const gate = deferred<{ text: string }>();
        gates.push(gate);
        return gate.promise;
      }
      if (method === "thread/name/set") { sets.push(params.name); currentName = params.name; return {}; }
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    const complete = (id: string) => service.handleNotification("turn/completed", { threadId: "t", turn: { id, status: "completed" } });
    complete("turn-1");
    await settle();
    complete("turn-2");
    complete("turn-3");
    await settle();
    expect(sampledTurns).toEqual(["turn-1"]);

    gates[0].resolve({ text: "First title" });
    await settle();
    expect(sampledTurns).toEqual(["turn-1", "turn-3"]);

    gates[1].resolve({ text: "Third turn title" });
    await settle();
    expect(sets).toEqual(["First title", "Third turn title"]);

    complete("turn-4");
    await settle();
    expect(sampledTurns.length).toBe(2);
    expect(sets.length).toBe(2);
  });

  test("disables further automatic sampling without affecting chat when method or model is unavailable", async () => {
    for (const errMsg of ["unknown variant `thread/sample`", "model gpt-6-luna not found"]) {
      let sampleCalls = 0;
      const service = createThreadTitleService({
        autoEnabled: true,
        request: async (method: string, params: any) => {
          if (method === "thread/read") return { thread: { id: params.threadId, name: null } };
          if (method === "thread/sample") { sampleCalls++; throw new Error(errMsg); }
          if (method === "thread/name/set") throw new Error("must not write after unavailable sample");
          return {};
        },
      });
      service.handleNotification("turn/completed", { threadId: "t1", turn: { id: "a1", status: "completed" } });
      await settle();
      service.handleNotification("turn/completed", { threadId: "t2", turn: { id: "b1", status: "completed" } });
      service.handleNotification("turn/completed", { threadId: "t1", turn: { id: "a2", status: "completed" } });
      service.handleNotification("turn/completed", { threadId: "t1", turn: { id: "a3", status: "completed" } });
      await settle();
      expect(sampleCalls).toBe(1);
    }
  });

  test("defaults autoEnabled to false (opt-in) at service level", async () => {
    let samples = 0;
    const service = createThreadTitleService({
      request: async (method: string) => { if (method === "thread/sample") samples++; return { text: "title" }; },
    });
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t1", status: "completed" } });
    await settle();
    expect(samples).toBe(0);
  });

  test("manual request preempts queued third-turn auto retry and stays final even when auto retry started concurrently", async () => {
    let currentName: string | null = null;
    const sets: string[] = [];
    const sampledIds: string[] = [];
    let sample0Resolved = false;
    let postSample0Reads = 0;
    const sample0Gate = deferred<{ text: string }>();
    const auto2ReadGate = deferred<any>();

    const request = async (method: string, params: any) => {
      if (method === "thread/read") {
        if (!sample0Resolved) return { thread: { id: params.threadId, name: currentName } };
        postSample0Reads++;
        if (postSample0Reads === 1) return { thread: { id: params.threadId, name: currentName } };
        if (postSample0Reads === 2) return auto2ReadGate.promise;
        return { thread: { id: params.threadId, name: currentName } };
      }
      if (method === "thread/resume") return { thread: { id: params.threadId, name: currentName, ephemeral: false } };
      if (method === "thread/turns/list") return { data: [{ id: "manual-target-turn", status: "completed" }] };
      if (method === "thread/sample") {
        sampledIds.push(params.expectedTurnId);
        if (params.expectedTurnId === "t1") {
          return sample0Gate.promise.then(v => { sample0Resolved = true; return v; });
        }
        if (params.expectedTurnId === "manual-target-turn") return { text: "Manual title" };
        return { text: "Late auto title" };
      }
      if (method === "thread/name/set") { sets.push(params.name); currentName = params.name; return {}; }
      return {};
    };

    const service = createThreadTitleService({ request, autoEnabled: true });
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t1", status: "completed" } });
    await settle();
    expect(sampledIds).toEqual(["t1"]);
    const manualPromise = service.generateManual("t");
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t2", status: "completed" } });
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t3", status: "completed" } });
    sample0Gate.resolve({ text: "Early auto title" });

    const manualResult = await Promise.race([
      manualPromise,
      new Promise(resolve => setTimeout(() => resolve({ timeout: true }), 500)),
    ]);
    expect(manualResult).toEqual({ ok: true, name: "Manual title" });

    auto2ReadGate.resolve({ thread: { id: "t", name: currentName } });
    await settle();

    expect(currentName).toBe("Manual title");
    expect(sets.at(-1)).toBe("Manual title");
    expect(sampledIds).toEqual(["t1", "manual-target-turn"]);

    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t4", status: "completed" } });
    await settle();
    expect(currentName).toBe("Manual title");
  });

  test("auto work does not start while manual name write is pending, and late auto never overwrites manual", async () => {
    let nameWriteGate = deferred<any>();
    let currentName: string | null = null;
    const sampleTurns: string[] = [];
    const request = async (method: string, params: any) => {
      if (method === "thread/read") return { thread: { id: params.threadId, name: currentName } };
      if (method === "thread/resume") return { thread: { id: params.threadId, name: currentName, ephemeral: false } };
      if (method === "thread/turns/list") return { data: [{ id: "t1", status: "completed" }] };
      if (method === "thread/sample") { sampleTurns.push(params.expectedTurnId); return { text: params.threadId === "t" && sampleTurns.length === 1 ? "Manual title" : "Auto title" }; }
      if (method === "thread/name/set") {
        if (params.name === "Manual title") await nameWriteGate.promise;
        currentName = params.name;
        return {};
      }
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    const manualP = service.generateManual("t");
    await settle();
    // Manual is inside thread/name/set; fire turn 1 completion which would otherwise trigger auto sample.
    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t1", status: "completed" } });
    await settle();
    nameWriteGate.resolve({});
    const res = await manualP;
    expect(res).toEqual({ ok: true, name: "Manual title" });
    await settle();
    expect(sampleTurns).toEqual(["t1"]);
    expect(currentName).toBe("Manual title");
  });

  test("external rename arriving during manual sample is not overwritten and keeps manualNamed protection", async () => {
    const sampleGate = deferred<{ text: string }>();
    let currentName: string | null = "Old name";
    const sets: string[] = [];
    let sampleCalls = 0;
    const request = async (method: string, params: any) => {
      if (method === "thread/read") return { thread: { id: params.threadId, name: currentName } };
      if (method === "thread/resume") return { thread: { id: params.threadId, name: currentName, ephemeral: false } };
      if (method === "thread/turns/list") return { data: [{ id: "t1", status: "completed" }] };
      if (method === "thread/sample") { sampleCalls++; if (sampleCalls === 1) return sampleGate.promise; return { text: "Should not overwrite external" }; }
      if (method === "thread/name/set") { sets.push(params.name); currentName = params.name; return {}; }
      return {};
    };
    const service = createThreadTitleService({ request, autoEnabled: true });
    const manualP = service.generateManual("t");
    await settle();
    currentName = "External rename";
    service.handleNotification("thread/name/updated", { threadId: "t", threadName: "External rename" });
    sampleGate.resolve({ text: "Stale manual sample" });
    const res = await manualP;
    expect(res.ok).toBe(false);
    expect(currentName).toBe("External rename");
    expect(sets).toEqual([]);

    service.handleNotification("turn/completed", { threadId: "t", turn: { id: "t2", status: "completed" } });
    await settle();
    expect(currentName).toBe("External rename");
  });
});
