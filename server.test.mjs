import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./server.mjs";

const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

async function start(classify) {
  const server = createApp(classify);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/api/triage` };
}

async function post(url, body) {
  const response = await fetch(url, { method: "POST", body });
  return { status: response.status, body: await response.json() };
}

let app;
before(async () => { app = await start(); });
after(() => app.server.close());

const send = (text) => post(app.url, JSON.stringify({ text }));

test("обычные заявки возвращают тему и черновик", async () => {
  for (const [text, topic] of [["Где доставка?", "delivery"], ["Какая цена?", "pricing"], ["Привет", "other"]]) {
    const reply = await send(text);
    assert.equal(reply.status, 200);
    assert.equal(reply.body.status, "ready");
    assert.equal(reply.body.topic, topic);
    assert.notEqual(reply.body.draft.trim(), "");
  }
});

for (const body of ["", "{битый json", "null", "{}", '{"text":""}', '{"text":"   "}', '{"text":42}', '{"text":null}']) {
  test(`неверный ввод даёт 400: ${body || "(пустое тело)"}`, async () => {
    assert.deepEqual(await post(app.url, body), { status: 400, body: { status: "invalid_input" } });
  });
}

for (const mark of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`сбой модели ${mark} уходит на ручной разбор`, async () => {
    assert.deepEqual(await send(`Где доставка? ${mark}`), { status: 200, body: MANUAL_REVIEW });
  });
}

test("ждём не дольше лимита, даже если модель игнорирует отмену", async () => {
  const hung = await start(() => new Promise(() => {}));
  try {
    const startedAt = performance.now();
    const reply = await post(hung.url, JSON.stringify({ text: "Где доставка?" }));
    const elapsed = performance.now() - startedAt;
    assert.deepEqual(reply.body, MANUAL_REVIEW);
    assert.ok(elapsed >= 280 && elapsed < 1000, `ответ пришёл через ${Math.round(elapsed)} мс`);
  } finally {
    hung.server.close();
  }
});

test("лишние поля модели не попадают в ответ", async () => {
  const extra = await start(async () => JSON.stringify({ status: "hacked", topic: "other", draft: "Текст", secret: 1 }));
  try {
    const reply = await post(extra.url, JSON.stringify({ text: "Привет" }));
    assert.deepEqual(reply.body, { status: "ready", topic: "other", draft: "Текст" });
  } finally {
    extra.server.close();
  }
});
