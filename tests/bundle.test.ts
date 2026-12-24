import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build, type InlineConfig } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

/** I moduli che finiscono nel bundle, senza scrivere niente su disco. */
async function bundled(config: InlineConfig) {
  const modules: string[] = [];
  await build({
    ...config,
    logLevel: "silent",
    build: { ...config.build, write: false },
    plugins: [{
      name: "modules",
      generateBundle(_, bundle) {
        for (const chunk of Object.values(bundle)) if (chunk.type === "chunk") modules.push(...Object.keys(chunk.modules));
      },
    }],
  });
  return modules;
}

// Effect serve solo ai test: nel client pesava 37 kB su 126.
for (const [name, config] of Object.entries({
  client: { configFile: `${root}vite.config.ts`, root: `${root}client` },
  worker: {
    configFile: false, root, ssr: { noExternal: true },
    build: { ssr: "server/worker.ts", rolldownOptions: { external: /^cloudflare:/ } },
  },
} satisfies Record<string, InlineConfig>)) {
  test(`${name}: nessun modulo di effect nel bundle`, async () => {
    const modules = await bundled(config);
    assert.ok(modules.some(id => id.endsWith("shared/messages.ts")) && modules.some(id => id.includes("/@typeonce/ritmo/")));
    assert.deepEqual(modules.filter(id => /\/node_modules\/effect\//.test(id)), []);
  });
}
