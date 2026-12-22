// What each mutant's bug does to users of real TS 7.1.2, next to the clean mapper on the same input.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { applyEdits, find, withLsp } from "./support/lsp.ts";
import { project, run, SCRATCH, tsc, TSC } from "./support/project.ts";

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const change = (dir: string, file: string, version: number, text: string) => ({ textDocument: { uri: pathToFileURL(join(dir, file)).href, version }, contentChanges: [{ text }] });
const codes = (response: any) => response.result.items.map((d: any) => d.code);

const renameName = async (mapper: string) => {
  const dir = project("template", mapper);
  return withLsp(dir, ["user.ts", "welcome.tmpl"], async (lsp) => {
    const response = await lsp.at("rename", join(dir, "user.ts"), find(dir, "user.ts", "name:"), { newName: "fullName" });
    applyEdits(response.result.changes);
    return { text: readFileSync(join(dir, "welcome.tmpl"), "utf8"), after: await tsc(dir) };
  });
};

const editTwice = (mapper: string) => {
  const dir = project("template", mapper);
  return withLsp(dir, ["ascii.tmpl", "welcome.tmpl"], async (lsp) => {
    const text = readFileSync(join(dir, "ascii.tmpl"), "utf8");
    const seen = [codes(await lsp.diagnostics(join(dir, "ascii.tmpl")))];
    lsp.notify("textDocument/didChange", change(dir, "ascii.tmpl", 2, `${text}{{ user.nope`));
    seen.push(codes(await lsp.diagnostics(join(dir, "ascii.tmpl"))));
    lsp.notify("textDocument/didChange", change(dir, "ascii.tmpl", 3, `${text}{{ user.nope }}`));
    seen.push(codes(await lsp.diagnostics(join(dir, "ascii.tmpl"))));
    return seen;
  });
};

describe.concurrent("mutants in the real TS 7.1.2 host", () => {
  test("version", async () => expect((await run(TSC, ["--version"], "/")).out.trim()).toBe("Version 7.1.2"));

  // An unknown member after an emoji. True position: line 3, column 14.
  const typo = { "ascii.tmpl": (t: string) => t.replace("Dear {{ user.first-name", "\u{1F600} \u00E9 {{ user.first-nam"), "welcome.tmpl": "" };
  test("clean mapper reports the exact position after an emoji", async () => {
    expect((await tsc(project("template", "template", typo))).out).toMatch(/^ascii\.tmpl\(3,14\): error TS2551/m);
  });
  test("the Markdown mapper passes a correct guide", async () => {
    expect(await tsc(project("api", "markdown"))).toEqual({ code: 0, out: "" });
  });
  test("a UTF-8 mapper reports the same position", async () => {
    expect((await tsc(project("template", "template-utf8", typo))).out).toMatch(/^ascii\.tmpl\(3,14\): error TS2551/m);
  });
  test("utf8-alias-offsets silently misplaces the diagnostic", async () => {
    const { out } = await tsc(project("template", "mutants/utf8-alias-offsets", typo));
    expect(out).toMatch(/^ascii\.tmpl\(3,17\): error TS2551/m);
  });
  test("utf8-offsets loses the whole file to TS18073", async () => {
    expect((await tsc(project("template", "mutants/utf8-offsets", typo))).out).toMatch(/error TS18073: .*verbatim mapping that does not match/);
  });
  test("overwide-verbatim is rejected by the host, so it cannot corrupt a rename", async () => {
    expect((await tsc(project("template", "mutants/overwide-verbatim"))).out).toMatch(/error TS18073/);
  });

  test("clean mapper: IDE rename edits the expression and the project still compiles", async () => {
    const { text, after } = await renameName("template");
    expect(text).toMatch(/^Template with a name in prose[^]*\{\{ user\.fullName \}\}/);
    expect(after).toEqual({ code: 0, out: "" });
  });
  test("rename-first-occurrence: IDE rename rewrites prose and breaks the project", async () => {
    const { text, after } = await renameName("mutants/rename-first-occurrence");
    expect(text).toMatch(/^Template with a fullName in prose[^]*\{\{ user\.name \}\}/);
    expect(after.out).toMatch(/Property 'name' does not exist/);
  });

  test("hang-unclosed: tsc never returns", async () => {
    const edits = { "ascii.tmpl": "{{ abc abc abc abc abc abc abc abc abc abc abc abc abc" };
    const dir = project("template", "mutants/hang-unclosed", edits);
    expect((await run(TSC, ["-p", ".", "--runExternalCode"], dir, 5000)).code).toBe("SIGKILL");
    expect((await tsc(project("template", "template", edits))).out).toMatch(/ascii\.tmpl\(1,1\): error tmpl100: Unclosed/);
  });

  test("crash-unclosed: one keystroke disables the mapper until the server restarts", async () => {
    expect(await editTwice("template")).toEqual([[], [100], [2339]]);
    expect(await editTwice("mutants/crash-unclosed")).toEqual([[], [18069], [18069]]);
  });
  test("state-leak: the editor shows no error for an edited file", async () => {
    expect((await editTwice("mutants/state-leak"))[2]).toEqual([]);
  });
});
