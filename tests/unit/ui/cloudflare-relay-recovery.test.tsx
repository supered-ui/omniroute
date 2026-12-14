// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProxyPoolTab from "@/app/(dashboard)/dashboard/settings/components/proxy/ProxyPoolTab";

const translate = (key: string) => key;
vi.mock("next-intl", () => ({ useTranslations: () => translate, useLocale: () => "en" }));
vi.mock("@/app/(dashboard)/dashboard/settings/components/proxy/ProxyTrafficPanel", () => ({
  default: () => null,
}));
const id = "selected-entry";
let writes: Record<string, unknown>[];
let deployed: Record<string, unknown>[];
let host: string;
let mode: "missing" | "rejected" | "unknown" | "pending";
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  writes = [];
  deployed = [];
  host = "custom.example";
  mode = "missing";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url === "/api/settings/proxies" && init.method === "PATCH") {
        const payload = JSON.parse(String(init.body));
        writes.push(payload);
        host = payload.host;
        return Response.json({ id });
      }
      if (url === "/api/settings/proxies") {
        const missing = mode === "missing" && deployed.length === 0;
        const relayInfo = {
          isRelay: true,
          authMissing: missing,
          repairMode: missing ? "redeploy" : "noop",
          userNotes: "Operator text",
          deployment: {
            projectName: "known-worker",
            pending: mode === "pending" && deployed.length === 0,
          },
        };
        return Response.json({
          items: [
            {
              id,
              name: "Selected relay",
              type: "cloudflare",
              host,
              port: 443,
              status: "active",
              notes: '{"relayAuth":"***","deployment":"private"}',
              relayInfo,
            },
          ],
        });
      }
      if (url === "/api/settings/proxy/test")
        return Response.json({ success: false, authStatus: mode, error: "Access failed" });
      if (url.endsWith("/repair-relay"))
        return Response.json({ error: { message: "Needs recovery" } }, { status: 409 });
      if (url.endsWith("/cloudflare-deploy")) {
        deployed.push(JSON.parse(String(init.body)));
        return Response.json({
          success: true,
          verified: true,
          relayUrl: "https://" + host,
          poolProxyId: id,
        });
      }
      return Response.json({ items: [] });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function action(label: string) {
  const row = screen.getByText("Selected relay").closest("tr")!;
  return Array.from(row.querySelectorAll("button")).find((button) =>
    button.textContent?.trim().endsWith(label)
  );
}
it("edits the selected endpoint without submitting masked private notes", async () => {
  render(<ProxyPoolTab />);
  await screen.findByText("Selected relay");
  fireEvent.click(action("edit")!);
  const address = await screen.findByTestId("proxy-registry-host-input");
  expect(document.querySelector("textarea")?.value).toBe("Operator text");
  fireEvent.change(address, { target: { value: "new.custom.example" } });
  fireEvent.submit(address.closest("form")!);
  await waitFor(() => expect(writes.length).toBe(1));
  expect(writes[0]).toMatchObject({ id, host: "new.custom.example", type: "cloudflare" });
  expect(writes[0]).not.toHaveProperty("notes");
  expect(JSON.stringify(writes)).not.toContain("***");
  await waitFor(() => expect(document.body.textContent).toContain("new.custom.example"));
});
it.each(["missing", "rejected", "pending"] as const)(
  "recovers the %s row by ID and refreshes after verification",
  async (state) => {
    mode = state;
    render(<ProxyPoolTab />);
    await screen.findByText("Selected relay");
    if (state === "rejected") fireEvent.click(action("test")!);
    await waitFor(() => expect(action("repair")).toBeTruthy());
    fireEvent.click(action("repair")!);
    await screen.findByText("cloudflareRelayDeploy");
    expect((document.getElementById("cloudflare-project-name") as HTMLInputElement).value).toBe(
      "known-worker"
    );
    for (const field of ["cloudflare-account-id", "cloudflare-api-token"])
      fireEvent.change(document.getElementById(field)!, { target: { value: "a".repeat(32) } });
    const replace = document.getElementById("cloudflare-replace-auth");
    if (state !== "pending") {
      expect(replace).toBeTruthy();
      fireEvent.click(replace!);
    }
    fireEvent.click(screen.getByText("cloudflareRelayDeploy"));
    await waitFor(() =>
      expect(deployed[0]).toMatchObject({
        proxyId: id,
        projectName: "known-worker",
        replaceAuth: state !== "pending",
      })
    );
    await waitFor(() => expect(action("repair")).toBeFalsy());
  }
);
it("an unmarked rejection does not request a rotation", async () => {
  mode = "unknown";
  render(<ProxyPoolTab />);
  await screen.findByText("Selected relay");
  fireEvent.click(action("test")!);
  await screen.findByText(/Access failed/);
  expect(action("repair")).toBeFalsy();
  expect(deployed).toHaveLength(0);
});
