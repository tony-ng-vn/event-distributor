/**
 * Shared keyword-rule classifier for both the Next.js app (TypeScript) and
 * standalone Node scripts (scripts/backfill-event-types.mjs).
 */

export const EVENT_TYPE_RULES = [
  {
    type: "builders",
    pattern:
      /\b(ai|llm|ml|hackathon|buildathon|builders?|demo\s*day|agents?|startup|founder|hack|codex|gtm|ship\s*night)\b/i,
    weight: 3,
  },
  {
    type: "talks",
    pattern:
      /\b(workshop|talk|panel|lecture|fireside|office\s*hours|paper\s*discussion|seminar|conversation with)\b/i,
    weight: 3,
  },
  {
    type: "sports",
    pattern:
      /\b(volley|tennis|paddle|run\s*club|yoga|fitness|athletic|hike|climb|gym|sports?|ping\s*pong)\b/i,
    weight: 3,
  },
  {
    type: "arts",
    pattern:
      /\b(art|museum|sfmoma|gallery|music|concert|film|theater|theatre|comedy|creative)\b/i,
    weight: 3,
  },
  {
    type: "social",
    pattern:
      /\b(hangout|vibes|mixer|social|party|nightlife|drinks|happy\s*hour|dinner|brunch|chai|coffee|cafe|poker|watch\s*party|board\s*games?)\b/i,
    weight: 2,
  },
];

/**
 * @param {{ title: string; description: string; location: string; hostName: string | null; isOnline: boolean }} input
 */
export function buildRulePacketText(input) {
  return [
    input.title,
    input.description,
    input.location,
    input.hostName ?? "",
    input.isOnline ? "online" : "in-person",
  ]
    .join("\n")
    .toLowerCase();
}

/**
 * @param {{ title: string; description: string; location: string; hostName: string | null; isOnline: boolean }} input
 * @returns {{ primaryType: string; secondaryTypes: string[]; confidence: number; rationale: string; source: "rules" }}
 */
export function classifyEventWithRules(input) {
  const text = buildRulePacketText(input);
  const scores = new Map();

  for (const rule of EVENT_TYPE_RULES) {
    if (rule.pattern.test(text)) {
      scores.set(rule.type, (scores.get(rule.type) ?? 0) + rule.weight);
    }
  }

  const ranked = [...scores.entries()]
    .map(([type, weight]) => ({ type, weight }))
    .sort((a, b) => b.weight - a.weight);

  if (ranked.length === 0) {
    return {
      primaryType: "other",
      secondaryTypes: [],
      confidence: 0.4,
      rationale: "No keyword rule matched",
      source: "rules",
    };
  }

  const primary = ranked[0];
  const secondaryTypes = ranked
    .slice(1)
    .filter((hit) => hit.weight >= primary.weight - 1)
    .map((hit) => hit.type)
    .slice(0, 2);

  return {
    primaryType: primary.type,
    secondaryTypes,
    confidence: Math.min(0.85, 0.5 + primary.weight * 0.1),
    rationale: `Matched rules favoring ${primary.type}`,
    source: "rules",
  };
}
