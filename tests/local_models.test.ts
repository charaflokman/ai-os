/**
 * AI OS Core — Local Models Manager unit tests (Phase 3, Step 2).
 *
 * The manager talks to Ollama/LM Studio over injected fetch only; these
 * tests exercise health, listing, background NDJSON pulls (including
 * chunk-split lines and error events) and deletion with honest results
 * for every failure mode.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LocalModelsManager, type LocalRuntimeSpec } from "../src/core/localModels.ts";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

/** Build a streaming NDJSON body delivered in fixed-size chunks to prove line buffering. */
function chunkedNdjson(lines: unknown[], chunkBytes = 7): Response {
  const encoder = new TextEncoder();
  const payload = encoder.encode(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < payload.byteLength; offset += chunkBytes) {
        controller.enqueue(payload.slice(offset, offset + chunkBytes));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

function fakeFetch(handlers: Record<string, () => Response>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const handler = handlers[url];
    if (!handler) throw new Error(`unhandled fetch: ${url}`);
    return handler();
  }) as typeof fetch;
}

const OLLAMA: LocalRuntimeSpec[] = [{ runtimeId: "ollama", kind: "ollama", baseUrl: "http://localhost:11434" }];

describe("LocalModelsManager — health & listing", () => {
  it("health counts models only when the runtime responds, honest failures otherwise", async () => {
    const manager = new LocalModelsManager(OLLAMA, fakeFetch({ "http://localhost:11434/api/tags": () => jsonResponse({ models: [{ name: "a" }, { name: "b" }] }) }));
    const health = await manager.health();
    assert.equal(health.length, 1);
    assert.equal(health[0].running, true);
    assert.equal(health[0].modelCount, 2);
    assert.equal(health[0].detail, "ok");
  });

  it("health reports http_N and unreachable without throwing", async () => {
    const manager = new LocalModelsManager(OLLAMA, fakeFetch({ "http://localhost:11434/api/tags": () => new Response("down", { status: 503 }) }));
    const health = await manager.health();
    assert.equal(health[0].running, false);
    assert.equal(health[0].detail, "http_503");

    const offline = new LocalModelsManager(OLLAMA, () => {
      throw new Error("ECONNREFUSED");
    });
    const offlineHealth = await offline.health();
    assert.equal(offlineHealth[0].running, false);
    assert.equal(offlineHealth[0].detail, "unreachable");
  });

  it("lists LM Studio models from the OpenAI-shaped endpoint with converted timestamps", async () => {
    const lmstudio: LocalRuntimeSpec[] = [{ runtimeId: "lmstudio", kind: "lmstudio", baseUrl: "http://localhost:1234" }];
    const manager = new LocalModelsManager(lmstudio, fakeFetch({ "http://localhost:1234/v1/models": () => jsonResponse({ data: [{ id: "gemma-3-4b", created: 1_752_600_000 }] }) }));
    const models = await manager.listInstalledModels();
    assert.equal(models.length, 1);
    assert.equal(models[0].name, "gemma-3-4b");
    assert.equal(models[0].runtimeId, "lmstudio");
    assert.equal(models[0].sizeBytes, null);
    assert.ok(models[0].modifiedAt, "created seconds converted to ISO");
  });

  it("skips offline runtimes silently while keeping reachable results", async () => {
    const both: LocalRuntimeSpec[] = [
      { runtimeId: "ollama", kind: "ollama", baseUrl: "http://localhost:11434" },
      { runtimeId: "lmstudio", kind: "lmstudio", baseUrl: "http://localhost:1234" },
    ];
    const manager = new LocalModelsManager(both, fakeFetch({ "http://localhost:11434/api/tags": () => jsonResponse({ models: [{ name: "llama3.3:8b", size: 5e9 }] }) }));
    const models = await manager.listInstalledModels();
    assert.deepEqual(models.map((m) => m.name), ["llama3.3:8b"]);
  });
});

describe("LocalModelsManager — pulls", () => {
  function pullManager(lines: unknown[]): LocalModelsManager {
    return new LocalModelsManager(OLLAMA, fakeFetch({ "http://localhost:11434/api/pull": () => chunkedNdjson(lines) }));
  }

  it("streams NDJSON progress to a terminal done session with 100%", async () => {
    const manager = pullManager([
      { status: "pulling manifest" },
      { status: "downloading", completed: 25, total: 100 },
      { status: "downloading", completed: 100, total: 100 },
      { status: "success" },
    ]);
    const started = manager.startPull("llama3.3");
    assert.equal(started.started, true);
    for (let i = 0; i < 50; i += 1) {
      const progress = manager.pullProgress("llama3.3");
      if (progress?.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const progress = manager.pullProgress("llama3.3");
    assert.equal(progress?.status, "done");
    assert.equal(progress?.percent, 100);
  });

  it("handles JSON lines split across stream chunks (buffered parsing)", async () => {
    const manager = pullManager([
      { status: "downloading", completed: 10, total: 40 },
      { status: "downloading", completed: 20, total: 40 },
      { status: "success" },
    ]);
    const started = manager.startPull("qwen2.5-coder");
    assert.equal(started.started, true);
    for (let i = 0; i < 50; i += 1) {
      const progress = manager.pullProgress("qwen2.5-coder");
      if (progress?.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const progress = manager.pullProgress("qwen2.5-coder");
    assert.equal(progress?.status, "done");
    assert.equal(progress?.percent, 100);
  });

  it("converts completed/total into a bounded percent", async () => {
    const manager = pullManager([
      { status: "downloading", completed: 150, total: 100 },
      { status: "success" },
    ]);
    manager.startPull("phi4");
    for (let i = 0; i < 50; i += 1) {
      if (manager.pullProgress("phi4")?.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const progress = manager.pullProgress("phi4");
    assert.equal(progress?.status, "done");
    assert.equal(progress?.percent, 100);
  });

  it("an error event fails the session with the runtime message", async () => {
    const manager = pullManager([{ error: "pull model manifest: not found" }]);
    manager.startPull("no-such-model");
    for (let i = 0; i < 50; i += 1) {
      if (manager.pullProgress("no-such-model")?.status === "error") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const progress = manager.pullProgress("no-such-model");
    assert.equal(progress?.status, "error");
    assert.match(progress?.error ?? "", /not found/);
  });

  it("a stream ending without success still completes (done), an http failure errors honestly", async () => {
    const clean = pullManager([{ status: "downloading", completed: 40, total: 40 }]);
    clean.startPull("gemma3");
    for (let i = 0; i < 50; i += 1) {
      if (clean.pullProgress("gemma3")?.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(clean.pullProgress("gemma3")?.status, "done");

    const failing = new LocalModelsManager(OLLAMA, fakeFetch({ "http://localhost:11434/api/pull": () => new Response("error", { status: 500 }) }));
    failing.startPull("gemma3");
    for (let i = 0; i < 50; i += 1) {
      if (failing.pullProgress("gemma3")?.status === "error") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(failing.pullProgress("gemma3")?.status, "error");
    assert.equal(failing.pullProgress("gemma3")?.error, "http_500");
  });

  it("refuses duplicate pulls and reports a missing ollama runtime honestly", async () => {
    const manager = pullManager([]);
    assert.equal(manager.startPull("llama3.3").started, true);
    const duplicate = manager.startPull("llama3.3");
    assert.equal(duplicate.started, false);
    assert.equal(duplicate.session.status, "downloading");

    const noOllama = new LocalModelsManager([{ runtimeId: "lmstudio", kind: "lmstudio", baseUrl: "http://localhost:1234" }], fakeFetch({}));
    const refused = noOllama.startPull("llama3.3");
    assert.equal(refused.started, false);
    assert.equal(refused.session.status, "error");
    assert.equal(refused.session.error, "no_ollama_runtime");
  });
});

describe("LocalModelsManager — delete", () => {
  it("deletes on 2xx and reports honest failures otherwise", async () => {
    const ok = new LocalModelsManager(OLLAMA, fakeFetch({ "http://localhost:11434/api/delete": () => jsonResponse({ status: "success" }) }));
    assert.deepEqual(await ok.deleteModel("llama3.3"), { deleted: true, message: "ok" });

    const denied = new LocalModelsManager(OLLAMA, fakeFetch({ "http://localhost:11434/api/delete": () => new Response("unauthorized", { status: 401 }) }));
    assert.deepEqual(await denied.deleteModel("llama3.3"), { deleted: false, message: "http_401" });

    const unreachable = new LocalModelsManager(OLLAMA, () => {
      throw new Error("ECONNREFUSED");
    });
    assert.deepEqual(await unreachable.deleteModel("llama3.3"), { deleted: false, message: "unreachable" });

    const noOllama = new LocalModelsManager([{ runtimeId: "lmstudio", kind: "lmstudio", baseUrl: "http://localhost:1234" }], fakeFetch({}));
    assert.deepEqual(await noOllama.deleteModel("llama3.3"), { deleted: false, message: "no_ollama_runtime" });
  });
});
