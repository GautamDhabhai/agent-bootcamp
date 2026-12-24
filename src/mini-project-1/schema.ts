import z from 'zod'

export const StorySchema = z.object({
    id: z.string().min(1),
    role: z.string().min(1),
    goal: z.string().min(1),
    edgeCases: z.array(z.string())

});

export type Story = z.infer<typeof StorySchema>;

export const FeatureSpecSchema = z.object({
    title: z.string().min(2),
    summary: z.string().min(2),
    stories: z.array(StorySchema).min(2)
});

export type FeatureSpec = z.infer<typeof FeatureSpecSchema>;

export const RiskItemSchema = z.object({
    id: z.string().min(1),
    category: z.enum(["auth", "data-integrity", "ui-edge", "performance", "permissions"]),
    severity: z.enum(["low", "medium", "high"]),
    affectedStoryIds: z.array(z.string().min(1)).min(1),
    mitigation: z.string().min(1),
});

export type RiskItem = z.infer<typeof RiskItemSchema>;

export const RiskItemReportSchema = z.object({
    risks: z.array(RiskItemSchema).min(1)
});

export type RiskReport = z.infer<typeof RiskItemReportSchema>



export const QaTestCaseSchema = z.object({
    id: z.string().min(1),
    storyId: z.string().min(1),
    type: z.enum(["happy-path", "negative", "boundary"]),
    title: z.string().min(1),
    expected: z.string().min(1)
});

export type QaTestCase = z.infer<typeof QaTestCaseSchema>;

export const QaMatirxSchema = z.object({
    qaTestCases: z.array(QaTestCaseSchema).min(1)
});

export type QaMatrix = z.infer<typeof QaMatirxSchema>;

export const EvaluationSchema = z.object({
    score: z.number().min(0).max(100),
    passed: z.boolean(),
    missingCoverage: z.array(z.string()),
    fixes: z.array(z.string().min(1)).min(1)
})

export type Evaluation = z.infer<typeof EvaluationSchema>;

export type GateReport = {
    ok: boolean,
    reasons: string[]
}

const BANNED_PLACEHOLDERS: string[] = ["tbd", "lorem", "placeholder", "todo", "coming soon"]

export function validateFeatureSpec(spec: FeatureSpec): GateReport {

    const reasons: string[] = []
    let seenIDs = new Set<string>();

    if (spec.stories.length < 2) {
        reasons.push("Number of stories should be more than 2");
    }
    let bannedPlaceholdersCheckArray: string[] = [spec.title, spec.summary];

    for (let story of spec.stories) {
        let normalizedId = story.id.trim().toLowerCase();
        if (!normalizedId) {
            reasons.push("ID should not be empty")
        }
        else if (seenIDs.has(normalizedId)) {
            reasons.push("Duplicate ID has been found");
        }
        else {
            seenIDs.add(normalizedId);
        }
        if (story.edgeCases.length === 0) {
            reasons.push(`Story: ${story.id} must include at least one edge case`);
        }

        bannedPlaceholdersCheckArray = [...bannedPlaceholdersCheckArray, ...story.edgeCases, story.goal, story.role];
        let combinedTextForBannedCheck = bannedPlaceholdersCheckArray.join(" ").trim().toLowerCase();
        for (const bannedWord of BANNED_PLACEHOLDERS) {
            if (combinedTextForBannedCheck.includes(bannedWord)) {
                reasons.push(`Banned Placeholder included: ${bannedWord}`);
            }
        }


    }

    return { ok: reasons.length === 0, reasons };

}

export function validateTestMatrixRefs(spec: FeatureSpec, testCases: QaTestCase[]): GateReport {
    const reasons: string[] = [];
    const validIds = new Set(
        spec.stories.map((story) =>
            story.id.trim().toLowerCase()
        )
    );

    for (const test of testCases) {
        const normalizedStoryId = test.storyId.trim().toLowerCase();
        if (!(validIds.has(normalizedStoryId))) {
            reasons.push(`Test ${test.id} references unknown story id ${test.storyId}`);
        }
    }
    return { ok: reasons.length === 0, reasons };
}

export function normalizeTestIDs(tests: QaTestCase[]): QaTestCase[] {
    return tests.map((test, index) => {
        return {
            ...test,
            id: `TC-${String(index + 1).padStart(2, "0")}`
        }
    });
}

