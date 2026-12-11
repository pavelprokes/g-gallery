import { describe, expect, it } from "vitest";
import type { McpCaller } from "../types";
import { inquiryAssess, inquiryCriteriaGet } from "./inquiry";

const caller: McpCaller = {
  userId: "user_1",
  email: "pavel@example.test",
  origin: "https://g.test",
};

describe("inquiry tools", () => {
  it("advertise a JSON Schema the client can fill in", () => {
    const schema = inquiryAssess.inputSchema as {
      required?: string[];
      properties: Record<string, { enum?: string[] }>;
      additionalProperties?: boolean;
    };
    expect(schema.required).toEqual(["wedding_date"]);
    expect(schema.properties.package?.enum).toContain("kompletni");
    expect(schema.properties.date_status?.enum).toEqual([
      "volny",
      "predbezne",
      "obsazeno",
      "nevim",
    ]);
    expect(schema.additionalProperties).toBe(false);
    expect(inquiryAssess.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("answers an assessment as text and structured content", async () => {
    const result = await inquiryAssess.call(
      { wedding_date: "2030-06-15", distance_km: 40, package: "kompletni", date_status: "volny" },
      caller,
    );
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ verdict: "vzit", travel: { zone: "A" } });
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
  });

  it("refuses bad input with a Czech message", async () => {
    await expect(inquiryAssess.call({ wedding_date: "15. 6. 2030" }, caller)).rejects.toThrow(
      /RRRR-MM-DD/,
    );
  });

  it("keeps the criteria with examples well under the ~35 k characters a model reads", async () => {
    const result = await inquiryCriteriaGet.call({}, caller);
    expect(result.content[0]!.text.length).toBeLessThan(35_000);
    expect(result.structuredContent).toHaveProperty("examples");
    const bare = await inquiryCriteriaGet.call({ include_examples: false }, caller);
    expect(bare.structuredContent).not.toHaveProperty("examples");
  });
});
