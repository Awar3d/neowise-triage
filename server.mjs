import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify as mockClassify } from "./mock-ai.mjs";

const TOPICS = ["delivery", "pricing", "other"];
const MODEL_TIMEOUT_MS = 300;
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function isFilledString(value) {
  return typeof value === "string" && value.trim() !== "";
}

// Возвращает текст заявки или null, если тело запроса не подходит.
function parseInput(body) {
  try {
    const text = JSON.parse(body)?.text;
    return isFilledString(text) ? text : null;
  } catch {
    return null;
  }
}

// Сигнал просит модель остановиться, а race не даёт ждать дольше лимита,
// даже если модель этот сигнал проигнорирует.
async function askModel(classify, text) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Model timeout"));
      controller.abort();
    }, MODEL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Единственное место, где проверяется ответ AI.
async function triage(classify, text) {
  try {
    const answer = JSON.parse(await askModel(classify, text));
    if (!TOPICS.includes(answer?.topic)) throw new Error("Unknown topic");
    if (!isFilledString(answer.draft)) throw new Error("Empty draft");
    return { status: "ready", topic: answer.topic, draft: answer.draft };
  } catch (error) {
    console.warn("Ручной разбор:", error?.message);
    return MANUAL_REVIEW;
  }
}

async function handleTriage(request, response, classify) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = parseInput(Buffer.concat(chunks).toString("utf8"));
  if (text === null) return json(response, 400, { status: "invalid_input" });
  return json(response, 200, await triage(classify, text));
}

// classify передаётся параметром, чтобы в тестах подставлять свою модель.
export function createApp(classify = mockClassify) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response, classify);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

// При импорте из тестов сервер сам не запускается.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
}
