import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { parseClientMessage, parseServerMessage } from "../shared/messages.ts";
import { decodeSnapshot } from "../shared/snapshot.ts";
import type { RoomInfo, Snapshot } from "../shared/protocol.ts";

function observe(page: Page, errors: string[]) {
  const commands: number[][] = [];
  let room: RoomInfo | undefined;
  let latest: Snapshot | undefined;
  const kicks: number[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  const welcome = new Promise<void>((ready) => {
    page.on("websocket", (socket) => {
      socket.on("framereceived", ({ payload }) => {
        if (typeof payload === "string") {
          const msg = parseServerMessage(payload);
          if (msg?.t === "welcome") ready();
          if (msg?.t === "joined" || msg?.t === "room") room = msg.room;
        } else {
          const state = decodeSnapshot(Uint8Array.from(payload).buffer, room?.roster, room?.rosterVersion);
          if (!state) return errors.push("Undecodable snapshot");
          latest = state;
          for (const event of state.events) if (event.type === "kick") kicks.push(event.tick);
        }
      });
      socket.on("framesent", ({ payload }) => {
        const msg = parseClientMessage(payload.toString());
        // A resync may repeat the current level. Check the actual transitions.
        if (msg?.t === "input" && commands.at(-1)?.join() !== msg.i.join()) commands.push(msg.i);
      });
    });
  });
  return { commands, welcome, kicks, latest: () => latest };
}

test("online match, keyboard kick, guest reconnect and exit", async ({ page, context }) => {
  // Two software-rendered WebGL tabs plus a reload can exhaust the total
  // test budget on CI. Keep the individual input and contact deadlines.
  test.setTimeout(60_000);
  const errors: string[] = [];
  const host = observe(page, errors);
  await page.goto("/");
  await host.welcome;
  await page.getByLabel("Your name").fill("Ada");
  await page.getByRole("button", { name: "Online with code" }).click();
  await page.getByRole("button", { name: "Create match" }).click();
  const start = page.getByRole("button", { name: "Start match" });
  await expect(start).toBeVisible();

  const guest = await context.newPage();
  const other = observe(guest, errors);
  await guest.goto(page.url());
  await other.welcome;
  await guest.getByLabel("Your name").fill("Ben");
  await guest.getByRole("region", { name: /invited/ }).getByRole("button", { name: "Join" }).click();
  await expect(guest.getByText("Waiting for Ada to start the match")).toBeVisible();
  await start.click();
  const clock = /^\d+:\d\d$/;
  await expect(page.getByText(clock)).toBeVisible();
  await expect(guest.getByText(clock)).toBeVisible();
  await guest.keyboard.down("ArrowLeft");
  await guest.keyboard.press("Space");
  await guest.keyboard.up("ArrowLeft");
  await expect.poll(() => other.commands.slice(-4)).toEqual([[-100, 0, 0], [-100, 0, 1], [-100, 0, 0], [0, 0, 0]]);
  await guest.reload();
  await expect(guest.getByText(clock)).toBeVisible();
  // Kick-off is random. Drive the eligible player from spawn to the ball
  // with kick held and require both browsers to receive the same contact.
  await expect.poll(() => other.latest()?.match).toBe("running");
  const red = other.latest()!.kickoffTeam === "red";
  const kicker = red ? page : guest;
  const direction = red ? "ArrowRight" : "ArrowLeft";
  await kicker.bringToFront();
  await kicker.keyboard.down("Space");
  await kicker.keyboard.down(direction);
  await expect.poll(() => host.kicks.length, { timeout: 10_000 }).toBe(1);
  await kicker.keyboard.up(direction);
  await kicker.keyboard.up("Space");
  await expect.poll(() => other.kicks).toEqual(host.kicks);
  for (const player of [guest, page]) {
    await player.getByRole("button", { name: "Leave" }).click();
    await expect(player.getByLabel("Your name")).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("lobby accessibility", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create match" })).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)])).toEqual([]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });

  test("host can start before touch controls appear, then kick and release", async ({ page }) => {
    const errors: string[] = [];
    const host = observe(page, errors);
    await page.goto("/");
    await host.welcome;
    await page.getByLabel("Your name").fill("Ada");
    await page.getByRole("button", { name: "Play against the CPU" }).tap();
    const kick = page.getByText("KICK", { exact: true });
    const start = page.getByRole("button", { name: "Start match" });
    await expect(start).toBeVisible();
    await expect(kick).toBeHidden();
    await start.tap();
    await kick.tap();
    await expect.poll(() => host.commands.slice(-2)).toEqual([[0, 0, 1], [0, 0, 0]]);
    await page.getByRole("button", { name: "Leave" }).tap();
    await expect(page.getByLabel("Your name")).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("mixed protocol and a full room agree on WebSocket state", async ({ baseURL }) => {
  const endpoint = new URL("/ws", baseURL);
  endpoint.protocol = "ws:";
  const result = await promisify(execFile)(process.execPath, ["scripts/smoke.ts", endpoint.href], { timeout: 25_000 });
  expect(result.stdout).toContain("SMOKE OK");
});
