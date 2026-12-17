// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const html = readFileSync("server/registry/admin.html", "utf8");
const get = (selector: string) =>
  document.querySelector<HTMLInputElement>(selector)!;
const click = (selector: string) => get(selector).click();
const source = "https://example.com/set.json";
const release = {
  id: "https://example.com/#dictionary",
  publisherId: "writer",
  releaseId: "digest",
  extension: {
    url: "https://example.com/bundle.js",
    meta: {
      version: "2",
      integrity: "sha384-check",
      icon: "https://example.com/icon.png",
      translations: {
        en: { title: "<img src=bad>", description: "A dictionary" },
        es: { title: "Diccionario" },
      },
      permissions: ["reading:position"],
      optionalPermissions: ["reading:selection"],
      network: ["cdn.example.com"],
    },
  },
};
const pending = {
  id: "submission",
  category: "study",
  revision: 2,
  source,
  release,
  state: "pending",
  live: {
    extension: {
      meta: {
        version: "1",
        permissions: ["reading:position"],
        network: ["old.example.com"],
      },
    },
  },
  history: [
    {
      reviewer: "admin",
      action: "reject",
      at: 1234,
      notes: "Private text",
      feedback: "Explain changes",
    },
  ],
};
async function setup(item: object = pending, ...others: object[]) {
  vi.resetModules();
  document.body.innerHTML = html.slice(
    html.indexOf("<body>") + 6,
    html.indexOf("</body>")
  );
  const dialog = document.querySelector("dialog")!;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
  const request = vi.fn(async (url: string, _options?: RequestInit) =>
    Response.json(
      url.endsWith("queue")
        ? { items: [item, ...others], builtins: [{ id: "maps", revision: 0 }] }
        : { ok: true }
    )
  );
  vi.stubGlobal("fetch", request);
  await import("../../../server/registry/admin.js");
  await vi.waitFor(() => expect(get("#items button")).toBeTruthy());
  return {
    request,
    dialog,
    decision: () => JSON.parse(String(request.mock.calls[1]?.[1]?.body)),
  };
}
afterEach(async () => {
  await vi.waitFor(() => expect(get("#refresh").disabled).toBe(false));
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});
describe("registry review", () => {
  it("shows access changes, reviewed files and notes without embedding publisher markup", async () => {
    await setup();
    expect(get("#review h2").textContent).toBe("<img src=bad>");
    expect(get("#review h2 img")).toBeNull();
    expect(get("ins").textContent).toContain("reading:selection");
    expect(get("del").textContent).toContain("old.example.com");
    expect(get("#manifest").textContent).toContain("sha384-check");
    expect(get("#history").textContent).toContain("Private text");
    expect(get("#media").textContent).toContain("Diccionario");
    for (const selector of ["#review img", "#manifest a"]) {
      const node = get(selector);
      expect(node.getAttribute("src") ?? node.getAttribute("href")).toMatch(
        /^\/api\/registry\/asset\?submissionId=submission&/
      );
    }
  });
  it("distinguishes the same version by publisher and digest in search, queue and confirmation", async () => {
    const second = {
      ...pending,
      id: "updated",
      release: { ...release, releaseId: "cafe".repeat(16) },
    };
    await setup(pending, second);
    const search = (query: string) => {
      get("#search").value = query;
      get("#search").dispatchEvent(new Event("input"));
    };
    search("DICTIONARY");
    expect(document.querySelectorAll("#items button")).toHaveLength(2);
    search(second.release.releaseId);
    expect(document.querySelectorAll("#items button")).toHaveLength(1);
    expect(get("#items button").textContent).toContain("writer · cafecafecafe");
    click("#actions .primary");
    expect(get("dialog").textContent).toContain("writer · cafecafecafe");
  });
  it.each([400, 413])(
    "preserves selected release, notes and editorial draft on %i",
    async (status) => {
      const { request } = await setup(pending, { ...pending, id: "second" });
      click("#items button:last-child");
      get("#private textarea").value = "My draft";
      get("[name=category]").value = "tools";
      click("[name=feature]");
      get("[name=artwork]").value = "https://example.com/banner.png";
      get("#copy input:nth-child(2)").value = "My copy";
      request.mockResolvedValueOnce(
        Response.json({ error: "Edit your copy" }, { status })
      );
      click("#actions .primary");
      click("#send");
      await vi.waitFor(() =>
        expect(get("#message").textContent).toBe("Edit your copy")
      );
      expect(request).toHaveBeenCalledTimes(2);
      expect(get("#items button:last-child").hasAttribute("aria-current")).toBe(
        true
      );
      expect(get("#private textarea").value).toBe("My draft");
      expect(get("[name=category]").value).toBe("tools");
      expect(get("#copy input:nth-child(2)").value).toBe("My copy");
    }
  );
  it("keeps rejected feedback after a non-JSON size error and clears it on a new selection", async () => {
    const { request } = await setup(pending, { ...pending, id: "second" });
    request.mockResolvedValueOnce(new Response("Too large", { status: 413 }));
    click("#actions .danger");
    get("#feedback textarea").value = "Still editing";
    click("#send");
    await vi.waitFor(() => expect(get("#refresh").disabled).toBe(false));
    click("#actions .danger");
    expect(get("#feedback textarea").value).toBe("Still editing");
    click("#cancel");
    click("#items button:last-child");
    click("#actions .danger");
    expect(get("#feedback textarea").value).toBe("");
  });
  it.each([401, 403])(
    "purges private content after a %i decision response",
    async (status) => {
      const { request } = await setup();
      request.mockResolvedValueOnce(new Response(null, { status }));
      get("#private textarea").value = "Internal";
      click("#actions .danger");
      get("#feedback textarea").value = "Try again";
      click("#send");
      await vi.waitFor(() => expect(get("#review").textContent).toBe(""));
      expect(request).toHaveBeenCalledTimes(2);
      expect(get("#items").textContent).toBe("");
      expect(get("#feedback textarea").value).toBe("");
      expect(get("#confirmation-release").textContent).toBe("");
    }
  );
  it("requires feedback independently of internal notes and refreshes on conflict", async () => {
    const { request, decision, dialog } = await setup();
    request.mockResolvedValueOnce(
      Response.json({ error: "Review changed" }, { status: 409 })
    );
    get("#private textarea").value = "For reviewers";
    click("#actions .danger");
    click("#send");
    expect(dialog.open).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    get("#feedback textarea").value = "Please explain the new access";
    click("#send");
    expect(decision()).toEqual({
      action: "reject",
      submissionId: pending.id,
      decisionId: expect.any(String),
      revision: 2,
      feedback: "Please explain the new access",
      notes: "For reviewers",
    });
    await vi.waitFor(() =>
      expect(get("#message").textContent).toBe("Review changed")
    );
    expect(request).toHaveBeenCalledTimes(3);
  });
  it("submits a built-in placement with translations and no verification or install flags", async () => {
    const { decision } = await setup();
    get("#filter").value = "builtin";
    get("#filter").dispatchEvent(new Event("change"));
    click("[name=feature]");
    get("[name=rank]").value = "3";
    get("[name=artwork]").value = "https://example.com/maps.png";
    get("#copy input:nth-child(2)").value = "Explore";
    click("#add");
    get("#copy div:last-child input").value = "es";
    get("#copy div:last-child input:nth-child(2)").value = "Explora";
    click("#actions .primary");
    click("#send");
    expect(decision()).toEqual({
      action: "curate",
      builtinId: "maps",
      revision: 0,
      decisionId: expect.any(String),
      editorial: {
        category: "other",
        feature: {
          rank: 3,
          artwork: "https://example.com/maps.png",
          copy: { en: "Explore", es: "Explora" },
        },
      },
    });
  });
  it("replays exactly the reserved decision", async () => {
    const retry = {
      action: "approve",
      submissionId: pending.id,
      decisionId: "original",
      revision: 2,
      notes: "reviewed",
    };
    const { decision } = await setup({
      ...pending,
      state: "publishing",
      retry,
    });
    expect(get("#filter option").textContent).toBe("Pending review (1)");
    click("#actions button");
    click("#send");
    expect(decision()).toEqual(retry);
  });
  it("does not offer a retry against a different release", async () => {
    await setup({
      ...pending,
      retry: { action: "approve", submissionId: "other" },
    });
    expect(get("#actions button")).toBeNull();
  });
  it("clears private data if access is revoked during review", async () => {
    const { request } = await setup();
    request.mockResolvedValueOnce(new Response(null, { status: 403 }));
    click("#refresh");
    await vi.waitFor(() => expect(get("#review").textContent).toBe(""));
    expect(get("#items").textContent).toBe("");
    expect(get("#message").textContent).toContain("review access");
  });
});
