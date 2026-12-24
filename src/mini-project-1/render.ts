import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
    Evaluation,
    FeatureSpec,
    QaTestCase,
    RiskReport,
} from "./schema.js";

export interface ReportInput {
    brief: string;
    spec: FeatureSpec;
    risks: RiskReport["risks"];
    tests: QaTestCase[];
    evaluation: Evaluation;
    iterationsRun: number;
    bestIteration: number;
    stage1Ms: number;
    stage2Ms: number;
    stage3IterationMs: number[];
    totalMs: number;
}

function escapePipes(value: string): string {
    return value.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
}

export function renderReport(input: ReportInput): string {
    const {
        brief,
        spec,
        risks,
        tests,
        evaluation,
        iterationsRun,
        bestIteration,
        stage1Ms,
        stage2Ms,
        stage3IterationMs,
        totalMs,
    } = input;

    const lines: string[] = [
        `# ${spec.title}`,
        "",
        `**Brief:** ${brief}`,
        "",
        `**Summary:** ${spec.summary}`,
        "",
        "## User Stories & Edge Cases",
        "",
    ];

    for (const story of spec.stories) {
        lines.push(`### ${story.id}: As a ${story.role}, I want to ${story.goal}`);
        for (const edge of story.edgeCases) {
            lines.push(`- Edge case: ${edge}`);
        }
        lines.push("");
    }

    lines.push("## Risk & Dependency Flags", "");
    if (risks.length === 0) {
        lines.push("No risk flags reported.", "");
    } else {
        for (const risk of risks) {
            lines.push(
                `- **${risk.id}** [${risk.severity.toUpperCase()} | ${risk.category}] (Stories: ${risk.affectedStoryIds.join(", ")}) — ${risk.mitigation}`,
            );
        }
        lines.push("");
    }

    lines.push(
        "## Prioritized QA Test Matrix",
        "",
        "| ID | Story | Type | Title | Expected |",
        "| --- | --- | --- | --- | --- |",
    );
    for (const test of tests) {
        lines.push(
            `| ${escapePipes(test.id)} | ${escapePipes(test.storyId)} | ${escapePipes(test.type)} | ${escapePipes(test.title)} | ${escapePipes(test.expected)} |`,
        );
    }
    lines.push("");

    lines.push(
        "## Evaluator Summary",
        "",
        `- **Best Score:** ${evaluation.score}/100 (iteration ${bestIteration} of ${iterationsRun})`,
        `- **Passed:** ${evaluation.passed ? "Yes" : "No"}`,
        `- **Missing Coverage:** ${evaluation.missingCoverage.length ? evaluation.missingCoverage.join("; ") : "None"}`,
        `- **Fixes Noted:** ${evaluation.fixes.length ? evaluation.fixes.join("; ") : "None"}`,
        "",
        "## Telemetry",
        "",
        "| Stage | Duration (ms) |",
        "| --- | --- |",
        `| Stage 1 (Spec + Gate) | ${Math.round(stage1Ms)} |`,
        `| Stage 2 (Parallel Risks + QA) | ${Math.round(stage2Ms)} |`,
    );

    stage3IterationMs.forEach((ms, idx) => {
        lines.push(`| Stage 3 (Iteration ${idx + 1}) | ${Math.round(ms)} |`);
    });

    lines.push(`| Total | ${Math.round(totalMs)} |`, "");

    return lines.join("\n");
}

export function writeReportFile(outPath: string, markdown: string): void {
    const dir = dirname(outPath);
    if (dir && dir !== ".") {
        mkdirSync(dir, { recursive: true });
    }
    writeFileSync(outPath, markdown, "utf8");
}
