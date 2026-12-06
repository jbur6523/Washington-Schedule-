import { describe, expect, it, vi } from "vitest";
import { buildIcuRoundingReport, printIcuRoundingReport, buildIcuSbarReport, buildIcuHistoryReport } from "./print-report";
import type { IcuPatientRecord } from "./types";

const patient = {
  bed: "D239", device_type: "vent", vent_mode: "spont", ps: 8, peep: 5, fio2: 30,
  is_active: true, is_sbt: true, is_critical_vent: true, is_flolan: true, is_prone: true,
  notes: 'Check <script>alert("test")</script> & reassess', updated_at: "2026-10-06T15:00:00Z",
  rounding_data: {
    sbt: { result: "Started", at: "2026-10-06T15:00:00Z" },
    procedure: { name: "Bronch", at: "2026-10-06T15:00:00Z" },
    previousSettings: { device_type: "vent", vent_mode: "apvcmv", rate: 20, tidal_volume: 450, peep: 5, fio2: 40 }
  }
} as IcuPatientRecord;

describe("ICU rounding print report", () => {
  it.each([buildIcuRoundingReport, buildIcuSbarReport])("counts assigned active devices once in each sheet", build => {
    const records = [patient, { ...patient, bed: "C221", is_standby: true }, { ...patient, bed: "C222" },
      { ...patient, bed: "C223", device_type: "bipap" as const }, { ...patient, bed: "C224", device_type: "bipap" as const },
      { ...patient, bed: "C225", device_type: "cpap" as const, is_active: false }];
    const doc = new DOMParser().parseFromString(build(records, "RT"), "text/html");
    const summary = doc.querySelector<HTMLElement>(".device-counts")!;
    expect(summary.textContent?.replace(/\s+/g, " ")).toBe("3 - Vents · 2 - BiPAP");
    expect(summary.style.textAlign).toBe("center");
    expect(summary.style.fontWeight).toBe("700");
    expect(doc.querySelector("h1")!.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(doc.querySelector(".report-footer")?.textContent).toContain("RT · 5 active patients · Prepared:");
    expect(doc.body.lastElementChild?.classList.contains("report-footer")).toBe(true);
    const empty = new DOMParser().parseFromString(build([], "RT"), "text/html");
    expect(empty.querySelector(".device-counts")?.textContent).toBe("0 - Devices");
  });
  it("includes all active patients, useful rounding information and safe text", () => {
    const html = buildIcuRoundingReport([patient, { ...patient, bed: "E242" }, { ...patient, bed: "DISCHARGED", is_active: false }], "Respiratory Care", new Date("2026-10-06T16:00:00Z"));
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll("article")).toHaveLength(2);
    expect(doc.body.textContent).toContain("2 active patients");
    expect(doc.body.textContent).not.toContain("DISCHARGED");
    for (const text of ["Current Settings", "Previous Settings", "SBT Started", "10/06/2026", "Flolan · Proned", "Bronch", "Last updated", patient.notes!]) expect(doc.body.textContent).toContain(text);
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelectorAll("button")).toHaveLength(1);
    expect(html).toContain("break-inside: avoid");
  });

  it("omits undocumented clinical rows and shows failure details without an active SBT claim", () => {
    const html = buildIcuRoundingReport([{ ...patient, is_sbt: false, is_critical_vent: false, notes: null, rounding_data: { sbt: { result: "Fail", reason: "High RSBI", at: "2026-10-06T15:00:00Z" } } }], "RT");
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.body.textContent).toContain("Failed — High RSBI — 10/06/2026");
    for (const label of ["SBT Started", "Critical", "Last Procedure", "Previous Settings"]) expect(doc.body.textContent).not.toContain(label);
  });

  it("prints inside this tab and removes the frame after printing", () => {
    const open = vi.spyOn(window, "open");
    expect(printIcuRoundingReport([patient], "RT")).toBe(true);
    const frame = document.querySelector<HTMLIFrameElement>("#icu-print-frame")!;
    const print = vi.spyOn(frame.contentWindow!, "print").mockImplementation(() => {});
    vi.spyOn(frame.contentWindow!, "focus").mockImplementation(() => {});
    vi.spyOn(window, "focus").mockImplementation(() => {});
    frame.dispatchEvent(new Event("load"));
    expect(print).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    expect(frame.srcdoc).toContain("WHHS ICU Rounding Report");
    frame.contentWindow!.dispatchEvent(new Event("afterprint"));
    expect(document.querySelector("#icu-print-frame")).toBeNull();
    vi.restoreAllMocks();
  });

  it("includes the vent mode in the current settings row", () => {
    const doc = new DOMParser().parseFromString(buildIcuRoundingReport([patient], "RT"), "text/html");
    const current = Array.from(doc.querySelectorAll(".row")).find(row => row.querySelector("strong")?.textContent === "Current Settings");
    expect(current?.textContent).toContain("Vent - SPONT · PS 8");
  });

  it.each([
    { airway_type: "ett", airway_size: "7.5", expected: "ETT 7.5" },
    { airway_type: "trach", airway_size: "8", trach_type: "shiley", expected: "Trach 8 Shiley" }
  ] as const)("includes $expected under the SBAR modality without adding a column", ({ expected, ...airway }) => {
    const doc = new DOMParser().parseFromString(buildIcuSbarReport([{ ...patient, ...airway }], "RT"), "text/html");
    const cells = doc.querySelectorAll("tbody tr td");
    expect(cells).toHaveLength(4);
    expect(cells[1].textContent).toBe("");
    expect(Array.from(doc.querySelectorAll("thead th")).map(cell => cell.textContent)).toEqual(["Bed", "Name/Initial", "Modality / Mode / Airway", "Current Settings"]);
    expect(cells[2].textContent).toContain(expected);
    expect(cells[3].textContent).toContain("PS 8");
  });

  it("keeps SBAR to active beds, modalities, airways and current settings only", () => {
    const html = buildIcuSbarReport([patient, { ...patient, bed: "OLD", is_active: false }], "RT");
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(doc.body.textContent).toContain("D239");
    expect(doc.body.textContent).toContain("PS 8");
    for (const excluded of ["OLD", "Previous Settings", "Bronch", patient.notes!]) expect(doc.body.textContent).not.toContain(excluded);
  });

  it("prints only the selected history and escapes notes and changes", () => {
    const html = buildIcuHistoryReport("D239", "RT", [{ title: "Updated settings", author: "RT", lines: ["ETT size\nPrevious: 7.5\nCurrent: 6.0", "<script>unsafe</script>"] }]);
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.body.textContent).toContain("Previous: 7.5");
    expect(doc.body.textContent).toContain("Current: 6.0");
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelectorAll("article")).toHaveLength(1);
  });
});
