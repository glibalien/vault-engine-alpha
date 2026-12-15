// @vitest-environment jsdom
/**
 * #857: a write refused after its editor has closed is shown, not dropped.
 *
 * A change confirmed from the review pill, and a rename, are committed after the editor
 * closes. Their refusal set `cellError`, but the table drew a cell's error only inside an
 * open editor, so nothing appeared (and a refused rename just snapped back).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import React from "react";
import type { Schema } from "@vault/query-core";
import { TITLE_FIELD } from "@vault/query-core";
import { VizTable } from "../src/VizTable.js";
import { failedRows } from "../src/BulkBar.js";
import type { VizCellEditAPI } from "../src/use-viz-cell-edit.js";
import type { VizRow } from "../src/viz-spec.js";

afterEach(() => cleanup());

const SCHEMA: Schema = {
  name: "task", display_name: "Task",
  fields: [
    { name: "note", type: "string", required: false, default_value: null, ui: null },
    { name: "status", type: "enum", required: true, default_value: "open", enum_values: ["open", "done"], ui: null },
  ],
};
const ROWS: VizRow[] = [
  { id: "n1", title: "First task", file_path: "a.md", types: ["task"], fields: { note: "hi", status: "open" }, version: 1 },
  { id: "n2", title: "Second task", file_path: "b.md", types: ["task"], fields: { note: "yo", status: "open" }, version: 1 },
];

function makeEdit(o: Partial<VizCellEditAPI> = {}): VizCellEditAPI {
  return {
    cellValue: (row, f) => row.fields[f], cellTitle: (row) => row.title,
    editing: null, pending: null, cellError: null,
    isStale: () => false, isFlashing: () => false, isEditing: false, busy: false,
    beginEdit: vi.fn(), submitEdit: vi.fn().mockResolvedValue(undefined),
    confirmPending: vi.fn().mockResolvedValue(undefined), cancelEdit: vi.fn(),
    reloadRow: vi.fn().mockResolvedValue(undefined),
    ...o,
  };
}

const renderTable = (edit: VizCellEditAPI) =>
  render(<VizTable rows={ROWS} displayFields={["note", "status"]} editable schema={SCHEMA} edit={edit} />);

const cell = (row: number, inner: string) => document.querySelectorAll(".vtable tbody tr")[row]!.querySelector(inner)!;

describe("a refusal after the editor closed (#857)", () => {
  it("shows a confirmed change's refusal under that cell's value, and nowhere else", () => {
    renderTable(makeEdit({ cellError: { id: "n2", field: "status", code: "VALIDATION_FAILED", message: "status is required" } }));
    const refused = cell(1, 'td[data-field="status"]');
    expect(refused.textContent).toContain("open");
    expect(refused.querySelector('[role="alert"]')!.textContent).toBe("Not saved: status is required");
    expect(cell(0, 'td[data-field="status"]').querySelector('[role="alert"]')).toBeNull();
    expect(cell(1, 'td[data-field="note"]').querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a refused rename under the title it snapped back to", () => {
    renderTable(makeEdit({ cellError: { id: "n1", field: TITLE_FIELD, code: "CONFLICT", message: "A note named Second task already exists" } }));
    const title = cell(0, "td.c-title");
    expect(title.textContent).toContain("First task");
    expect(title.querySelector('[role="alert"]')!.textContent).toBe("Not renamed: A note named Second task already exists");
    expect(cell(1, "td.c-title").querySelector('[role="alert"]')).toBeNull();
  });

  it("an error while the editor is open still reads as before, without a lead", () => {
    renderTable(makeEdit({
      editing: { id: "n1", field: "note" },
      cellError: { id: "n1", field: "note", code: "VALUE_INVALID", message: "too long" },
    }));
    const alerts = cell(0, 'td[data-field="note"]').querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toBe("too long");
  });
});

describe("failedRows: a link edit's outcome names the rows it could not change (#857)", () => {
  it("names up to three rows and counts the rest", () => {
    expect(failedRows(undefined)).toBe("");
    expect(failedRows([])).toBe("");
    expect(failedRows(["Alpha"])).toBe(" (“Alpha”)");
    expect(failedRows(["Alpha", "Beta", "Gamma"])).toBe(" (“Alpha”, “Beta”, “Gamma”)");
    expect(failedRows(["Alpha", "Beta", "Gamma", "Delta", "Epsilon"])).toBe(" (“Alpha”, “Beta”, “Gamma” and 2 more)");
  });
});
