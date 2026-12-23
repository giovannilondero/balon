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
  let id: string | undefined;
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
          if (msg?.t === "welcome") {
            id = msg.id;
            ready();
          }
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
  return {
    commands,
    welcome,
    kicks,
    latest: () => latest,
    room: () => room,
    id: () => id,
  };
}

async function steerToKick(page: Page, observer: ReturnType<typeof observe>, timeout = 15_000) {
  const arrows = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;
  const held = new Set<string>();
  const set = async (key: string, down: boolean) => {
    if (down === held.has(key)) return;
    if (down) {
      held.add(key);
      await page.keyboard.down(key);
    } else {
      held.delete(key);
      await page.keyboard.up(key);
    }
  };
  const before = observer.kicks.length;
  await page.bringToFront();
  await set("Space", true);
  const deadline = Date.now() + timeout;
  try {
    while (observer.kicks.length === before && Date.now() < deadline) {
      const state = observer.latest();
      const me = state?.players.find((p) => p.id === observer.id());
      if (state && me) {
        const dx = state.ball[0] - me.x;
        const dy = state.ball[1] - me.y;
        await set("ArrowLeft", dx < -15);
        await set("ArrowRight", dx > 15);
        await set("ArrowUp", dy < -15);
        await set("ArrowDown", dy > 15);
      }
      await page.waitForTimeout(50);
    }
  } finally {
    for (const key of [...arrows, "Space"]) await set(key, false);
  }
  return observer.kicks.length > before;
}

const homeHeading = "Who are you playing with?";
const clock = /^\d:\d\d$/;

test("offline solo game, no network", async ({ page }) => {
  const errors: string[] = [];
  observe(page, errors);
  let sockets = 0;
  page.on("websocket", () => sockets++);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: homeHeading })).toBeVisible();
  await page.getByRole("button", { name: "Solo" }).click();
  await expect(page.getByRole("heading", { name: "Play the CPU" })).toBeVisible();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const pause = page.getByRole("button", { name: "Pause" });
  await expect(pause).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(page.locator("#local-status")).toHaveText("Pause");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(pause).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await page.getByRole("button", { name: "Main menu" }).click();
  await expect(page.getByRole("heading", { name: homeHeading })).toBeVisible();
  expect(sockets).toBe(0);
  expect(errors).toEqual([]);
});

test("two players on one keyboard", async ({ page }) => {
  const errors: string[] = [];
  observe(page, errors);
  await page.goto("/");
  await page.getByRole("button", { name: "Two players" }).click();
  await expect(page.getByRole("heading", { name: "Two players on one PC" })).toBeVisible();
  const decrease = page.getByRole("button", { name: "Decrease · Team size" });
  await decrease.click();
  await decrease.click();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.down("KeyD");
  await page.waitForTimeout(500);
  await page.keyboard.up("KeyD");
  await page.keyboard.down("ArrowLeft");
  await page.waitForTimeout(500);
  await page.keyboard.up("ArrowLeft");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await page.getByRole("button", { name: "Main menu" }).click();
  await expect(page.getByRole("heading", { name: homeHeading })).toBeVisible();
  expect(errors).toEqual([]);
});

test("friends room: immediate start, a guest replaces a bot, reconnect, leave", async ({ page, context }) => {
  // Two software-rendered canvas tabs plus a reload can exhaust the total
  // test budget on CI. Keep the individual input and contact deadlines.
  test.setTimeout(90_000);
  const errors: string[] = [];
  const host = observe(page, errors);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: homeHeading })).toBeVisible();
  await page.getByRole("button", { name: "With friends" }).click();
  await expect(page.getByRole("heading", { name: "With friends" })).toBeVisible();
  const decrease = page.getByRole("button", { name: "Decrease · Team size" });
  await decrease.click();
  await decrease.click();
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await host.welcome;
  await expect(page.getByText(clock)).toBeVisible();
  await expect(page).toHaveURL(/\?p=[A-Z0-9]{4}$/);
  await expect.poll(() => {
    const info = host.room();
    return info && { teamSize: info.teamSize, players: info.players, cpu: info.cpu, match: info.match };
  }).toEqual({ teamSize: 1, players: 2, cpu: 1, match: "running" });

  const guest = await context.newPage();
  const other = observe(guest, errors);
  await guest.goto(page.url());
  await expect(guest.getByRole("heading", { name: "Join a game" })).toBeVisible();
  await guest.getByLabel("Name").fill("Ben");
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await other.welcome;
  await expect(guest.getByText(clock)).toBeVisible();
  await expect.poll(() => other.room()?.cpu).toBe(0);
  await expect.poll(() => host.room()?.cpu).toBe(0);
  const invite = page.locator("#copy-link");
  await expect(invite).toBeDisabled();
  await expect(invite).toHaveText("Full");

  await guest.bringToFront();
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
  const kickerObserver = red ? host : other;
  expect(await steerToKick(kicker, kickerObserver)).toBe(true);
  await expect.poll(
    () => host.kicks.at(-1) !== undefined && host.kicks.at(-1) === other.kicks.at(-1),
  ).toBe(true);
  for (const player of [guest, page]) {
    await player.getByRole("button", { name: "Leave" }).click();
    await expect(player.getByRole("heading", { name: homeHeading })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("menu accessibility", async ({ page }) => {
  const analyze = (p: Page) =>
    new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const violations = (results: Awaited<ReturnType<typeof analyze>>) =>
    results.violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: homeHeading })).toBeVisible();
  expect(violations(await analyze(page))).toEqual([]);

  await page.getByRole("button", { name: "Solo" }).click();
  await expect(page.getByRole("heading", { name: "Play the CPU" })).toBeVisible();
  expect(violations(await analyze(page))).toEqual([]);

  await page.goto("/");
  await page.getByRole("button", { name: "With friends" }).click();
  await expect(page.getByRole("heading", { name: "With friends" })).toBeVisible();
  expect(violations(await analyze(page))).toEqual([]);

  await page.goto("/?p=ABCD");
  await expect(page.getByRole("heading", { name: "Join a game" })).toBeVisible();
  expect(violations(await analyze(page))).toEqual([]);
});

test.describe("touch", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });

  test("friends room, kick and leave", async ({ page }) => {
    const errors: string[] = [];
    const host = observe(page, errors);
    await page.goto("/");
    await page.getByRole("button", { name: "With friends" }).tap();
    await expect(page.getByRole("heading", { name: "With friends" })).toBeVisible();
    await page.getByLabel("Name").fill("Ada");
    await page.getByRole("button", { name: "Play", exact: true }).tap();
    await host.welcome;
    const kick = page.getByText("KICK", { exact: true });
    await expect(kick).toBeVisible();
    await kick.tap();
    await expect.poll(() => host.commands.slice(-2)).toEqual([[0, 0, 1], [0, 0, 0]]);
    await page.getByRole("button", { name: "Leave" }).tap();
    await expect(page.getByRole("heading", { name: homeHeading })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("solo game controls and pause", async ({ page }) => {
    const errors: string[] = [];
    observe(page, errors);
    await page.goto("/");
    await page.getByRole("button", { name: "Solo" }).tap();
    await page.getByRole("button", { name: "Play", exact: true }).tap();
    await expect(page.getByText("KICK", { exact: true })).toBeVisible();
    const pause = page.getByRole("button", { name: "Pause" });
    await expect(pause).toBeVisible();
    await pause.tap();
    await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
    await page.getByRole("button", { name: "Main menu" }).tap();
    await expect(page.getByRole("heading", { name: homeHeading })).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("mixed protocol and a full room agree on WebSocket state", async ({ baseURL }) => {
  const endpoint = new URL("/ws", baseURL);
  endpoint.protocol = "ws:";
  const result = await promisify(execFile)(process.execPath, ["scripts/smoke.ts", endpoint.href], { timeout: 25_000 });
  expect(result.stdout).toContain("SMOKE OK");
});
