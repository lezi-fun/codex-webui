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
    const service = createThreadTitleService({ request });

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
    const service = createThreadTitleService({ request });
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
    const racing = createThreadTitleService({ request: racingRequest });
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
    const service = createThreadTitleService({ request });
    service.handleNotification("turn/completed", { threadId: "s", turn: { id: "t1", status: "completed" } });
    await settle();
    service.handleNotification("turn/started", { threadId: "s", turn: { id: "t2" } });
    sampleGate.resolve({ text: "过时标题" });
    await settle();
    expect(sets).toEqual([]);
  });

  test("manual regeneration forces write, resumes thread, and deduplicates concurrent calls", async () => {
    const calls: string[] = [];
    let resolveSample!: (value: any) => void;
    const request = async (method: string, _params: any) => {
      calls.push(method);
      if (method === "thread/resume") return { thread: { id: "old", name: "已有名字", ephemeral: false } };
      if (method === "thread/turns/list") return { data: [{ id: "latest-running", status: "inProgress" }, { id: "t-done", status: "completed" }] };
      if (method === "thread/sample") return new Promise(r => { resolveSample = r; });
      if (method === "thread/name/set") return {};
      return {};
    };
    const service = createThreadTitleService({ request });
    const p1 = service.generateManual("old");
    const p2 = service.generateManual("old");
    await settle();
    expect(calls.filter(m => m === "thread/resume").length).toBe(1);
    expect(calls.filter(m => m === "thread/sample").length).toBe(1);
    resolveSample({ text: "人工触发的标题" });
    expect(await p1).toEqual({ ok: true, name: "人工触发的标题" });
    expect(await p2).toEqual({ ok: true, name: "人工触发的标题" });

    const noTurns = createThreadTitleService({
      request: async (method: string) => {
        if (method === "thread/resume") return { thread: { id: "empty", ephemeral: false } };
        if (method === "thread/turns/list") return { data: [{ id: "r1", status: "inProgress" }] };
        throw new Error("should not sample");
      },
    });
    const res = await noTurns.generateManual("empty");
    expect(res.ok).toBe(false);
    expect(res.code).toBe(409);
  });

  test("ignores failed/interrupted turns and ephemeral threads for auto titles", async () => {
    const samples: any[] = [];
    const service = createThreadTitleService({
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
});
