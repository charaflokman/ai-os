/**
 * AI OS Desktop — JARVIS IPC integration tests (headless).
 *
 * Verifies JARVIS mode, memory, recommendation, and learning channels
 * over the pure DesktopService IPC dispatch layer.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { DesktopService } from "../service/appService.ts";
import { dispatch } from "../ipc/handlers.ts";

let ROOT_COUNTER = 0;

async function freshRoot(): Promise<string> {
  ROOT_COUNTER += 1;
  const root = join(tmpdir(), `aios_jarvis_ipc_${Date.now().toString(36)}_${ROOT_COUNTER}`);
  await mkdir(root, { recursive: true });
  return root;
}

async function service(): Promise<DesktopService> {
  const s = new DesktopService(await freshRoot(), "phase1");
  await s.start();
  return s;
}

describe("desktop JARVIS IPC — modes and selector", () => {
  it("getMode, listModes, switchMode lifecycle over IPC", async () => {
    const s = await service();
    try {
      // 1. Get initial mode (GENERAL)
      const modeResult = await dispatch(s, "jarvis.getMode", {});
      assert.equal(modeResult.ok, true);
      if (modeResult.ok) {
        const modeData = modeResult.data as { id: string; name: string };
        assert.equal(modeData.id, "GENERAL");
      }

      // 2. List all registered modes
      const listResult = await dispatch(s, "jarvis.listModes", {});
      assert.equal(listResult.ok, true);
      if (listResult.ok) {
        const listData = listResult.data as Array<{ id: string; isActive: boolean }>;
        assert.equal(listData.length, 8);
        const generalMode = listData.find((m) => m.id === "GENERAL");
        assert.ok(generalMode?.isActive);
      }

      // 3. Switch mode to DEVELOPMENT
      const switchResult = await dispatch(s, "jarvis.switchMode", { modeId: "DEVELOPMENT" });
      assert.equal(switchResult.ok, true);
      if (switchResult.ok) {
        const switchData = switchResult.data as { id: string; isActive: boolean };
        assert.equal(switchData.id, "DEVELOPMENT");
      }

      // Verify active mode updated in backend
      const checkResult = await dispatch(s, "jarvis.getMode", {});
      assert.equal(checkResult.ok, true);
      if (checkResult.ok) {
        const checkData = checkResult.data as { id: string };
        assert.equal(checkData.id, "DEVELOPMENT");
      }
    } finally {
      await rm(s.root, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("switchMode rejects malformed modeId", async () => {
    const s = await service();
    try {
      const result = await dispatch(s, "jarvis.switchMode", { modeId: "" });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.code, "VALIDATION_FAILED");
      }
    } finally {
      await rm(s.root, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe("desktop JARVIS IPC — memory CRUD", () => {
  it("addMemory -> listMemories -> deleteMemory over IPC", async () => {
    const s = await service();
    try {
      // 1. Initial list empty
      const listEmpty = await dispatch(s, "jarvis.listMemories", {});
      assert.equal(listEmpty.ok, true);
      if (listEmpty.ok) {
        assert.equal((listEmpty.data as any[]).length, 0);
      }

      // 2. Add memory
      const addResult = await dispatch(s, "jarvis.addMemory", {
        type: "USER_PREFERENCE",
        content: "Prefers local Ollama models",
        source: "USER",
        confidence: "CONFIRMED",
        scope: "USER",
        tags: ["local", "ollama"],
      });
      assert.equal(addResult.ok, true);
      const addedId = addResult.ok ? (addResult.data as { id: string }).id : "";
      assert.ok(addedId.startsWith("mem_"));

      // 3. List contains added memory
      const listResult = await dispatch(s, "jarvis.listMemories", {});
      assert.equal(listResult.ok, true);
      if (listResult.ok) {
        const data = listResult.data as any[];
        assert.equal(data.length, 1);
        assert.equal(data[0].id, addedId);
        assert.equal(data[0].content, "Prefers local Ollama models");
      }

      // 4. Delete memory
      const deleteResult = await dispatch(s, "jarvis.deleteMemory", { id: addedId });
      assert.equal(deleteResult.ok, true);

      // Verify empty list again
      const listEmpty2 = await dispatch(s, "jarvis.listMemories", {});
      assert.equal(listEmpty2.ok, true);
      if (listEmpty2.ok) {
        assert.equal((listEmpty2.data as any[]).length, 0);
      }
    } finally {
      await rm(s.root, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("addMemory rejects secret content", async () => {
    const s = await service();
    try {
      const result = await dispatch(s, "jarvis.addMemory", {
        type: "IMPORTANT_FACT",
        content: "My key is sk-1234567890abcdef",
        source: "USER",
        confidence: "HIGH",
        scope: "USER",
        tags: [],
      });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.code, "INTERNAL"); // surfaces as classified internal error/reject
      }
    } finally {
      await rm(s.root, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe("desktop JARVIS IPC — recommendations & learnings", () => {
  it("getRecommendations returns explainable options and lists learnings", async () => {
    const s = await service();
    try {
      // 1. Get recommendations
      const recsResult = await dispatch(s, "jarvis.getRecommendations", {
        privacyLevel: "LOCAL_ONLY",
        taskType: "simple",
      });
      assert.equal(recsResult.ok, true);
      if (recsResult.ok) {
        const recs = recsResult.data as any[];
        assert.ok(recs.length > 0);
        const first = recs[0];
        assert.ok(first.id);
        assert.ok(first.text);
        assert.ok(Array.isArray(first.explanations));
        assert.ok(typeof first.score === "number");
      }

      // 2. List learnings
      const learningsResult = await dispatch(s, "jarvis.listLearnings", {});
      assert.equal(learningsResult.ok, true);
      if (learningsResult.ok) {
        const learnings = learningsResult.data as any[];
        assert.ok(Array.isArray(learnings));
      }
    } finally {
      await rm(s.root, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});

describe("desktop JARVIS IPC — Hugging Face discovery", () => {
  it("discoverHfModels returns discovered models", async () => {
    const s = await service();
    try {
      const hfResult = await dispatch(s, "jarvis.discoverHfModels", { query: "llama" });
      assert.equal(hfResult.ok, true);
      if (hfResult.ok) {
        const hfModels = hfResult.data as any[];
        assert.ok(hfModels.length > 0);
        assert.ok(hfModels[0].modelId);
        assert.ok(hfModels[0].displayName);
      }
    } finally {
      await rm(s.root, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
