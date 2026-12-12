import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as dbModule from "@/lib/db";
import { AdminEventCard } from "@/components/AdminEventCard";
import {
  buildClassificationPrompt,
  classifyEventInput,
  classifyWithRules,
  parseModelClassification,
  persistEventClassification,
  resolveClassifierMode,
  shouldSkipExistingTypeSource,
} from "@/lib/event-type-classifier";
import {
  matchesEventTypeFilter,
  parseEventTypeId,
} from "@/lib/event-type-taxonomy";

describe("event-type-taxonomy", () => {
  it("parses closed ids only", () => {
    expect(parseEventTypeId("social")).toBe("social");
    expect(parseEventTypeId("nope")).toBeNull();
  });

  it("Other filter excludes untyped rows", () => {
    expect(matchesEventTypeFilter("other", "untyped", "other")).toBe(false);
    expect(matchesEventTypeFilter("other", "fallback", "other")).toBe(true);
    expect(matchesEventTypeFilter("other", "rules", "other")).toBe(true);
    expect(matchesEventTypeFilter("social", "rules", "other")).toBe(false);
    expect(matchesEventTypeFilter("other", "untyped", "all")).toBe(true);
  });

  it("type filter matches primary type", () => {
    expect(matchesEventTypeFilter("builders", "model", "builders")).toBe(true);
    expect(matchesEventTypeFilter("builders", "untyped", "builders")).toBe(
      true,
    );
  });
});

describe("event-type-classifier", () => {
  it("resolves classifier mode with rules default", () => {
    expect(resolveClassifierMode("")).toBe("rules");
    expect(resolveClassifierMode("insforge")).toBe("insforge");
    expect(resolveClassifierMode("weird")).toBe("rules");
    expect(resolveClassifierMode("off")).toBe("off");
  });

  it("classifies builders titles via rules", () => {
    const result = classifyWithRules({
      title: "AI Builders Meetup",
      description: "Monthly gathering for people building with AI.",
      location: "San Francisco, CA",
      hostName: "Community Host",
      isOnline: false,
    });
    expect(result.primaryType).toBe("builders");
    expect(result.source).toBe("rules");
  });

  it("classifies social titles via rules", () => {
    const result = classifyWithRules({
      title: "Poker Night",
      description: "",
      location: "San Francisco, CA",
      hostName: null,
      isOnline: false,
    });
    expect(result.primaryType).toBe("social");
  });

  it("falls back to other when nothing matches", () => {
    const result = classifyWithRules({
      title: "PXL ■ KIM ASENDORF",
      description: "",
      location: "NODE",
      hostName: "NODE",
      isOnline: false,
    });
    expect(result.primaryType).toBe("other");
  });

  it("returns null when mode is off", async () => {
    const result = await classifyEventInput(
      {
        title: "AI Meetup",
        description: "",
        location: "",
        hostName: null,
        isOnline: false,
      },
      { mode: "off" },
    );
    expect(result).toBeNull();
  });

  it("parses model JSON and applies confidence threshold", () => {
    const ok = parseModelClassification(
      {
        primary_type: "talks",
        secondary_types: ["social"],
        confidence: 0.8,
        rationale: "Panel discussion",
      },
      0.55,
    );
    expect(ok).toEqual({
      primaryType: "talks",
      secondaryTypes: ["social"],
      confidence: 0.8,
      rationale: "Panel discussion",
      source: "model",
    });

    const low = parseModelClassification(
      {
        primary_type: "sports",
        secondary_types: [],
        confidence: 0.2,
        rationale: "guess",
      },
      0.55,
    );
    expect(low.primaryType).toBe("other");
    expect(low.source).toBe("fallback");

    const missing = parseModelClassification(
      {
        primary_type: "builders",
        secondary_types: [],
        rationale: "no score",
      },
      0.55,
    );
    expect(missing.primaryType).toBe("other");
    expect(missing.source).toBe("fallback");
  });

  it("skips overwriting human type sources unless forced", () => {
    expect(shouldSkipExistingTypeSource("human")).toBe(true);
    expect(shouldSkipExistingTypeSource("human", true)).toBe(false);
    expect(shouldSkipExistingTypeSource("rules")).toBe(false);
    expect(shouldSkipExistingTypeSource("untyped")).toBe(false);
  });

  it("rejects invalid model primary_type", () => {
    expect(() =>
      parseModelClassification({ primary_type: "party" }, 0.55),
    ).toThrow(/Invalid primary_type/);
  });

  it("uses injectable chat completion in insforge mode", async () => {
    const chatCompletion = vi.fn(async () => ({
      choices: [
        {
          message: {
            content: JSON.stringify({
              primary_type: "arts",
              secondary_types: [],
              confidence: 0.9,
              rationale: "Museum night",
            }),
          },
        },
      ],
    }));

    const result = await classifyEventInput(
      {
        title: "Art & Us at SFMOMA",
        description: "",
        location: "SFMOMA",
        hostName: null,
        isOnline: false,
      },
      { mode: "insforge", chatCompletion },
    );

    expect(result?.primaryType).toBe("arts");
    expect(result?.source).toBe("model");
    expect(chatCompletion).toHaveBeenCalledOnce();
  });

  it("falls back to rules when chat fails", async () => {
    const result = await classifyEventInput(
      {
        title: "World Cup Watch Party",
        description: "",
        location: "SF",
        hostName: null,
        isOnline: false,
      },
      {
        mode: "insforge",
        chatCompletion: async () => {
          throw new Error("boom");
        },
      },
    );
    expect(result?.primaryType).toBe("social");
    expect(result?.source).toBe("rules");
  });

  it("builds a prompt that lists the closed taxonomy", () => {
    const { system, user } = buildClassificationPrompt({
      title: "Demo",
      description: "",
      location: "",
      hostName: null,
      isOnline: true,
    });
    expect(system).toContain("builders");
    expect(user).toContain("Title: Demo");
  });

  it("guards persistEventClassification against concurrent human overrides", async () => {
    const neqMock = vi.fn(() => ({
      select: vi.fn(async () => ({ data: [], error: null })),
    }));
    const fakeDb = {
      database: {
        from: vi.fn(() => ({
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({
                data: { id: "evt-1", type_source: "untyped" },
                error: null,
              })),
            })),
          })),
          update: vi.fn(() => ({
            eq: vi.fn(() => ({
              neq: neqMock,
              select: vi.fn(async () => ({ data: [{ id: "evt-1" }], error: null })),
            })),
          })),
        })),
      },
    };

    const spy = vi
      .spyOn(dbModule, "getInsforgeAdmin")
      .mockReturnValue(fakeDb as unknown as ReturnType<typeof dbModule.getInsforgeAdmin>);

    try {
      const persisted = await persistEventClassification("evt-1", {
        primaryType: "builders",
        secondaryTypes: [],
        confidence: 0.8,
        rationale: "test",
        source: "rules",
      });
      expect(neqMock).toHaveBeenCalledWith("type_source", "human");
      expect(persisted).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("lets admins confirm Other on an untyped event and disables select while updating", () => {
    const markup = renderToStaticMarkup(
      createElement(AdminEventCard, {
        event: {
          id: "evt-untyped",
          lumaUrl: "https://lu.ma/evt-untyped",
          title: "Mystery Hangout",
          description: "",
          coverImageUrl: null,
          startAt: "2026-07-15T18:00:00.000Z",
          endAt: "2026-07-15T20:00:00.000Z",
          location: "SF",
          isOnline: false,
          meetingUrl: null,
          hostName: null,
          hostAvatarUrl: null,
          createdAt: "2026-07-01T12:00:00.000Z",
          acceptCount: 0,
          attendees: [],
          passCount: 0,
          passAttendees: [],
          viewerAccepted: false,
          viewerPassed: false,
          viewerStarred: false,
          primaryType: "other",
          secondaryTypes: [],
          typeSource: "untyped",
          addedBy: null,
        },
        typeUpdating: true,
        onDelete: () => undefined,
        onOpen: () => undefined,
        onTypeChange: () => undefined,
      }),
    );

    expect(markup).toContain('value="__untyped__"');
    expect(markup).toContain("Untyped (select to confirm)");
    expect(markup).toContain("disabled");
  });
});
