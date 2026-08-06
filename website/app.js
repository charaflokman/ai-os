/**
 * AI OS Public Website — Interactive Client Script
 *
 * Manages active state selections for the 8 JARVIS modes, dynamically loading preferred configurations
 * and context recommendations based on the core state transitions and schemas.
 */

const JARVIS_MOCK_CATALOG = {
    GENERAL: {
        name: "General Mode",
        badge: "GENERAL",
        description: "Standard operational context for simple assists, scheduling, and general chats.",
        agents: ["results_reporter", "natural_writing_editorial_agent"],
        tools: ["text.transform", "json.parse"],
        skills: ["General Q&A", "Summarization"],
        permissions: ["workspace.read"],
        recommendation: "Perfect for lightweight tasks. Suggested workflow: **Decompose and outline** dynamic emails or drafts without invoking external network requests."
    },
    AUTOMATION: {
        name: "Automation Mode",
        badge: "AUTOMATION",
        description: "Enables multi-agent background tasks, continuous automation, and scheduled triggers.",
        agents: ["task_workflow_orchestrator", "verification_service"],
        tools: ["workflow.validate"],
        skills: ["skill_testing"],
        permissions: ["workspace.read", "workspace.write"],
        recommendation: "Highly recommended for systemic workflows. Executing **daily_hygiene_workflow** with dual verification secures clean logs and automated task rollbacks."
    },
    DEVELOPMENT: {
        name: "Development Mode",
        badge: "DEVELOPMENT",
        description: "Deep implementation, refactoring, code quality, and testing pipeline environments.",
        agents: ["implementation_agent", "verification_service", "evaluator"],
        tools: ["text.transform", "workflow.validate", "json.parse"],
        skills: ["skill_coding", "skill_testing"],
        permissions: ["workspace.read", "workspace.write"],
        recommendation: "Preferred for testing iterations. Integrates with **build_and_deploy_flow** to check ESM compilation schemas before pushing artifacts."
    },
    RESEARCH: {
        name: "Research Mode",
        badge: "RESEARCH",
        description: "Intense fact-gathering, source aggregation, data inspection, and verification.",
        agents: ["research_agent", "evaluator"],
        tools: ["web.search", "data.inspect"],
        skills: ["skill_research", "skill_analysis"],
        permissions: ["workspace.read", "network.request"],
        recommendation: "Uses network discovery boundaries. Gathers trending model metrics directly via **HuggingFace dynamic discovery** respecting local privacy bounds."
    },
    COMMUNICATION: {
        name: "Communication Mode",
        badge: "COMMUNICATION",
        description: "Optimize copy, editorial writing, translation, and structured reporting.",
        agents: ["natural_writing_editorial_agent", "results_reporter"],
        tools: ["text.transform"],
        skills: ["skill_analysis"],
        permissions: ["workspace.read"],
        recommendation: "Great for writing blocks. Enforces secure, non-leak trace streams to sanitize raw credential blocks before compiling drafts."
    },
    FILES: {
        name: "Files Mode",
        badge: "FILES",
        description: "Local workspace files hygiene, cleanups, sorting, and metadata extraction.",
        agents: ["evaluator"],
        tools: ["data.inspect"],
        skills: ["skill_analysis"],
        permissions: ["workspace.read", "workspace.write"],
        recommendation: "System cleanups. Recommends running **clean_stale_tasks_flow** to archive dead workflow nodes in compliance with atomic file system rules."
    },
    SYSTEM: {
        name: "System Mode",
        badge: "SYSTEM",
        description: "Operating system diagnostics, first-run setup connection checks, and health updates.",
        agents: ["task_workflow_orchestrator", "verification_service"],
        tools: ["workflow.validate"],
        skills: ["skill_testing"],
        permissions: ["workspace.read"],
        recommendation: "Local OS checks. Invoking **system_check_flow** validates your local Ollama connection and accounts credentials health index."
    },
    PROJECT: {
        name: "Project Mode",
        badge: "PROJECT",
        description: "High-level goal decomposition, context assembler, and milestone reports.",
        agents: ["task_workflow_orchestrator", "results_reporter", "evaluator"],
        tools: ["data.inspect", "json.parse"],
        skills: ["skill_analysis"],
        permissions: ["workspace.read", "workspace.write"],
        recommendation: "Milestones planner. Decomposes high-level briefs to clean tasks and audits structural SHA-256 changes dynamically."
    }
};

document.addEventListener("DOMContentLoaded", () => {
    const triggerNodes = document.querySelectorAll(".jarvis-trigger-node");
    const nameEl = document.getElementById("mode-display-name");
    const badgeEl = document.getElementById("mode-display-badge");
    const descEl = document.getElementById("mode-display-description");
    const agentsEl = document.getElementById("mode-preferred-agents");
    const toolsEl = document.getElementById("mode-preferred-tools");
    const recTextEl = document.getElementById("mode-recommendation-text");

    function selectJarvisMode(modeId) {
        const data = JARVIS_MOCK_CATALOG[modeId];
        if (!data) return;

        // Reset all buttons active class
        triggerNodes.forEach(node => {
            node.classList.remove("active-node");
            if (node.getAttribute("data-mode-id") === modeId) {
                node.classList.add("active-node");
            }
        });

        // Dynamic transitions of details
        if (nameEl) nameEl.textContent = data.name;
        if (badgeEl) {
            badgeEl.textContent = data.badge;
            badgeEl.className = `px-2.5 py-1 rounded bg-brand-cyan/10 text-brand-cyan text-[10px] font-mono tracking-widest uppercase`;
        }
        if (descEl) descEl.textContent = data.description;

        // Render preferred agents list
        if (agentsEl) {
            agentsEl.innerHTML = "";
            data.agents.forEach(agent => {
                const item = document.createElement("div");
                item.textContent = `● ${agent}`;
                agentsEl.appendChild(item);
            });
        }

        // Render preferred tools & skills list
        if (toolsEl) {
            toolsEl.innerHTML = "";
            const items = [...data.tools, ...data.skills];
            items.forEach(tool => {
                const item = document.createElement("div");
                item.textContent = `● ${tool}`;
                toolsEl.appendChild(item);
            });
        }

        // Render recommendation
        if (recTextEl) {
            recTextEl.innerHTML = data.recommendation;
        }
    }

    // Bind triggers click events
    triggerNodes.forEach(node => {
        node.addEventListener("click", () => {
            const modeId = node.getAttribute("data-mode-id");
            selectJarvisMode(modeId);
        });
    });

    // Default selection
    selectJarvisMode("GENERAL");

    // Add download action alerts
    const winBtn = document.getElementById("download-win-btn");
    const macBtn = document.getElementById("download-mac-btn");
    const linuxBtn = document.getElementById("download-linux-btn");

    if (winBtn) {
        winBtn.addEventListener("click", () => {
            alert("AI OS (v0.1.0) Windows installer selected. For secure production installation, clone the repository and run 'npm run desktop:package' locally.");
        });
    }
    if (macBtn) {
        macBtn.addEventListener("click", () => {
            alert("macOS package pending. Please build natively from source by following the Terminal instructions below.");
        });
    }
    if (linuxBtn) {
        linuxBtn.addEventListener("click", () => {
            alert("Linux package pending. Please build natively from source by following the Terminal instructions below.");
        });
    }
});
