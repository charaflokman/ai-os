import { test } from "node:test";
import assert from "node:assert/strict";
import { initialState, transitionTo, validateTransition } from "../src/core/state.ts";
import { validateWorkflowPlan } from "../src/core/planner.ts";
import type { WorkflowPlan, WorkflowNode } from "../src/core/types.ts";

test("Task State Transitions — validateTransition & transitionTo rules", () => {
  const state = initialState("test_task");

  assert.equal(state.status, "created");

  // created -> running (valid)
  transitionTo(state, "running");
  assert.equal(state.status, "running");

  // running -> blocked (valid)
  transitionTo(state, "blocked");
  assert.equal(state.status, "blocked");

  // blocked -> running (valid)
  transitionTo(state, "running");
  assert.equal(state.status, "running");

  // running -> failed (valid)
  transitionTo(state, "failed");
  assert.equal(state.status, "failed");

  // failed -> running (valid)
  transitionTo(state, "running");
  assert.equal(state.status, "running");

  // running -> interrupted (valid)
  transitionTo(state, "interrupted");
  assert.equal(state.status, "interrupted");

  // interrupted -> running (valid)
  transitionTo(state, "running");
  assert.equal(state.status, "running");

  // running -> completed (valid)
  transitionTo(state, "completed");
  assert.equal(state.status, "completed");

  // Invalid transition: completed -> running (should throw)
  assert.throws(() => {
    transitionTo(state, "running");
  }, /invalid_state_transition/);
});

test("Workflow DAG Validation — rejects malformed plans, duplicate IDs, and missing dependencies", () => {
  // 1. Missing nodes
  assert.throws(() => {
    validateWorkflowPlan(null as any);
  }, /invalid_workflow_plan/);

  // 2. Duplicate node IDs
  const duplicatePlan: WorkflowPlan = {
    taskId: "task_1",
    planId: "plan_1",
    nodes: [
      { nodeId: "node_1", kind: "planning", title: "Plan", status: "pending", dependsOn: [], assignedTo: "x", expectedTokens: 10, verification: [], requiresApproval: false },
      { nodeId: "node_1", kind: "research", title: "Research", status: "pending", dependsOn: [], assignedTo: "y", expectedTokens: 10, verification: [], requiresApproval: false }
    ],
    createdAt: "2026-08-04",
    updatedAt: "2026-08-04"
  };
  assert.throws(() => {
    validateWorkflowPlan(duplicatePlan);
  }, /Duplicate nodeId detected/);

  // 3. Missing dependency node reference
  const missingDepPlan: WorkflowPlan = {
    taskId: "task_2",
    planId: "plan_2",
    nodes: [
      { nodeId: "node_1", kind: "planning", title: "Plan", status: "pending", dependsOn: ["node_nonexistent"], assignedTo: "x", expectedTokens: 10, verification: [], requiresApproval: false }
    ],
    createdAt: "2026-08-04",
    updatedAt: "2026-08-04"
  };
  assert.throws(() => {
    validateWorkflowPlan(missingDepPlan);
  }, /missing or invalid dependency/);

  // 4. Missing node fields (nodeId / kind)
  const malformedPlan: WorkflowPlan = {
    taskId: "task_3",
    planId: "plan_3",
    nodes: [
      { nodeId: "", kind: "planning", title: "Plan", status: "pending", dependsOn: [], assignedTo: "x", expectedTokens: 10, verification: [], requiresApproval: false }
    ],
    createdAt: "2026-08-04",
    updatedAt: "2026-08-04"
  };
  assert.throws(() => {
    validateWorkflowPlan(malformedPlan);
  }, /Node has missing or invalid nodeId/);
});

test("Workflow DAG Validation — circular dependency detection", () => {
  // A -> B -> C -> A
  const circularPlan: WorkflowPlan = {
    taskId: "task_circular",
    planId: "plan_circular",
    nodes: [
      { nodeId: "A", kind: "planning", title: "A", status: "pending", dependsOn: ["C"], assignedTo: "x", expectedTokens: 10, verification: [], requiresApproval: false },
      { nodeId: "B", kind: "research", title: "B", status: "pending", dependsOn: ["A"], assignedTo: "y", expectedTokens: 10, verification: [], requiresApproval: false },
      { nodeId: "C", kind: "coding", title: "C", status: "pending", dependsOn: ["B"], assignedTo: "z", expectedTokens: 10, verification: [], requiresApproval: false }
    ],
    createdAt: "2026-08-04",
    updatedAt: "2026-08-04"
  };

  assert.throws(() => {
    validateWorkflowPlan(circularPlan);
  }, /circular_dependency/);
});
