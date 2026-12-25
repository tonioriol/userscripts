import { describe, it, expect, beforeEach, afterEach, vi, onTestFinished } from "vitest";
import { JSDOM } from "jsdom";

import { createRedditSlopSleuth } from "./redditslopsleuth.user.js";

let dom;
let document;
let window;

let fetchCalls;
let engine;

  beforeEach(() => {
  dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
    url: "https://www.reddit.com/",
  });

  window = dom.window;
  document = window.document;

  fetchCalls = [];
    const fetchFn = async (url) => {
      fetchCalls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        async json() {
          return {
            data: {
              created_utc: Math.floor(Date.now() / 1000) - 10 * 24 * 60 * 60,
              comment_karma: 10,
              link_karma: 5,
              is_employee: false,
            },
          };
        },
      };
    };

  engine = createRedditSlopSleuth({ win: window, doc: document, fetchFn });

  global.window = window;
  global.document = document;
  global.Node = window.Node;
  global.localStorage = window.localStorage;
});

afterEach(() => {
  delete global.window;
  delete global.document;
  delete global.Node;
  delete global.localStorage;
});

describe("RedditSlopSleuth", () => {
  describe("scoring", () => {
    it("scores suspicious usernames", () => {
      const r1 = engine.scoreUsername("SomeBot");
      const r2 = engine.scoreUsername("John-Doe1234");
      expect(r1.score).toBeGreaterThan(0);
      expect(r2.score).toBeGreaterThan(0);
    });

    it("scores very short generic replies as bot-ish text (no early return)", () => {
      const s = engine.scoreTextSignals("lol");
      expect(s.botText.score).toBeGreaterThanOrEqual(2);
      expect(s.botText.reasons.join(" ")).toContain("generic very short reply");
    });

    it("scores link spam and suspicious TLDs even for short messages", () => {
      const s = engine.scoreTextSignals(
        "check this https://shady.xyz and also https://other.xyz"
      );
      expect(s.botText.score).toBeGreaterThanOrEqual(6);
      expect(s.botText.reasons.join(" ")).toContain("suspicious TLD");
      expect(s.botText.reasons.join(" ")).toContain("multiple links");
    });

    it("scores AI self-disclosure in text", () => {
      const text =
        "As an AI language model I can help you with this question. " +
        "Here is additional content that makes the message long enough to analyze properly.";
      const s = engine.scoreTextSignals(text);
      expect(s.ai.score).toBeGreaterThanOrEqual(10);
      expect(s.ai.reasons.join(" ")).toContain("self-disclosed");
    });

    it("does not treat generic 'I can help' phrasing as AI self-disclosure", () => {
      const s = engine.scoreTextSignals(
        "I can help you with this question. Here is some additional content to make it long enough."
      );

      expect(s.ai.reasons.join(" ")).not.toContain("self-disclosed AI (+10)");
    });

    it("scores structural patterns (headings + revision markers) as AI-ish", () => {
      const text = [
        "Análisis técnico del accidente",
        "",
        "(EDIT:) Actualizaciones:",
        "- Añadido dato 1",
        "- Añadido dato 2",
        "",
        "Contexto:",
        "Texto largo ".repeat(80),
        "",
        "Reconstrucción:",
        "Más texto ".repeat(80),
        "",
        "(EDIT2:) Actualizaciones:",
        "- Añadida fuente",
      ].join("\n");

      const s = engine.scoreTextSignals(text);
      expect(s.ai.score).toBeGreaterThan(0);
      expect(s.ai.reasons.join(" ")).toMatch(/section density|revision markers/i);
    });

    it("scores meta 'let me analyze' framing as AI-ish", () => {
      const s = engine.scoreTextSignals(
        "The user is asking whether this was LLM generated. Let me analyze the text carefully."
      );
      expect(s.ai.score).toBeGreaterThan(0);
      expect(s.ai.reasons.join(" ")).toContain("meta");
    });

    it("detects near-duplicate messages by the same user even when URLs/numbers change", () => {
      const perUserHistory = new Map();
      const t1 =
        "Here is my detailed explanation of what happened, read https://example.com/?id=123 for context. Thanks.";
      const t2 =
        "Here is my detailed explanation of what happened, read https://example.com/?id=999 for context. Thanks.";

      const s1 = engine.scoreTextSignals(t1, { perUserHistory });
      const s2 = engine.scoreTextSignals(t2, { perUserHistory });

      expect(s1.botText.reasons.join(" ")).not.toContain("near-duplicate");
      expect(s2.botText.score).toBeGreaterThanOrEqual(2);
      expect(s2.botText.reasons.join(" ")).toContain("near-duplicate");
    });

    it("classifies as human when signals are low and profile is strong", () => {
      const c = engine.classify({
        botScore: 0,
        aiScore: 0,
        profileScore: -4,
        showHumanBadges: true,
      });
      expect(c.kind).toBe("human");
      expect(c.emoji).toBe("✅");
    });

    it("stores v2 labels and exports JSON", async () => {
      await engine.start();

      const root = document.createElement("div");
      root.innerHTML = `
        <div class="comment">
          <a class="author">UserZ</a>
          <div class="md"><p>This is a fairly normal comment with some content. Not too long.</p></div>
        </div>
      `;
      document.body.appendChild(root);

      await engine.scanRoot(document);
      const badge = root.querySelector('[data-rss-badge="true"]');
      expect(badge).toBeTruthy();

      badge.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      const popover = document.querySelector(".rss-popover");
      expect(popover).toBeTruthy();
      expect(popover.textContent).toContain("Label item");

      const btn = popover.querySelector('[data-rss-label-item="human"]');
      expect(btn).toBeTruthy();
      btn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

      const stored = JSON.parse(window.localStorage.getItem("rss:v2:labels") || "null");
      expect(stored).toBeTruthy();
      expect(Array.isArray(stored.records)).toBe(true);
      expect(stored.records.some((r) => r.kind === "item" && r.label === "human")).toBe(true);
    });

    it("keeps model history and can undo a tune", async () => {
      await engine.start();

      const root = document.createElement("div");
      root.innerHTML = `
        <div class="comment">
          <a class="author">UndoUser</a>
          <div class="md"><p>This is a fairly normal comment with some content. Not too long.</p></div>
        </div>
      `;
      document.body.appendChild(root);
      await engine.scanRoot(document);

      const badge = root.querySelector('[data-rss-badge="true"]');
      expect(badge).toBeTruthy();

      // Open popover and label as AI to trigger a train step.
      badge.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      const popover = document.querySelector(".rss-popover");
      const btnAi = popover.querySelector('[data-rss-label-item="ai"]');
      expect(btnAi).toBeTruthy();
      btnAi.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

      const histRaw = window.localStorage.getItem("rss:v2:modelHistory");
      const hist = histRaw ? JSON.parse(histRaw) : null;
      expect(Array.isArray(hist)).toBe(true);
      expect(hist.length).toBeGreaterThanOrEqual(1);

      // Open drawer, then click Undo tune.
      const gear = document.querySelector(".rss-gear");
      gear.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      const undoBtn = document.querySelector('[data-rss-v2-undo="model"]');
      expect(undoBtn).toBeTruthy();
      undoBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
  });

  describe("profile fetch", () => {
    it("fetches /about.json and caches", async () => {
      const p1 = await engine.__test.getUserProfile("SomeUser");
      const p2 = await engine.__test.getUserProfile("SomeUser");

      expect(p1).toBeTruthy();
      expect(p2).toBeTruthy();
      expect(fetchCalls.filter((u) => u.includes("/user/SomeUser/about.json")).length).toBe(1);
    });

    it("backs off on 429 and avoids hammering the endpoint", async () => {
      let n = 0;
      const fetchFn = async (url) => {
        n += 1;
        fetchCalls.push(String(url));
        return {
          ok: false,
          status: 429,
          headers: {
            get(name) {
              if (name === "x-ratelimit-reset") return "60";
              return null;
            },
          },
          async json() {
            return {};
          },
        };
      };

      engine = createRedditSlopSleuth({ win: window, doc: document, fetchFn });

      const p1 = await engine.__test.getUserProfile("RateLimitedUser");
      const p2 = await engine.__test.getUserProfile("RateLimitedUser");

      expect(p1).toBeNull();
      expect(p2).toBeNull();
      expect(n).toBe(1);
    });
  });

  describe("history fetch", () => {
    it("caches history per endpoint (overview/comments/submitted)", async () => {
      const seen = { overview: 0, comments: 0, submitted: 0 };
      const fetchFn = async (url) => {
        const u = String(url);
        if (u.includes("/overview.json")) seen.overview += 1;
        if (u.includes("/comments.json")) seen.comments += 1;
        if (u.includes("/submitted.json")) seen.submitted += 1;

        return {
          ok: true,
          status: 200,
          headers: new Map(),
          async json() {
            // Minimal listing shape for overview/comments/submitted
            return {
              data: {
                children: [
                  {
                    data: {
                      created_utc: Math.floor(Date.now() / 1000) - 3600,
                      subreddit: "testsub",
                      url: "https://example.com/post",
                      title: "hello world",
                      body: "hello world",
                      permalink: "/r/testsub/comments/abc123/x",
                    },
                  },
                ],
              },
            };
          },
        };
      };

      engine = createRedditSlopSleuth({
        win: window,
        doc: document,
        fetchFn,
        options: {
          v2: {
            enableHistoryFetch: true,
            enableExtendedHistoryFetch: true,
            historyDailyQuotaPerUser: 50,
          },
        },
      });

      // First run should fetch extended history once.
      await engine.start();
      await engine.__test.refreshAllBadges();

      // Second recompute should hit caches (no additional fetches).
      await engine.__test.refreshAllBadges();

      // We can't guarantee the test creates an entry that triggers fetch; force it by adding an entry.
      // Inject a comment so computeEntry runs and hits uncertain band gating.
      const root = document.createElement("div");
      root.innerHTML = `
        <div class="comment">
          <a class="author">SomeUser</a>
          <div class="md"><p>This is some moderately long text that might fall into the uncertain band for ML.</p></div>
        </div>
      `;
      document.body.appendChild(root);
      await engine.scanRoot(document);

      // Trigger recompute again after injection.
      await engine.__test.refreshAllBadges();

      // At least one of the endpoints should have been fetched, but not repeatedly.
      expect(seen.overview).toBeLessThanOrEqual(2);
      expect(seen.comments).toBeLessThanOrEqual(2);
      expect(seen.submitted).toBeLessThanOrEqual(2);
    });
  });

  describe("DOM scan + badge", () => {
    it("injects a clickable badge next to a username", async () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <div class="comment">
          <a class="author" href="/user/SomeBot1234">SomeBot1234</a>
          <div class="md"><p>lol</p></div>
        </div>
      `;

      await engine.scanRoot(root);

      const badge = root.querySelector('[data-rss-badge="true"]');
      expect(badge).toBeTruthy();

      const author = root.querySelector(".author");
      expect(author.nextElementSibling).toBe(badge);
    });

    it("inserts badge outside the author link to avoid Reddit navigation/hovercard capture", async () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <div class="comment">
          <a class="author" href="/user/UserX"><span class="whitespace-nowrap">UserX</span></a>
          <div class="md"><p>hello</p></div>
        </div>
      `;

      await engine.scanRoot(root);

      const badge = root.querySelector('[data-rss-badge="true"]');
      expect(badge).toBeTruthy();
      expect(badge.closest("a")).toBeNull();

      const author = root.querySelector("a.author");
      expect(author.nextElementSibling).toBe(badge);
    });

    it("opens the popover when clicking a badge (mobile-friendly)", async () => {
      // Mount UI by starting the engine.
      await engine.start();

      const root = document.createElement("div");
      root.innerHTML = `
        <div class="comment">
          <a class="author">UserX</a>
          <div class="md">
            <p>As an AI language model I can help with this question in a structured way.</p>
            <p>This is additional filler to ensure it is analyzed.</p>
          </div>
        </div>
      `;
      document.body.appendChild(root);

      await engine.scanRoot(document);

      const badge = root.querySelector('[data-rss-badge="true"]');
      expect(badge).toBeTruthy();

      badge.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

      const popover = document.querySelector(".rss-popover");
      expect(popover).toBeTruthy();
      expect(popover.style.display).toBe("block");

      // Badge click should not force-open the drawer.
      const drawer = document.querySelector(".rss-drawer");
      expect(drawer).toBeTruthy();
      expect(drawer.style.display).toBe("none");
    });

    it("opens the side panel when clicking the gear", async () => {
      await engine.start();

      const gear = document.querySelector(".rss-gear");
      expect(gear).toBeTruthy();

      gear.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

      const drawer = document.querySelector(".rss-drawer");
      expect(drawer).toBeTruthy();
      expect(drawer.style.display).toBe("block");
    });

    it("injects on home feed when author isn't visible by reading author-name from overflow menu", async () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <article>
          <span slot="credit-bar">
            <a data-testid="subreddit-name" href="/r/example/">r/example</a>
          </span>
          <shreddit-post-overflow-menu author-name="digitally_satisfied"></shreddit-post-overflow-menu>
          <div data-click-id="text"><p>hello</p></div>
        </article>
      `;

      await engine.scanRoot(root);

      const badge = root.querySelector('[data-rss-badge="true"]');
      expect(badge).toBeTruthy();
      // Should use author-name attribute.
      expect(badge.dataset.rssTooltip).toContain("digitally_satisfied");
    });

    it("inserts comment badge after rpl-hovercard to avoid being covered by the handle", async () => {
      const root = document.createElement("div");
      root.innerHTML = `
        <div data-testid="comment">
          <div class="author-name-meta">
            <rpl-hovercard>
              <div class="author-name-meta">
                <a class="truncate" href="/user/UserY">UserY</a>
              </div>
              <div slot="content"><a href="/user/NotTheAuthor">NotTheAuthor</a></div>
            </rpl-hovercard>
          </div>
          <div data-testid="comment"><p>hello</p></div>
        </div>
      `;

      await engine.scanRoot(root);

      const hover = root.querySelector("rpl-hovercard");
      expect(hover).toBeTruthy();
      const badge = root.querySelector('[data-rss-badge="true"]');
      expect(badge).toBeTruthy();
      expect(hover.nextElementSibling).toBe(badge);
    });
  });
});

const trainingKey = 'rss:v2:train-data';
const labelsKey = 'rss:v2:labels';
const modelKey = 'rss:v2:model';
const newEngine = () => createRedditSlopSleuth({ win: window, doc: document, fetchFn: async () => ({ status: 404, ok: false }) });

it.each([1000, 5000])('preserves %i collected rows and warns once instead of discarding them', async count => {
  const records = Array.from({ length: count }, (_, i) => ({ text: String(i) }));
  const saved = JSON.stringify({ records });
  window.localStorage.setItem(trainingKey, saved);
  if (count === 1000) {
    const write = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function (key, value) {
      if (value.length > saved.length) throw new window.DOMException('Full', 'QuotaExceededError');
      write.call(this, key, value);
    };
  }
  window.alert = vi.fn();
  const collector = newEngine();
  for (const text of ['new', 'next']) await collector.__test.v2RememberTrainRow({ text });
  expect(JSON.parse(window.localStorage.getItem(trainingKey)).records.length).toBe(count);
  expect(window.localStorage.getItem(trainingKey) === saved).toBe(true);
  expect(collector.__test._state.v2TrainPersisted.length).toBe(count);
  expect(window.alert).toHaveBeenCalledTimes(1);
});

async function openItem(tab, author) {
  const root = document.createElement('div');
  root.innerHTML = `<div class="comment"><a class="author">${author}</a><div class="md">This is a fairly normal comment by ${author}.</div></div>`;
  document.body.appendChild(root);
  await tab.scanRoot(root);
  root.querySelector('[data-rss-badge]').click();
  return [...document.querySelectorAll('[data-rss-label-item="ai"]')].at(-1);
}

it('keeps both labels, training rows and tune snapshots from stale tabs', async () => {
  const other = newEngine();
  (await openItem(engine, 'FirstUser')).click();
  const tuned = JSON.parse(window.localStorage.getItem(modelKey));
  (await openItem(other, 'SecondUser')).click();
  expect(JSON.parse(window.localStorage.getItem(labelsKey)).records.map(r => r.username)).toEqual(['FirstUser', 'SecondUser']);
  expect(JSON.parse(window.localStorage.getItem(trainingKey)).records).toHaveLength(2);
  const history = JSON.parse(window.localStorage.getItem('rss:v2:modelHistory'));
  expect(history).toHaveLength(2);
  expect(history[1].bias).toBe(tuned.bias);
});

it('warns on a rejected durable label and skips tuning', async () => {
  const label = await openItem(engine, 'LabelUser');
  const write = window.Storage.prototype.setItem;
  window.Storage.prototype.setItem = function (key, value) {
    if (this === window.localStorage && key === labelsKey) throw new window.DOMException('Full', 'QuotaExceededError');
    write.call(this, key, value);
  };
  window.alert = vi.fn();
  label.click();
  expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/label.*not saved/i));
  expect(window.localStorage.getItem(modelKey)).toBeNull();
});

it('does not resurrect session copies after clear and reset', async () => {
  window.sessionStorage.setItem(labelsKey, JSON.stringify({ records: [{ label: 'ai' }] }));
  window.sessionStorage.setItem(modelKey, JSON.stringify({ kind: 'logreg-binary', bias: 123, weights: {}, updatedAt: 123 }));
  const tab = newEngine();
  await tab.start();
  document.querySelector('.rss-gear').click();
  for (const key of ['labels', 'model']) document.querySelector(`[data-rss-v2-reset="${key}"]`).click();
  const restored = newEngine().__test._state;
  expect(restored.v2Labels.records).toHaveLength(0);
  expect(restored.v2Model.bias).toBe(engine.__test._state.v2Model.bias);
});

it.each(['denied', 'missing'])('reports %s clipboard access for training exports', async mode => {
  await engine.start();
  document.querySelector('.rss-gear').click();
  if (mode === 'denied') Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText: async () => { throw new window.DOMException('Denied', 'NotAllowedError'); } },
  });
  window.alert = vi.fn();
  document.querySelector('[data-rss-v2-export="train-jsonl-all"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/copy failed/i));
});

it('keeps training data when clear is cancelled', async () => {
  await engine.start();
  await engine.__test.v2RememberTrainRow({ text: 'keep' });
  document.querySelector('.rss-gear').click();
  window.confirm = () => false;
  document.querySelector('[data-rss-v2-reset="train"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(JSON.parse(window.localStorage.getItem(trainingKey)).records).toHaveLength(1);
});

const AI_TEXT = 'To address your question, let us break it down into a few key points. First, consider the primary constraint. Next, evaluate the trade-offs. In conclusion, the optimal approach depends on your goals.';
const reply = (data, status = 200) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => ({ data }) });
// 25 comments, one a day, in five subreddits
const dailyHistory = { children: Array.from({ length: 25 }, (_, i) => ({
  kind: 't1',
  data: { created_utc: 1760000000 + i * 86400, subreddit: `sub${i % 5}`, body: `Comment number ${i} about something else` },
})) };
const historyEngine = (fetchFn, v2 = {}) => createRedditSlopSleuth({
  win: window, doc: document, fetchFn,
  options: { v2: { enableHistoryFetch: true, trainHistoryMode: 'force', historyDailyQuotaPerUser: 50, ...v2 } },
});
const addComment = (author, text, permalink = '') => {
  const root = document.createElement('div');
  root.innerHTML = `<div class="comment"><a class="author">${author}</a><div class="md">${text}</div>${permalink && `<a href="${permalink}">link</a>`}</div>`;
  document.body.appendChild(root);
  return root;
};
const entriesOf = tab => [...tab.__test._state.entries.values()];

it('keeps history features within 0..1', async () => {
  const tab = historyEngine(async url => reply(url.includes('/about.json') ? {} : dailyHistory), { enableExtendedHistoryFetch: true });
  addComment('DailyUser', AI_TEXT);
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  const scan = tab.scanRoot(document);
  await vi.runAllTimersAsync();
  await scan;
  const history = Object.entries(entriesOf(tab)[0].ml.features).filter(([key]) => /^(hist|overview)/.test(key));
  expect(history.find(([key]) => key === 'histCommentsCount')[1]).toBeGreaterThan(0);
  expect(history.filter(([, value]) => value < 0 || value > 1)).toEqual([]);
});

it('scores identical comments by one user equally', async () => {
  const tab = historyEngine(async url => reply(url.includes('/about.json') ? {} : dailyHistory));
  for (let i = 0; i < 2; i++) {
    addComment('SameUser', AI_TEXT);
    await tab.scanRoot(document);
  }
  const [first, second] = entriesOf(tab).map(entry => entry.ml.pAi);
  expect(second).toBe(first);
});

it('backs off for every user when a 429 has no reset header', async () => {
  const fetchFn = vi.fn(async () => reply(null, 429));
  const tab = createRedditSlopSleuth({ win: window, doc: document, fetchFn });
  await tab.__test.getUserProfile('FirstUser');
  await tab.__test.getUserProfile('SecondUser');
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('retries history after a failed overview expires', async () => {
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  let status = 500;
  const tab = historyEngine(async url => url.includes('/about.json') ? reply({}) : reply(dailyHistory, status));
  const scan = async () => {
    addComment('RetryUser', AI_TEXT);
    const done = tab.scanRoot(document);
    await vi.runAllTimersAsync();
    await done;
  };
  await scan();
  status = 200;
  vi.setSystemTime(Date.now() + 31 * 60 * 1000);
  await scan();
  expect(entriesOf(tab).at(-1).ml.features.histCount).toBeGreaterThan(0);
});

it('stores a comment once across page loads', async () => {
  const row = { username: 'Reader', text: 'Same comment', context: { permalink: '/r/a/comments/1/x/2' } };
  await engine.__test.v2RememberTrainRow({ ...row, entryId: 'rss-1' });
  for (let i = 0; i < 300; i++) await engine.__test.v2RememberTrainRow({ username: 'Reader', text: `Other ${i}` });
  await newEngine().__test.v2RememberTrainRow({ ...row, entryId: 'rss-9' });
  const { records } = JSON.parse(window.localStorage.getItem(trainingKey));
  expect(records.filter(r => r.text === 'Same comment')).toHaveLength(1);
});

it('keeps existing labels when importing', async () => {
  const kept = { kind: 'user', label: 'ai', username: 'Kept', ts: 1 };
  const added = { kind: 'user', label: 'human', username: 'Added', ts: 2 };
  window.localStorage.setItem(labelsKey, JSON.stringify({ version: 1, records: [kept] }));
  const tab = newEngine();
  await tab.start();
  document.querySelector('.rss-gear').click();
  window.prompt = () => JSON.stringify({ version: 1, records: [added, added] });
  document.querySelector('[data-rss-v2-import="labels"]').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(JSON.parse(window.localStorage.getItem(labelsKey)).records).toEqual([kept, added]);
});

it('does not tune the model from an item that is still being scored', async () => {
  const tab = createRedditSlopSleuth({ win: window, doc: document, fetchFn: () => new Promise(() => {}) });
  const root = addComment('PendingUser', AI_TEXT);
  tab.scanRoot(document);
  await new Promise(resolve => setTimeout(resolve, 0));
  const entry = entriesOf(tab)[0];
  expect(entry.ml).toBeNull();
  // The badge gets its own click handler only after scoring; start() adds the page-wide one.
  tab.start();
  root.querySelector('[data-rss-badge]').click();
  [...document.querySelectorAll('[data-rss-label-item="ai"]')].at(-1).click();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(JSON.parse(window.localStorage.getItem(labelsKey)).records).toHaveLength(1);
  expect(window.localStorage.getItem(modelKey)).toBeNull();
});

it('does not count a re-rendered comment as its own duplicate', async () => {
  const root = addComment('ScrolledUser', AI_TEXT);
  await engine.scanRoot(document);
  root.querySelector('[data-rss-badge]').remove();
  await engine.scanRoot(document);
  const entries = entriesOf(engine);
  expect(entries.at(-1).reasons.bot.join()).not.toMatch(/near-duplicate/);
  expect(entries.at(-1).ml.userAgg.n).toBe(1);
});

it('still flags a real duplicate after another copy was re-rendered', async () => {
  const [first] = [addComment('RepeatUser', AI_TEXT), addComment('RepeatUser', AI_TEXT)];
  await engine.scanRoot(document);
  first.querySelector('[data-rss-badge]').remove();
  await engine.scanRoot(document);
  expect(entriesOf(engine).at(-1).reasons.bot.join()).toMatch(/near-duplicate/);
});

it('forgets comments that left the page', async () => {
  const roots = Array.from({ length: 5 }, (_, i) => addComment(`GoneUser${i}`, 'A short comment.'));
  await engine.scanRoot(document);
  roots.forEach(root => root.remove());
  await engine.scanRoot(document);
  const { entries, badgeByUsername } = engine.__test._state;
  expect([entries.size, badgeByUsername.size]).toEqual([0, 0]);
});

const MARKUP = '<img src=x>';
const imagesInOurUi = () => document.querySelectorAll('.rss-popover img, .rss-drawer img, .rss-tooltip img').length;
const addLinkPost = (href, text) => {
  const root = document.createElement('div');
  root.className = 'thing link';
  const a = document.createElement('a');
  a.className = 'title';
  a.href = href;
  a.textContent = text;
  root.appendChild(a);
  document.body.appendChild(root);
  return root;
};

it.each([
  'https://example.com/u/SomeName',
  '//example.com/user/SomeName',
  'https://reddit.com.example.com/user/SomeName',
  '/r/test/comments/1/how_to_use/u/SomeName',
])('takes no username from a link post title pointing at %s', async href => {
  await engine.start();
  const root = addLinkPost(href, MARKUP);
  await engine.scanRoot(document);
  root.querySelector('[data-rss-badge]')?.click();
  expect(imagesInOurUi()).toBe(0);
  expect(entriesOf(engine)).toEqual([]);
});

it('takes the username from the path of a real user link', async () => {
  addLinkPost('https://example.com/u/Elsewhere', 'a title');
  addLinkPost('https://old.reddit.com/user/Real_Name-1/', MARKUP);
  await engine.scanRoot(document);
  expect(entriesOf(engine).map(e => e.username)).toEqual(['Real_Name-1']);
});

it('shows an author name containing markup as text everywhere', async () => {
  await engine.start();
  const root = addComment('', 'A short comment.');
  root.querySelector('a.author').textContent = MARKUP;
  await engine.scanRoot(document);
  const badge = root.querySelector('[data-rss-badge]');
  badge.click();
  document.querySelector('.rss-gear').click();
  badge.dispatchEvent(new window.MouseEvent('pointerenter'));
  expect(imagesInOurUi()).toBe(0);
  expect(document.querySelector('.rss-popover-title').textContent).toContain(MARKUP);
  expect(document.querySelector('.rss-drawer').textContent).toContain(`u/${MARKUP}`);
  const tooltip = document.createElement('template');
  tooltip.innerHTML = badge.dataset.rssTooltip;
  expect(tooltip.content.querySelector('img')).toBeNull();
});

it('shows weight names from a stored model as text', async () => {
  window.localStorage.setItem(modelKey, JSON.stringify({ version: 1, kind: 'logreg-binary', weights: { [MARKUP]: 5 }, bias: 0 }));
  const tab = newEngine();
  await tab.start();
  document.querySelector('.rss-gear').click();
  expect(imagesInOurUi()).toBe(0);
  expect(document.querySelector('.rss-drawer').textContent).toContain(MARKUP);
});
