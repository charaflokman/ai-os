import type { IntakeResult, MissionBrief, QualityTarget, RiskLevel } from "./types.ts";
import { estimateTokens } from "./tokenEstimator.ts";
import { makeId } from "./ids.ts";

export interface IntakeAnswers {
  objective?: string;
  audience?: string;
  successCriteria?: string[];
  requiredOutput?: string;
  context?: string;
  constraints?: string[];
  resources?: string[];
  deadline?: string | null;
  qualityTarget?: QualityTarget;
  collaboration?: MissionBrief["userApprovalPolicy"];
}

const ambiguousPatterns = [
  /^build (me )?(a )?(website|app|tool|system)$/iu,
  /^make (me )?(a )?(website|app|tool|system)$/iu,
  /^help$/iu,
  /^do this$/iu,
  /^start$/iu
];

export function isAmbiguousObjective(objective: string): boolean {
  const text = objective.trim();
  if (!text) return true;
  if (estimateTokens(text) < 5) return true;
  return ambiguousPatterns.some((pattern) => pattern.test(text));
}

export function inferQualityTarget(objective: string, provided?: QualityTarget): QualityTarget {
  if (provided) return provided;
  const lower = objective.toLowerCase();
  if (/\b(research[-\s]?grade|literature|citation|peer[-\s]?review)\b/u.test(lower)) return "research_grade";
  if (/\b(production|secure|deploy|release|enterprise)\b/u.test(lower)) return "production_grade";
  if (/\bquick|fast|draft|simple\b/u.test(lower)) return "fastest";
  return "balanced";
}

export function inferRiskLevel(objective: string, constraints: string[] = []): RiskLevel {
  const joined = `${objective} ${constraints.join(" ")}`.toLowerCase();
  if (/\b(delete|send email|payment|billing|deploy|publish|merge|push|credential|api key|oauth|account|production)\b/u.test(joined)) {
    return "high";
  }
  if (/\b(external|browser|scrape|github|email|database|security)\b/u.test(joined)) return "medium";
  return "low";
}

export class DailyMissionIntakeAgent {
  createMission(input: IntakeAnswers): IntakeResult {
    const objective = input.objective?.trim() ?? "";
    const missingFields: string[] = [];
    const questions: string[] = [];

    if (!objective) {
      missingFields.push("objective");
      questions.push("ما الهدف الذي تريد إنجازه اليوم؟");
    }

    if (objective && isAmbiguousObjective(objective)) {
      missingFields.push("specific_objective");
      questions.push("ما الغرض العملي من هذا الطلب، ومن سيستخدم الناتج؟");
      questions.push("ما أهم 2-3 أشياء يجب أن تكون موجودة حتى تعتبر النتيجة ناجحة؟");
      if (/\b(website|app|tool|system)\b/iu.test(objective)) {
        questions.push("هل لديك صفحات أو ميزات أو قيود تقنية محددة تريد الالتزام بها؟");
      }
    }

    if (objective && !input.requiredOutput && /\b(report|document|deck|website|cli|api|code|implementation|build)\b/iu.test(objective)) {
      missingFields.push("required_output");
      questions.push("ما شكل المخرَج المطلوب بالضبط؟ مثال: CLI، تقرير، ملفات كود، أو خطة تنفيذ.");
    }

    if (objective && !input.deadline && /\b(urgent|today|tomorrow|deadline|asap|before)\b/iu.test(objective)) {
      missingFields.push("deadline");
      questions.push("ما الموعد النهائي أو درجة الاستعجال؟");
    }

    const uniqueQuestions = [...new Set(questions)].slice(0, 4);
    if (uniqueQuestions.length > 0) {
      return {
        complete: false,
        questions: uniqueQuestions,
        missingFields: [...new Set(missingFields)]
      };
    }

    const constraints = input.constraints ?? [];
    const taskId = makeId("task", `${objective}|${input.requiredOutput ?? ""}|${Date.now()}`);
    const mission: MissionBrief = {
      taskId,
      objective,
      successCriteria: input.successCriteria?.length ? input.successCriteria : inferSuccessCriteria(objective, input.requiredOutput),
      context: input.context ?? input.audience ?? "",
      requiredOutput: input.requiredOutput ?? inferRequiredOutput(objective),
      constraints,
      resources: input.resources ?? [],
      deadline: input.deadline ?? null,
      qualityTarget: inferQualityTarget(objective, input.qualityTarget),
      riskLevel: inferRiskLevel(objective, constraints),
      userApprovalPolicy: input.collaboration ?? "approve_sensitive_actions",
      knownUnknowns: [],
      openQuestions: []
    };

    return {
      complete: true,
      questions: [],
      mission,
      missingFields: []
    };
  }
}

function inferRequiredOutput(objective: string): string {
  const lower = objective.toLowerCase();
  if (/\b(cli|command line|terminal)\b/u.test(lower)) return "CLI-first implementation";
  if (/\b(report|research|analysis)\b/u.test(lower)) return "Structured report";
  if (/\b(website|web app|frontend)\b/u.test(lower)) return "Working web experience";
  if (/\b(code|implement|build|library)\b/u.test(lower)) return "Working code with tests";
  return "Completed task output";
}

function inferSuccessCriteria(objective: string, requiredOutput?: string): string[] {
  const criteria = ["الناتج يحقق الهدف الأساسي", "يمكن التحقق من النتيجة بطريقة واضحة"];
  if (requiredOutput) criteria.push(`المخرَج مطابق للشكل المطلوب: ${requiredOutput}`);
  if (/\b(test|code|implement|build|cli|api)\b/iu.test(objective)) criteria.push("الاختبارات المناسبة تمر بنجاح");
  return criteria;
}
