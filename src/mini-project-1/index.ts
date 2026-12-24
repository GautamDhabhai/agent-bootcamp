import {
    runParallelAnalysis,
    optimizerLoop,
    runSpecStage,
} from "./stages.js";
import { renderReport, writeReportFile } from "./render.js";

const DEFAULT_BRIEF =
    "Allow workspace admins to revoke API keys immediately with an audit log entry and grace-period warning";

interface CliArgs {
    brief: string;
    outPath?: string;
}

function parseArgs(argv: string[]): CliArgs {
    const briefParts: string[] = [];
    let outPath: string | undefined;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === undefined) continue;
        if (arg === "--out") {
            const next = argv[i + 1];
            if (!next) {
                throw new Error('Missing value after "--out" flag.');
            }
            outPath = next;
            i++;
        } else if (arg.startsWith("--out=")) {
            const value = arg.slice("--out=".length).trim();
            if (!value) {
                throw new Error('Missing value in "--out=" flag.');
            }
            outPath = value;
        } else {
            briefParts.push(arg);
        }
    }

    const brief = briefParts.join(" ").trim() || DEFAULT_BRIEF;
    return outPath !== undefined ? { brief, outPath } : { brief };
}

async function main(): Promise<void> {
    const totalStart = performance.now();
    const { brief, outPath } = parseArgs(process.argv.slice(2));

    // Stage 1: Chain + deterministic validation gate (with 1 repair retry)
    const specResult = await runSpecStage(brief);

    // Stage 2: Parallel fan-out via Promise.all (Risks + Initial QA Matrix)
    const analysisResult = await runParallelAnalysis(specResult.data);

    // Stage 3: Evaluator-Optimizer loop (up to 3 iterations, best draft retained)
    const loopResult = await optimizerLoop(
        specResult.data,
        analysisResult.risks,
        analysisResult.tests,
    );

    const totalMs = performance.now() - totalStart;

    const markdown = renderReport({
        brief,
        spec: specResult.data,
        risks: analysisResult.risks,
        tests: loopResult.tests,
        evaluation: loopResult.evaluation,
        iterationsRun: loopResult.iterationRun,
        bestIteration: loopResult.bestIteration,
        stage1Ms: specResult.elapsedTime,
        stage2Ms: analysisResult.elapsedTime,
        stage3IterationMs: loopResult.iterationTimes,
        totalMs,
    });

    console.log(markdown);

    if (outPath) {
        writeReportFile(outPath, markdown);
        console.error(`Saved report to ${outPath}`);
    }
}

main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exitCode = 1;
});
