import { describe, expect, it } from "vitest";
import { targetFromToolInput } from "../src/edit-note/target-from-input.js";

describe("the note an edit-note call names (#802)", () => {
  it("takes node_id, file_path or title, first given first", () => {
    expect(targetFromToolInput({ node_id: "n1" })).toEqual({ node_id: "n1" });
    expect(targetFromToolInput({ file_path: "Notes/Plan.md" })).toEqual({ file_path: "Notes/Plan.md" });
    expect(targetFromToolInput({ title: "Plan" })).toEqual({ title: "Plan" });
    expect(targetFromToolInput({ node_id: "n1", title: "Plan" })).toEqual({ node_id: "n1" });
  });

  it("is null when no identifier is usable", () => {
    expect(targetFromToolInput({})).toBeNull();
    expect(targetFromToolInput({ title: "  " })).toBeNull();
    expect(targetFromToolInput({ node_id: 3 })).toBeNull();
  });
});
