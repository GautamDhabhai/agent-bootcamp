import { functionTool } from "openai/lib/beta/agents/function-tool.mjs";
import { generateStructured } from "./llm.js";
import {
    FeatureSpecSchema,
    RiskItemReportSchema,
    QaMatirxSchema,
    EvaluationSchema,
    validateFeatureSpec,
    validateTestMatrixRefs,
    normalizeTestIDs,
    RiskItemSchema,
    QaTestCaseSchema
} from "./schema.js";

import type { Evaluation, FeatureSpec, GateReport, QaTestCase, RiskReport } from "./schema.js";

const SPEC_SYSTEM_PROMPT = `You are a senior product engineer writing a concise testable feature specification from a short brief
     RULES:
        - Return only data matching the provided JSON schema
        - Write atleast 2 distinct User stories using sequential IDS: "US-1", "US-2" etc.
        - Give every user story at least one concrete testable edge case (empty states, invalid input, permissions, or concurrency)
        - Never use placeholder words like "TBD", "todo", "lorem" etc.
        - Keep each field specific, actionable and free of fluff.`;

const RISK_SYSTEM_PROMPT = `You are a staff security and reliability engineer identifying risks and dependencies for a feature spec.
Return only data matching the provided JSON schema. Reference valid story IDs from the spec in affectedStoryIds.`;

const QA_SYSTEM_PROMPT = `You are a QA lead writing a prioritized test scenario matrix covering happy-path, negative, and boundary cases.
Return only data matching the provided JSON schema. Every test must reference a valid storyId from the spec.`;

const EVAL_SYSTEM_PROMPT = `You are a strict QA evaluator scoring a test matrix against a feature spec and its risk flags.
Give an integer score (0-100), set passed=true only if coverage is thorough (score >= 85), and list concrete missingCoverage and fixes.`;

const OPTIMIZER_SYSTEM_PROMPT = `You are a QA optimizer revising an existing test matrix to fix the evaluator's missingCoverage and fixes while keeping all valid tests.
Return only data matching the provided JSON schema.`;

export async function runSpecStage(brief: string) {



    const featureSpec = await generateStructured(FeatureSpecSchema, "feature_spec_schema", SPEC_SYSTEM_PROMPT, brief);

    const reportOfSpec: GateReport = validateFeatureSpec(featureSpec.data);
    if (reportOfSpec.ok === false) {
        const UPDATED_USER_PROMPT = `
        - Original brief: ${brief}
        - Failure Reason: ${reportOfSpec.reasons.join("\n- ")}
        - Previous Draft: ${JSON.stringify(featureSpec.data, null, 2)}
        Fix every issue above and return a corrected Feature Spec`
        const regenFeatureSpec = await generateStructured(FeatureSpecSchema, "feature_spec_schema", SPEC_SYSTEM_PROMPT, UPDATED_USER_PROMPT);
        const reportOfRegenFeature: GateReport = validateFeatureSpec(regenFeatureSpec.data);
        if (reportOfRegenFeature.ok === false) {
            throw new Error(`Feature file could not be generated due to the following reasons \n ${reportOfRegenFeature.reasons.join("\n -")}`);
        }
        else {
            regenFeatureSpec.elapsedTime += featureSpec.elapsedTime;
            return regenFeatureSpec;
        }
    }
    return featureSpec;
}

export async function runParallelAnalysis(spec: FeatureSpec) {
    const startTime = performance.now();
    const [riskResult, qaResult] = await Promise.all([
        generateStructured(RiskItemReportSchema, "risk_report_schema", RISK_SYSTEM_PROMPT, `Feature Spec: ${JSON.stringify(spec, null, 2)}`),
        generateStructured(QaMatirxSchema, "qa_matrix_schema", QA_SYSTEM_PROMPT, `Feature spec: ${JSON.stringify(spec, null, 2)}`)
    ]);

    const normalizedTests = normalizeTestIDs(qaResult.data.qaTestCases);
    const refCheck = validateTestMatrixRefs(spec, normalizedTests);
    if (!refCheck.ok) {
        console.warn(`QA storyId warnings: \n- ${refCheck.reasons.join("\n -")}`);
    }

    return {
        risks: riskResult.data.risks,
        tests: normalizedTests,
        elapsedTime: Math.round(performance.now() - startTime)
    };
}

const MAX_ITERATIONS = 3;
const PASS_SCORE = 85;

export async function optimizerLoop(
    spec: FeatureSpec,
    risks: RiskReport["risks"],
    initialTests: QaTestCase[]
) {
    let currentTests = normalizeTestIDs(initialTests);
    const iterationTimes: number[] = [];
    let best: {
        tests: QaTestCase[],
        evaluation: Evaluation,
        iteration: number
    } | null = null;

    let iterationRun = 0;
    for (let i = 1; i <= MAX_ITERATIONS; i++) {
        iterationRun = i;
        const iterStartTime = performance.now();
        const evalResult = await generateStructured(
            EvaluationSchema,
            "eval_schema",
            EVAL_SYSTEM_PROMPT,
            [`Spec: \n${JSON.stringify(spec, null, 2)}`,
            `Risks: \n${JSON.stringify(risks, null, 2)}`,
            `Current tests: \n${JSON.stringify(currentTests, null, 2)}`
            ].join('\n\n')
        )
        const evaluation: Evaluation = {
            ...evalResult.data,
            passed: evalResult.data.passed && evalResult.data.score >= PASS_SCORE,
        };
        const isBetter = !best || evaluation.score > best.evaluation.score || (evaluation.score === best.evaluation.score &&
            evaluation.missingCoverage.length < best.evaluation.missingCoverage.length
        );
        if (isBetter) {
            best = {
                tests: currentTests,
                evaluation: evaluation,
                iteration: i
            }
        };
        if (evaluation.passed) {
            iterationTimes.push(Math.round(performance.now() - iterStartTime));
            break;
        }
        const optResult = await generateStructured(
            QaMatirxSchema,
            "qa_matrix_schema",
            OPTIMIZER_SYSTEM_PROMPT,
            [`Valid Story IDs: ${spec.stories.map((s) => s.id).join(", ")}`,
            `Current Tests: \n${JSON.stringify(currentTests, null, 2)}`,
            `Missing Coverage: \n- ${evaluation.missingCoverage.join(`\n- `)}`,
            `Fixes: \n${evaluation.fixes.join(`\n- `)}`
            ].join('\n\n')
        );

        currentTests = normalizeTestIDs(optResult.data.qaTestCases);
        iterationTimes.push(Math.round(performance.now() - iterStartTime) + optResult.elapsedTime)
    }
    if (!best) {
        throw new Error("QA optimizer loop didnt produce an evaluation")
    }

    return {
        tests: best.tests,
        evaluation: best.evaluation,
        iterationRun,
        bestIteration: best.iteration,
        iterationTimes,
    };
}
